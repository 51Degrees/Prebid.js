import { expect } from 'chai';
import * as events from 'src/events.js';
import { clearEvents } from 'src/events.js';
import { EVENTS } from 'src/constants.js';
import { config } from 'src/config.js';
import adapterManager from 'src/adapterManager.js';
import * as utils from 'src/utils.js';
import { deepClone } from 'src/utils.js';
import { tdlControl, tdlControlFactory } from 'src/tdlControl.js';
import AnalyticsAdapter, { setDebounceDelay } from '../../libraries/analyticsAdapter/AnalyticsAdapter.js';

const TERMS = 'https://m4ow.uk/mtm/2.txt';

describe('Analytics adapters, TDL control', () => {
  let sandbox, registered, adapters;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    const rule = tdlControlFactory({
      dictionary: { [TERMS]: { 'publisher.example': ['analytics:paired', 'rtd:paired'] } },
      pageDomain: () => 'publisher.example',
    });
    sandbox.stub(tdlControl, 'versionFor').callsFake(rule.versionFor);
    registered = [];
    adapters = [];
    clearEvents();
  });

  afterEach(() => {
    adapters.forEach((adapter) => adapter.disableAnalytics());
    registered.forEach((code) => delete adapterManager.analyticsRegistry[code]);
    sandbox.restore();
    config.resetConfig();
    clearEvents();
  });

  function newAdapter() {
    const adapter = new AnalyticsAdapter({ url: 'https://analytics.example/endpoint', analyticsType: 'endpoint' });
    adapter.track = sinon.stub();
    adapters.push(adapter);
    return adapter;
  }

  function register(adapter, code) {
    adapterManager.registerAnalyticsAdapter({ adapter, code });
    registered.push(code);
  }

  // An adapter registered under its code and enabled the way a publisher does.
  function enabledAdapter(code) {
    const adapter = newAdapter();
    register(adapter, code);
    adapterManager.enableAnalytics({ provider: code });
    return adapter;
  }

  function argsOf(adapter, eventType) {
    const calls = adapter.track.getCalls().filter((call) => call.args[0].eventType === eventType);
    expect(calls.length).to.equal(1);
    return calls[0].args[0].args;
  }

  const labeledEid = () => ({ source: 'paired-id.example', uids: [{ id: 'abc', atype: 1 }], tdl: [TERMS] });
  const plainEid = () => ({ source: 'plain-id.example', uids: [{ id: 'xyz', atype: 1 }] });
  const labeledSegment = () => ({ id: 'seg-1', ext: { tdl: [TERMS] } });

  function bidderRequest() {
    return {
      bidderCode: 'bidderA',
      auctionId: 'auction-1',
      bidderRequestId: 'request-1',
      ortb2: { site: { page: 'https://publisher.example/' }, user: { eids: [labeledEid(), plainEid()] } },
      bids: [{
        bidder: 'bidderA',
        adUnitCode: 'slot-1',
        bidId: 'bid-1',
        ortb2Imp: { ext: { gpid: '/slot-1', data: { segments: [labeledSegment(), { id: 'seg-2' }] } } },
      }],
    };
  }

  function auctionProperties() {
    return {
      auctionId: 'auction-1',
      auctionStatus: 'inProgress',
      adUnits: [{
        code: 'slot-1',
        ortb2Imp: { ext: { gpid: '/slot-1', data: { segments: [labeledSegment(), { id: 'seg-2' }] } } },
        bids: [{ bidder: 'bidderA' }],
      }],
      adUnitCodes: ['slot-1'],
      bidderRequests: [bidderRequest()],
      bidsReceived: [],
      noBids: [],
      timeout: 1000,
    };
  }

  const checks = {
    [EVENTS.AUCTION_INIT]: {
      payload: auctionProperties,
      withheld: (args) => {
        expect(args.bidderRequests[0].ortb2.user.eids).to.eql([plainEid()]);
        expect(args.bidderRequests[0].bids[0].ortb2Imp.ext.data.segments).to.eql([{ id: 'seg-2' }]);
        expect(args.adUnits[0].ortb2Imp.ext.data.segments).to.eql([{ id: 'seg-2' }]);
      },
      kept: (args) => {
        expect(args.bidderRequests[0].ortb2.user.eids).to.eql([labeledEid(), plainEid()]);
        expect(args.bidderRequests[0].bids[0].ortb2Imp.ext.data.segments[0]).to.eql(labeledSegment());
        expect(args.adUnits[0].ortb2Imp.ext.data.segments[0]).to.eql(labeledSegment());
      },
    },
    [EVENTS.BID_REQUESTED]: {
      payload: bidderRequest,
      withheld: (args) => {
        expect(args.ortb2.user.eids).to.eql([plainEid()]);
        expect(args.bids[0].ortb2Imp.ext.data.segments).to.eql([{ id: 'seg-2' }]);
      },
      kept: (args) => {
        expect(args.ortb2.user.eids).to.eql([labeledEid(), plainEid()]);
        expect(args.bids[0].ortb2Imp.ext.data.segments[0]).to.eql(labeledSegment());
      },
    },
  };
  checks[EVENTS.BIDDER_DONE] = checks[EVENTS.BID_REQUESTED];
  checks[EVENTS.AUCTION_END] = {
    ...checks[EVENTS.AUCTION_INIT],
    payload: () => ({ ...auctionProperties(), auctionStatus: 'completed', auctionEnd: 1 }),
  };

  Object.entries(checks).forEach(([eventType, { payload, withheld, kept }]) => {
    describe(eventType, () => {
      it('gives a paired adapter the element that names terms and an unpaired one its own view without it', () => {
        const paired = enabledAdapter('paired');
        const unpaired = enabledAdapter('unpaired');
        const shared = payload();
        const before = deepClone(shared);
        events.emit(eventType, shared);
        const pairedArgs = argsOf(paired, eventType);
        const unpairedArgs = argsOf(unpaired, eventType);
        kept(pairedArgs);
        expect(pairedArgs).to.not.equal(shared);
        expect(pairedArgs).to.eql(shared);
        withheld(unpairedArgs);
        expect(unpairedArgs).to.not.equal(shared);
        expect(shared).to.eql(before);
      });

      it('gives the same view to events emitted before the adapter is enabled', () => {
        const shared = payload();
        const before = deepClone(shared);
        events.emit(eventType, shared);
        const paired = enabledAdapter('paired');
        const unpaired = enabledAdapter('unpaired');
        kept(argsOf(paired, eventType));
        withheld(argsOf(unpaired, eventType));
        expect(shared).to.eql(before);
      });

      it('hands a payload that names no terms to every adapter in full', () => {
        const paired = enabledAdapter('paired');
        const unpaired = enabledAdapter('unpaired');
        const shared = payload();
        (shared.bidderRequests ? shared.bidderRequests[0] : shared).ortb2.user.eids = [plainEid()];
        (shared.bids || shared.bidderRequests[0].bids)[0].ortb2Imp.ext.data.segments = [{ id: 'seg-2' }];
        if (shared.adUnits) {
          shared.adUnits[0].ortb2Imp.ext.data.segments = [{ id: 'seg-2' }];
        }
        events.emit(eventType, shared);
        expect(argsOf(paired, eventType)).to.eql(shared);
        expect(argsOf(unpaired, eventType)).to.eql(shared);
      });
    });
  });

  it('covers events it does not list, such as REQUEST_BIDS', () => {
    const unpaired = enabledAdapter('unpaired');
    const shared = { adUnits: [], ortb2Fragments: { global: { user: { eids: [labeledEid(), plainEid()] } }, bidder: {} } };
    events.emit(EVENTS.REQUEST_BIDS, shared);
    expect(argsOf(unpaired, EVENTS.REQUEST_BIDS).ortb2Fragments.global.user.eids).to.eql([plainEid()]);
    expect(shared.ortb2Fragments.global.user.eids.length).to.equal(2);
  });

  it('keeps the labels key on the view of an unpaired adapter', () => {
    config.setConfig({ analyticsLabels: { experiment: 'a' } });
    const unpaired = enabledAdapter('unpaired');
    const shared = bidderRequest();
    events.emit(EVENTS.BID_REQUESTED, shared);
    const args = argsOf(unpaired, EVENTS.BID_REQUESTED);
    expect(args.analyticsLabels).to.eql({ experiment: 'a' });
    expect(args.ortb2.user.eids).to.eql([plainEid()]);
    expect(shared.analyticsLabels).to.equal(undefined);
    expect(shared.ortb2.user.eids.length).to.equal(2);
  });

  it('does not hand an unpaired adapter a payload that is itself an element naming terms', () => {
    const paired = enabledAdapter('paired');
    const unpaired = enabledAdapter('unpaired');
    const shared = { ...bidderRequest(), tdl: [TERMS] };
    events.emit(EVENTS.BID_REQUESTED, shared);
    expect(argsOf(paired, EVENTS.BID_REQUESTED)).to.eql(shared);
    expect(unpaired.track.getCalls().filter((call) => call.args[0].eventType === EVENTS.BID_REQUESTED)).to.have.length(0);
  });

  describe('receiver code', () => {
    it('is the provider the adapter is enabled under when it is not registered', () => {
      const adapter = newAdapter();
      adapter.enableAnalytics({ provider: 'paired' });
      events.emit(EVENTS.BID_REQUESTED, bidderRequest());
      sinon.assert.calledWith(tdlControl.versionFor, 'analytics', 'paired');
      checks[EVENTS.BID_REQUESTED].kept(argsOf(adapter, EVENTS.BID_REQUESTED));
    });

    it('is the registered code when enableAnalytics is called without a provider', () => {
      const adapter = newAdapter();
      register(adapter, 'paired');
      adapter.enableAnalytics();
      events.emit(EVENTS.BID_REQUESTED, bidderRequest());
      sinon.assert.calledWith(tdlControl.versionFor, 'analytics', 'paired');
      checks[EVENTS.BID_REQUESTED].kept(argsOf(adapter, EVENTS.BID_REQUESTED));
    });

    it('matches nothing when neither is known', () => {
      const adapter = newAdapter();
      adapter.enableAnalytics();
      events.emit(EVENTS.BID_REQUESTED, bidderRequest());
      sinon.assert.calledWith(tdlControl.versionFor, 'analytics', '');
      checks[EVENTS.BID_REQUESTED].withheld(argsOf(adapter, EVENTS.BID_REQUESTED));
    });

    it('is the provider enabled, for an adapter registered under more than one code', () => {
      const adapter = newAdapter();
      register(adapter, 'paired');
      register(adapter, 'alias');
      expect(adapter.code).to.equal('alias');
      adapterManager.enableAnalytics({ provider: 'paired' });
      events.emit(EVENTS.BID_REQUESTED, bidderRequest());
      checks[EVENTS.BID_REQUESTED].kept(argsOf(adapter, EVENTS.BID_REQUESTED));
    });

    it('is the alias when the adapter is enabled under the alias', () => {
      const adapter = newAdapter();
      register(adapter, 'paired');
      register(adapter, 'alias');
      adapterManager.enableAnalytics({ provider: 'alias' });
      events.emit(EVENTS.BID_REQUESTED, bidderRequest());
      checks[EVENTS.BID_REQUESTED].withheld(argsOf(adapter, EVENTS.BID_REQUESTED));
    });
  });

  it('hands an adapter no event whose copy can\'t be taken, as one that refers back to itself, and logs an error', () => {
    const paired = enabledAdapter('paired');
    const logged = sandbox.stub(utils, 'logError');
    // A labeled element seen first, so events are copied as they are handed over.
    events.emit(EVENTS.BID_REQUESTED, bidderRequest());
    const looped = bidderRequest();
    looped.ortb2.site.self = looped;
    events.emit(EVENTS.BIDDER_DONE, looped);
    events.emit(EVENTS.AUCTION_END, { ...auctionProperties(), auctionStatus: 'completed', auctionEnd: 1 });
    const handed = paired.track.getCalls().map((call) => call.args[0].eventType);
    expect(handed).to.eql([EVENTS.BID_REQUESTED, EVENTS.AUCTION_END]);
    sinon.assert.calledWithMatch(logged, sinon.match(/bidderDone not handed over/));
  });

  describe('with a debounce', () => {
    let clock;
    beforeEach(() => {
      setDebounceDelay(100);
      clock = sinon.useFakeTimers();
    });
    afterEach(() => {
      clock.restore();
      setDebounceDelay(0);
    });

    it('takes the copy when the event is handed over, so an element added while queued reaches no adapter', () => {
      const paired = enabledAdapter('paired');
      const unpaired = enabledAdapter('unpaired');
      const shared = bidderRequest();
      shared.ortb2.user.eids = [plainEid()];
      events.emit(EVENTS.BID_REQUESTED, shared);
      shared.ortb2.user.eids.push(labeledEid());
      sinon.assert.notCalled(unpaired.track);
      clock.tick(200);
      expect(argsOf(unpaired, EVENTS.BID_REQUESTED).ortb2.user.eids).to.eql([plainEid()]);
      expect(argsOf(paired, EVENTS.BID_REQUESTED).ortb2.user.eids).to.eql([plainEid()]);
    });
  });
});
