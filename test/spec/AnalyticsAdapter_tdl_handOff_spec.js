import { expect } from 'chai';
import * as events from 'src/events.js';
import { clearEvents } from 'src/events.js';
import { EVENTS } from 'src/constants.js';
import adapterManager from 'src/adapterManager.js';
import { tdlControl, tdlControlFactory } from 'src/tdlControl.js';
import { labeledSeen, termsOf } from 'src/tdlDerived.js';
import AnalyticsAdapter, { setDebounceDelay } from '../../libraries/analyticsAdapter/AnalyticsAdapter.js';
import { registerBidder } from 'src/adapters/bidderFactory.js';
import { auctionManager } from 'src/auctionManager.js';
import { reportBidClick, userActivation } from 'src/adRendering.js';
import { config } from 'src/config.js';
import { coreObjectOf } from 'src/tdlLiveView.js';

const TERMS = 'https://terms.example/hand-off.txt';

// What an analytics adapter that keeps an event and reads it later is handed,
// before and after a labeled element has been seen on the page. This file
// runs on its own page, and its first tests run before anything here reads a
// labeled element, so no label has been seen on the page while they run.
describe('Analytics adapters, the payload as handed over', () => {
  let sandbox, adapters, kept;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    const rule = tdlControlFactory({
      dictionary: { [TERMS]: { 'publisher.example': ['analytics:keptpaired'] } },
      pageDomain: () => 'publisher.example',
    });
    sandbox.stub(tdlControl, 'versionFor').callsFake(rule.versionFor);
    adapters = [];
    kept = {};
    clearEvents();
  });

  afterEach(() => {
    adapters.forEach((adapter) => adapter.disableAnalytics());
    ['keptpaired', 'keptunpaired'].forEach((code) => delete adapterManager.analyticsRegistry[code]);
    sandbox.restore();
    setDebounceDelay(0);
    clearEvents();
  });

  // One adapter paired for the terms and one not, each keeping the ad units
  // it was handed with BEFORE_REQUEST_BIDS.
  function keepingAdapters() {
    ['keptpaired', 'keptunpaired'].forEach((code) => {
      const adapter = new AnalyticsAdapter({ url: 'https://analytics.example/endpoint', analyticsType: 'endpoint' });
      adapter.track = (event) => {
        if (event.eventType === EVENTS.BEFORE_REQUEST_BIDS) {
          kept[code] = event.args;
        }
      };
      adapters.push(adapter);
      adapterManager.registerAnalyticsAdapter({ adapter, code });
      adapterManager.enableAnalytics({ provider: code });
    });
  }

  const adUnits = () => [{ code: 'slot', mediaTypes: { banner: { sizes: [[300, 250]] } }, bids: [{ bidder: 'bidderA', params: {} }] }];
  const labeledEid = () => ({ source: 'labeled.example', uids: [{ id: 'l', atype: 1 }], tdl: [TERMS] });
  const after = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  describe('with no label seen on the page', () => {
    [0, 100].forEach((delay) => {
      it(`hands each adapter the payload itself, with an analytics delay of ${delay} ms`, async () => {
        expect(labeledSeen()).to.equal(false);
        setDebounceDelay(delay);
        keepingAdapters();
        const payload = adUnits();
        events.emit(EVENTS.BEFORE_REQUEST_BIDS, payload);
        await after(delay + 50);
        expect(kept.keptpaired).to.equal(payload);
        expect(kept.keptunpaired).to.equal(payload);
        expect(labeledSeen()).to.equal(false);
      });
    });
  });

  // userId's adUnitEidsHook writes userIdAsEids onto the ad units after
  // BEFORE_REQUEST_BIDS is handed over. Here the ad units hold nothing labeled
  // when they are handed over, and a labeled eid is written into them later.
  describe('once a label has been seen on the page', () => {
    [0, 100].forEach((delay) => {
      it(`hands each adapter its own copy, which a labeled eid written later doesn't reach, with an analytics delay of ${delay} ms`, async () => {
        termsOf({ tdl: [TERMS] });
        expect(labeledSeen()).to.equal(true);
        setDebounceDelay(delay);
        keepingAdapters();
        const payload = adUnits();
        events.emit(EVENTS.BEFORE_REQUEST_BIDS, payload);
        await after(delay + 50);
        payload[0].bids[0].userIdAsEids = [labeledEid()];
        ['keptunpaired', 'keptpaired'].forEach((code) => {
          expect(kept[code]).to.not.equal(undefined);
          expect(JSON.stringify(kept[code])).to.not.include('labeled.example');
          expect(kept[code]).to.not.equal(payload);
          expect(kept[code]).to.eql(adUnits());
        });
      });
    });
  });

  // An adapter keeps the bid it is handed, and hands its copy back to core,
  // as a module that bills, marks a winner or reports a click with it would.
  describe('once a label has been seen on the page, a copy an adapter hands back to core', () => {
    const billed = [];
    const BILLING = 'handOffBilling';
    let count = 0;
    before(() => {
      registerBidder({
        code: BILLING,
        isBidRequestValid: () => true,
        buildRequests: () => [],
        interpretResponse: () => [],
        onBidBillable: (bid) => billed.push(bid.adId),
      });
    });
    beforeEach(() => {
      billed.length = 0;
      termsOf({ tdl: [TERMS] });
    });
    afterEach(() => {
      config.resetConfig();
    });

    const bid = (auctionId = 'hand-off') => ({ adId: `hand-off-${++count}`, bidder: BILLING, bidderCode: BILLING, adUnitCode: 'slot', auctionId, mediaType: 'native', native: {}, ortb2: { user: { ext: { eids: [labeledEid()] } } } });

    // What the unpaired adapter keeps of an event, taken at hand-off.
    async function keptCopy(event, payload) {
      setDebounceDelay(0);
      let copy;
      const adapter = new AnalyticsAdapter({ url: 'https://analytics.example/endpoint', analyticsType: 'endpoint' });
      adapter.track = (tracked) => {
        if (tracked.eventType === event) {
          copy = tracked.args;
        }
      };
      adapters.push(adapter);
      adapterManager.registerAnalyticsAdapter({ adapter, code: 'keptunpaired' });
      adapterManager.enableAnalytics({ provider: 'keptunpaired' });
      events.emit(event, payload);
      await after(50);
      return copy;
    }

    it('triggerBilling bills core\'s bid once', async () => {
      const real = bid();
      const copy = (await keptCopy(EVENTS.AD_RENDER_SUCCEEDED, { doc: null, bid: real, adId: real.adId })).bid;
      expect(copy).to.not.equal(real);
      expect(JSON.stringify(copy)).to.not.include('labeled.example');
      expect(coreObjectOf(copy)).to.equal(real);
      adapterManager.triggerBilling(real);
      adapterManager.triggerBilling(copy);
      expect(billed).to.eql([real.adId]);
    });

    it('addWinningBid adds core\'s bid', async () => {
      const auctionId = `hand-off-auction-${++count}`;
      const created = auctionManager.createAuction({ adUnits: [], adUnitCodes: [], auctionId, ortb2Fragments: { global: {}, bidder: {} } });
      const real = Object.assign(bid(auctionId), { deferBilling: true });
      const copy = await keptCopy(EVENTS.BID_RESPONSE, real);
      expect(copy).to.not.equal(real);
      auctionManager.addWinningBid(copy);
      expect(created.getWinningBids()[0]).to.equal(real);
    });

    it('reportBidClick reports core\'s bid once', async () => {
      config.setConfig({ bidClickTracking: { enabled: true } });
      sandbox.stub(userActivation, 'hasBeenActive').returns(true);
      const real = bid();
      const copy = await keptCopy(EVENTS.BID_WON, real);
      expect(copy).to.not.equal(real);
      expect(reportBidClick(copy, 'nativeClick')).to.equal(true);
      expect(reportBidClick(real, 'nativeClick')).to.equal(false);
    });
  });
});
