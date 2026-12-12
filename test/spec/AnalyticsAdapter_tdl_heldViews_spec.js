import { expect } from 'chai';
import * as events from 'src/events.js';
import { clearEvents } from 'src/events.js';
import { EVENTS } from 'src/constants.js';
import adapterManager from 'src/adapterManager.js';
import { tdlControl, tdlControlFactory } from 'src/tdlControl.js';
import AnalyticsAdapter, { setDebounceDelay } from '../../libraries/analyticsAdapter/AnalyticsAdapter.js';
import { config } from 'src/config.js';
import { coreObjectOf, isLiveView } from 'src/tdlLiveView.js';

const TERMS = 'https://terms.example/held-views.txt';
const PAIRED = 'heldpaired';
const UNPAIRED = 'heldunpaired';

// An analytics adapter whose hook was already handed a live view of a bid is
// handed that same view in an event, in place of a copy, so it finds the bid
// it keyed on again. The view still leaves out what the adapter may not have.
describe('Analytics adapters, a live view the adapter already holds', () => {
  let sandbox, kept, adapters;
  const after = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const eid = (source, labeled) => ({ source, uids: [{ id: source, atype: 1 }], ...(labeled ? { tdl: [TERMS] } : {}) });
  const bid = () => ({ adId: 'held-1', bidder: 'bidderA', adUnitCode: 'slot', cpm: 1, ortb2: { user: { ext: { eids: [eid('plain.example'), eid('labeled.example', true)] } } } });
  const sources = (b) => Array.from(b.ortb2.user.ext.eids).map((e) => e.source);

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    const rule = tdlControlFactory({
      dictionary: { [TERMS]: { 'publisher.example': [`analytics:${PAIRED}`] } },
      pageDomain: () => 'publisher.example',
    });
    sandbox.stub(tdlControl, 'versionFor').callsFake(rule.versionFor);
    sandbox.stub(tdlControl, 'liveViewFor').callsFake(rule.liveViewFor);
    sandbox.stub(tdlControl, 'heldLiveViewFor').callsFake(rule.heldLiveViewFor);
    kept = {};
    adapters = [];
    clearEvents();
    setDebounceDelay(0);
    [PAIRED, UNPAIRED].forEach((code) => {
      const adapter = new AnalyticsAdapter({ url: 'https://analytics.example/endpoint', analyticsType: 'endpoint' });
      adapter.track = (event) => {
        kept[code] = kept[code] || {};
        kept[code][event.eventType] = event.args;
      };
      adapters.push(adapter);
      adapterManager.registerAnalyticsAdapter({ adapter, code });
      adapterManager.enableAnalytics({ provider: code });
    });
  });

  afterEach(() => {
    adapters.forEach((adapter) => adapter.disableAnalytics());
    [PAIRED, UNPAIRED].forEach((code) => delete adapterManager.analyticsRegistry[code]);
    sandbox.restore();
    config.resetConfig();
    clearEvents();
  });

  // Each adapter's hook is handed its live view of the bid, as core's hook
  // binding hands it, before the event.
  const hookViews = (core) => ({
    [PAIRED]: tdlControl.liveViewFor('analytics', PAIRED, core),
    [UNPAIRED]: tdlControl.liveViewFor('analytics', UNPAIRED, core),
  });

  it('hands each adapter the view its hook holds where the bid is the payload, without a labeled eid it may not have', async () => {
    const core = bid();
    const held = hookViews(core);
    events.emit(EVENTS.BID_RESPONSE, core);
    await after(50);
    [PAIRED, UNPAIRED].forEach((code) => {
      expect(kept[code][EVENTS.BID_RESPONSE]).to.equal(held[code]);
      expect(isLiveView(kept[code][EVENTS.BID_RESPONSE])).to.equal(true);
      expect(coreObjectOf(kept[code][EVENTS.BID_RESPONSE])).to.equal(core);
    });
    expect(sources(kept[UNPAIRED][EVENTS.BID_RESPONSE])).to.eql(['plain.example']);
    expect(JSON.stringify(kept[UNPAIRED][EVENTS.BID_RESPONSE])).to.not.include('labeled.example');
    expect(sources(kept[PAIRED][EVENTS.BID_RESPONSE])).to.eql(['plain.example', 'labeled.example']);
    expect(sources(core)).to.eql(['plain.example', 'labeled.example']);
  });

  it('leaves out a labeled element written into a held bid after hand-off, for the adapter it may not have', async () => {
    const core = bid();
    core.ortb2.user.ext.eids.pop();
    hookViews(core);
    events.emit(EVENTS.BID_RESPONSE, core);
    await after(50);
    core.ortb2.user.ext.eids.push(eid('later.example', true));
    core.laterLabeled = { tdl: [TERMS], v: 'later' };
    const unpaired = kept[UNPAIRED][EVENTS.BID_RESPONSE];
    expect(sources(unpaired)).to.eql(['plain.example']);
    expect(unpaired.laterLabeled).to.equal(undefined);
    expect(JSON.stringify(unpaired)).to.not.include('later');
    const paired = kept[PAIRED][EVENTS.BID_RESPONSE];
    expect(sources(paired)).to.eql(['plain.example', 'later.example']);
    expect(paired.laterLabeled).to.eql({ tdl: [TERMS], v: 'later' });
  });

  it('hands the held view of a bid two levels into the payload, with the payload a copy', async () => {
    const core = bid();
    const held = hookViews(core);
    const payload = { auctionId: 'held', bidsReceived: [core] };
    events.emit(EVENTS.AUCTION_END, payload);
    await after(50);
    [PAIRED, UNPAIRED].forEach((code) => {
      const got = kept[code][EVENTS.AUCTION_END];
      expect(got).to.not.equal(payload);
      expect(isLiveView(got)).to.equal(false);
      expect(got.bidsReceived[0]).to.equal(held[code]);
    });
    expect(JSON.stringify(kept[UNPAIRED][EVENTS.AUCTION_END])).to.not.include('labeled.example');
  });

  it('copies the wrapper that holds the analytics labels, as it is the adapter\'s own object', async () => {
    config.setConfig({ analyticsLabels: { page: 'p' } });
    const core = bid();
    const held = hookViews(core);
    events.emit(EVENTS.BID_RESPONSE, core);
    await after(50);
    const got = kept[UNPAIRED][EVENTS.BID_RESPONSE];
    expect(got).to.not.equal(held[UNPAIRED]);
    expect(got.analyticsLabels).to.eql({ page: 'p' });
    expect(sources(got)).to.eql(['plain.example']);
    expect(JSON.stringify(got)).to.not.include('labeled.example');
  });

  it('leaves out a part of a held bid that core labels in place after hand-off', async () => {
    const core = bid();
    core.ortb2.user.ext.eids.pop();
    hookViews(core);
    events.emit(EVENTS.BID_RESPONSE, core);
    await after(50);
    core.ortb2.user.tdl = [TERMS];
    expect(kept[UNPAIRED][EVENTS.BID_RESPONSE].ortb2.user).to.equal(undefined);
    expect(kept[PAIRED][EVENTS.BID_RESPONSE].ortb2.user.tdl).to.eql([TERMS]);
  });

  it('takes the adapter\'s write through a held bid into core\'s bid, keeping the labeled eid it may not have', async () => {
    const core = bid();
    hookViews(core);
    events.emit(EVENTS.BID_RESPONSE, core);
    await after(50);
    kept[UNPAIRED][EVENTS.BID_RESPONSE].ortb2.user.ext.eids = [eid('mine.example')];
    expect(sources(core)).to.eql(['mine.example', 'labeled.example']);
    expect(sources(kept[UNPAIRED][EVENTS.BID_RESPONSE])).to.eql(['mine.example']);
  });

  it('hands a copy taken at hand-off where the adapter holds no view', async () => {
    const core = bid();
    events.emit(EVENTS.BID_RESPONSE, core);
    await after(50);
    [PAIRED, UNPAIRED].forEach((code) => {
      const got = kept[code][EVENTS.BID_RESPONSE];
      expect(isLiveView(got)).to.equal(false);
      expect(got).to.not.equal(core);
      expect(coreObjectOf(got)).to.equal(core);
    });
    expect(JSON.stringify(kept[UNPAIRED][EVENTS.BID_RESPONSE])).to.not.include('labeled.example');
  });
});
