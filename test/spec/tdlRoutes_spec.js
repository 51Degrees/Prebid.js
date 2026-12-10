import { expect } from 'chai';
import * as dictionary from 'src/tdlDictionary.js';
import * as refererDetection from 'src/refererDetection.js';
import * as events from 'src/events.js';
import { config } from 'src/config.js';
import { EVENTS } from 'src/constants.js';
import { auctionManager } from 'src/auctionManager.js';
import { getGlobal } from 'src/prebidGlobal.js';
import { getHook } from 'src/hook.js';
import { getStorageManager } from 'src/storageManager.js';
import { startAuction } from 'src/prebid.js';
import adapterManager from 'src/adapterManager.js';
import { spec as livewrapped } from 'modules/livewrappedBidAdapter.js';
import { spec as eplanning } from 'modules/eplanningBidAdapter.js';
import { medianetRtdModule } from 'modules/medianetRtdProvider.js';
import { onBidResponseEvent as mileOnBidResponse } from 'modules/mileRtdProvider.js';
import yandexAnalytics, { EVENTS_TO_TRACK } from 'modules/yandexAnalyticsAdapter.js';
import { getUserSyncs as mgidUserSyncs } from 'libraries/mgidUtils/mgidUtils.js';
import * as rtdModule from 'modules/rtdModule/index.js';
import { bindReads } from 'src/tdlBinding.js';
import 'modules/genericAnalyticsAdapter.js';
import 'modules/appnexusBidAdapter.js';
import 'modules/ixBidAdapter.js';

// Data that carries a TDL reaches a receiver only where both the publisher
// and the receiver advertise support for that TDL through TDL-Verify. The
// release build turns their lists into the inlined dictionary, and keeps a
// pair only where each side names the other (tdlReader buildDictionary). So
// each test here sets the dictionary that build would write for one outcome,
// and the page's publisher domain, and runs the rule core has in force.
//
// For each route a module can take data by, there are four cases:
// - the receiver does not advertise the TDL, so it gets nothing labeled
// - the sender, the publisher, does not advertise it, so the same
// - the check cannot decide, because no list could be read for the TDL (so
//   the build wrote no entry) and the page's domain is unknown, so it fails
//   closed and the receiver gets nothing labeled
// - both advertise it, so the data arrives
//
// The routes the binding cannot cover are at the end. Each shows what a
// module gets there, measured, rather than assumed.

const PUBLISHER = 'publisher.example';
const WITHHELD = ['the receiver does not advertise the TDL', 'the publisher does not advertise the TDL', 'the check cannot decide'];
const BOTH = 'both advertise the TDL';
let count = 0;

// The outcome of TDL-Verify for one test, as the inlined dictionary and the
// page domain. Each test names a TDL of its own, because the rule keeps what
// it reads of a TDL for the life of the page.
function tdlVerify(sandbox, receiver, outcome) {
  const terms = `https://terms.example/route/${++count}.txt`;
  const entries = {
    [WITHHELD[0]]: { [terms]: { [PUBLISHER]: ['someone-else'] } },
    [WITHHELD[1]]: { [terms]: { 'other-publisher.example': [receiver] } },
    [WITHHELD[2]]: {},
    [BOTH]: { [terms]: { [PUBLISHER]: [receiver] } },
  };
  sandbox.replace(dictionary, 'TDL_DICTIONARY', entries[outcome]);
  const real = refererDetection.getRefererInfo;
  sandbox.stub(refererDetection, 'getRefererInfo').callsFake(() => Object.assign({}, real(), {
    domain: outcome === WITHHELD[2] ? undefined : `www.${PUBLISHER}`,
  }));
  return terms;
}

// The global as a module keeps it from load, as the build binds it (the
// plugin puts exactly this call in place of the module's getGlobal import).
const keeper = bindReads({ components: [['bidder', 'keeper']] });
const keptAtLoad = keeper.getGlobal();

const labeled = (terms, data) => Object.assign({}, data, { ext: Object.assign({}, data.ext, { tdl: [terms] }) });

describe('TDL routes between modules', function () {
  let sandbox;

  beforeEach(function () {
    sandbox = sinon.createSandbox();
  });

  afterEach(function () {
    sandbox.restore();
    config.resetConfig();
  });

  // Runs the four cases for one route. `arrives(terms)` does what the route
  // does and answers whether the labeled data reached the receiver.
  function route(receiver, arrives) {
    WITHHELD.forEach((outcome) => {
      it(`gives ${receiver} nothing labeled where ${outcome}`, async function () {
        expect(await arrives(tdlVerify(sandbox, receiver, outcome))).to.equal(false);
      });
    });
    it(`gives ${receiver} the labeled data where ${BOTH}`, async function () {
      expect(await arrives(tdlVerify(sandbox, receiver, BOTH))).to.equal(true);
    });
  }

  describe('the configuration, read by a bidder (livewrapped, source as shipped)', function () {
    route('livewrapped', (terms) => {
      config.setConfig({ device: labeled(terms, { ifa: 'ifa', w: 300, h: 250 }) });
      const request = {
        bidderCode: 'livewrapped',
        auctionId: 'a1',
        bidderRequestId: 'r1',
        bids: [{
          bidder: 'livewrapped',
          params: { adUnitId: 'unit', publisherId: 'publisher', url: 'https://www.domain.com' },
          adUnitCode: 'slot',
          sizes: [[300, 250]],
          bidId: 'b1',
          bidderRequestId: 'r1',
          auctionId: 'a1',
          ortb2Imp: { ext: { tid: 't1' } },
        }],
      };
      return JSON.parse(livewrapped.buildRequests(request.bids, request).data).ifa === 'ifa';
    });
  });

  describe('the bid requests core makes for each bidder, with the user IDs and EIDs in them', function () {
    const eidsFor = (terms) => {
      const adUnits = [{
        code: 'slot',
        mediaTypes: { banner: { sizes: [[300, 250]] } },
        bids: [{ bidder: 'appnexus', params: { placementId: 1 } }, { bidder: 'ix', params: { siteId: '1' } }],
      }];
      const ortb2Fragments = {
        global: { user: { ext: { eids: [labeled(terms, { source: 'labeled.example', uids: [{ id: 'labeled' }] })] } } },
        bidder: {},
      };
      const requests = adapterManager.makeBidRequests(adUnits, 1, 'auction', 1000, [], ortb2Fragments);
      return Object.fromEntries(requests.map((request) => [request.bidderCode, (request.ortb2?.user?.ext?.eids || []).map((eid) => eid.source)]));
    };
    route('appnexus', (terms) => {
      const eids = eidsFor(terms);
      // ix is never listed, so it never gets the element.
      expect(eids.ix).to.deep.equal([]);
      return eids.appnexus.includes('labeled.example');
    });
  });

  describe('the pbjs global, its ad units handed to an RTD script (medianet, source as shipped)', function () {
    let savedAdUnits;
    beforeEach(function () {
      savedAdUnits = getGlobal().adUnits;
      window.mnjs = { que: [], loaded: true, setData: sandbox.spy(), getTargetingData: sandbox.spy() };
    });
    afterEach(function () {
      getGlobal().adUnits = savedAdUnits;
      window.mnjs = {};
    });
    route('rtd:medianet', (terms) => {
      getGlobal().adUnits = [{ code: 'slot', ortb2Imp: labeled(terms, { ext: { data: { segment: 's' } } }) }];
      medianetRtdModule.init({ params: { cid: 'customer_id' } });
      window.mnjs.que.pop()();
      const handed = window.mnjs.setData.args[0][0].data.prebidGlobal;
      return handed.adUnits[0].ortb2Imp?.ext?.data?.segment === 's';
    });
  });

  describe('the pbjs global, its user IDs read by a bidder (eplanning, source as shipped)', function () {
    route('eplanning', (terms) => {
      const ids = () => ({ open: 'o', labeledId: labeled(terms, { uid: 'u' }) });
      if (typeof getGlobal().getUserIds === 'function') {
        sandbox.stub(getGlobal(), 'getUserIds').callsFake(ids);
      } else {
        sandbox.define(getGlobal(), 'getUserIds', ids);
      }
      const request = eplanning.buildRequests([{ bidder: 'eplanning', bidId: 'b1', params: { ci: '12345' }, adUnitCode: 'slot', sizes: [[300, 250]] }], {
        refererInfo: { page: 'https://www.publisher.example/', domain: 'www.publisher.example', ref: '' },
      });
      expect(request.data.e_open).to.equal('o');
      return request.data.e_labeledId !== undefined;
    });
  });

  describe('the auction manager, the auction ad units read by an RTD module (mile, source as shipped)', function () {
    let snapshotOf;
    beforeEach(function () {
      snapshotOf = sandbox.stub().returns({ adUnitCodes: ['slot'] });
      window.mileRtdRuntimeUtils = { extractAuctionSnapshot: snapshotOf };
    });
    afterEach(function () {
      delete window.mileRtdRuntimeUtils;
    });
    route('rtd:mile', (terms) => {
      sandbox.stub(auctionManager.index, 'getAuction').returns({
        getAdUnitCodes: () => ['slot'],
        getAdUnits: () => [{ code: 'slot', ortb2Imp: labeled(terms, { ext: { data: { segment: 's' } } }) }],
        getBidRequests: () => [],
        getBidsReceived: () => [],
      });
      mileOnBidResponse({ adUnitCode: 'slot', auctionId: 'a1' }, {}, {});
      return snapshotOf.args[0][0].adUnits[0].ortb2Imp?.ext?.data?.segment === 's';
    });
  });

  describe('the events, a bid response handed to an analytics adapter through the analytics library (generic)', function () {
    afterEach(function () {
      adapterManager.getAnalyticsAdapter('generic')?.adapter.disableAnalytics();
    });
    route('analytics:generic', async (terms) => {
      const batches = [];
      adapterManager.enableAnalytics({ provider: 'generic', options: { handler: (batch) => batches.push(...batch), batchSize: 1, batchDelay: 1 } });
      events.emit(EVENTS.BID_RESPONSE, { adId: 'bid', bidderCode: 'appnexus', meta: labeled(terms, { advertiserDomains: ['labeled.example'] }) });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const response = batches.find((event) => event.eventType === EVENTS.BID_RESPONSE);
      return JSON.stringify(response ?? {}).includes('labeled.example');
    });
  });

  describe('the events, subscribed to by an analytics adapter itself (yandex, source as shipped)', function () {
    beforeEach(function () {
      yandexAnalytics.counters = {};
      yandexAnalytics.counterInitTimeouts = {};
      yandexAnalytics.bufferedEvents = [];
      yandexAnalytics.oneCounterInited = false;
      sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });
    route('analytics:yandex', (terms) => {
      yandexAnalytics.enableAnalytics({ options: { counters: [123] } });
      events.emit(EVENTS_TO_TRACK[0], labeled(terms, { id: 'labeled' }));
      const handed = yandexAnalytics.bufferedEvents.filter(({ event }) => event === EVENTS_TO_TRACK[0]);
      return handed.some(({ data }) => data?.id === 'labeled');
    });
  });

  describe('the events, past ones replayed to an analytics adapter (yandex, source as shipped)', function () {
    beforeEach(function () {
      yandexAnalytics.counters = {};
      yandexAnalytics.counterInitTimeouts = {};
      yandexAnalytics.bufferedEvents = [];
      yandexAnalytics.oneCounterInited = false;
      sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      sandbox.stub(events, 'on');
    });
    route('analytics:yandex', (terms) => {
      sandbox.stub(events, 'getEvents').returns([{ eventType: EVENTS_TO_TRACK[0], args: labeled(terms, { id: 'labeled' }) }]);
      yandexAnalytics.enableAnalytics({ options: { counters: [123] } });
      return yandexAnalytics.bufferedEvents.some(({ event, data }) => event === EVENTS_TO_TRACK[0] && data.args?.id === 'labeled');
    });
  });

  describe('the RTD data, the request handed to an RTD submodule', function () {
    let seen;
    const probe = {
      name: 'tdlRouteProbe',
      init: () => true,
      getBidRequestData: (request, callback) => {
        seen = request.ortb2Fragments?.global;
        callback();
      },
    };
    beforeEach(function () {
      seen = undefined;
      rtdModule.attachRealTimeDataProvider(probe);
      config.setConfig({ realTimeData: { auctionDelay: 100, dataProviders: [{ name: 'tdlRouteProbe', waitForIt: true }] } });
      rtdModule.init(config);
    });
    afterEach(function () {
      rtdModule.detachRealTimeDataProvider(probe);
    });
    route('rtd:tdlRouteProbe', (terms) => new Promise((resolve) => {
      const request = {
        ortb2Fragments: { global: { user: { ext: { eids: [labeled(terms, { source: 'labeled.example', uids: [{ id: 'l' }] })] } } }, bidder: {} },
        adUnits: [],
      };
      rtdModule.setBidRequestsData(() => {
        // The labeled data stays in the request itself either way.
        expect(request.ortb2Fragments.global.user.ext.eids.map((eid) => eid.source)).to.deep.equal(['labeled.example']);
        resolve((seen?.user?.ext?.eids || []).some((eid) => eid.source === 'labeled.example'));
      }, request);
    }));
  });

  describe('a shared library run by a bidder (mgid sync library, source as shipped)', function () {
    route('mgid', (terms) => {
      config.setConfig({ userSync: labeled(terms, { syncsPerBidder: 2 }) });
      const syncs = config.runWithBidder('mgid', () => mgidUserSyncs({ pixelEnabled: true }, [], {}, {}, {}).length);
      // A labeled userSync setting of 2 syncs, or the default of 5 without it.
      return syncs === 2;
    });
  });

  describe('the pbjs global kept by a module from load, with labeled data added later', function () {
    let savedAdUnits;
    beforeEach(function () {
      savedAdUnits = getGlobal().adUnits;
    });
    afterEach(function () {
      getGlobal().adUnits = savedAdUnits;
    });
    route('keeper', (terms) => {
      getGlobal().adUnits = [{ code: 'slot', ortb2Imp: labeled(terms, { ext: { data: { segment: 's' } } }) }];
      // The module holds one object for the life of the page.
      expect(keeper.getGlobal()).to.equal(keptAtLoad);
      return keptAtLoad.adUnits[0].ortb2Imp?.ext?.data?.segment === 's';
    });
  });

  // What the rule costs. A module that writes into data it read writes into
  // its own version, and where that version left something out it is a copy,
  // so the write does not reach the shared data. Measured with mile, source
  // as shipped, which writes its targeting onto the auction's ad units.
  describe('what the rule costs, a module\'s write into a copy', function () {
    let adUnit;
    beforeEach(function () {
      window.mileRtdRuntimeUtils = { extractAuctionSnapshot: sandbox.stub().returns({ adUnitCodes: ['slot'] }) };
      window.mileRtdRuntime = { getMileTargetingByAdUnit: () => ({ slot: 'segA' }) };
    });
    afterEach(function () {
      delete window.mileRtdRuntimeUtils;
      delete window.mileRtdRuntime;
    });
    const run = async (unit) => {
      adUnit = unit;
      sandbox.stub(auctionManager.index, 'getAuction').returns({
        getAdUnitCodes: () => ['slot'],
        getAdUnits: () => [adUnit],
        getBidRequests: () => [],
        getBidsReceived: () => [],
      });
      mileOnBidResponse({ adUnitCode: 'slot', auctionId: 'a1' }, {}, {});
      await new Promise((resolve) => setTimeout(resolve, 0));
    };

    it('gives mile nothing labeled and loses its write where the ad unit carries a TDL it is not paired for', async function () {
      const terms = tdlVerify(sandbox, 'rtd:mile', WITHHELD[0]);
      await run({ code: 'slot', ortb2Imp: labeled(terms, { ext: { data: { segment: 's' } } }) });
      const seen = window.mileRtdRuntimeUtils.extractAuctionSnapshot.args[0][0].adUnits[0];
      expect(seen.ortb2Imp?.ext?.data?.segment).to.equal(undefined);
      expect(adUnit.adserverTargeting).to.equal(undefined);
      // The labeled element stays as it was on the auction's ad unit.
      expect(adUnit.ortb2Imp.ext.data.segment).to.equal('s');
    });

    it('lands mile\'s write on the auction\'s ad unit where nothing is labeled', async function () {
      tdlVerify(sandbox, 'rtd:mile', WITHHELD[0]);
      await run({ code: 'slot' });
      expect(adUnit.adserverTargeting).to.deep.equal({ mile_rtd: 'segA' });
    });
  });

  // Routes the binding does not cover. Each test measures what a module gets
  // there with the receiver not paired. Labeled data arriving is the measured
  // fact that the route is open.
  describe('routes the binding does not cover', function () {
    it('a module that hooks startAuction gets the request with labeled data it is not paired for', async function () {
      const terms = tdlVerify(sandbox, 'rtd:hooking', WITHHELD[0]);
      let seen;
      const hookFn = function (next, options) {
        seen = options.ortb2Fragments?.global?.user?.ext?.eids;
        next.bail();
      };
      getHook('startAuction').before(hookFn, 1000);
      try {
        startAuction({
          adUnits: [],
          ortb2Fragments: { global: { user: { ext: { eids: [labeled(terms, { source: 'labeled.example', uids: [{ id: 'l' }] })] } } }, bidder: {} },
        });
      } finally {
        getHook('startAuction').getHooks({ hook: hookFn }).remove();
      }
      expect((seen || []).map((eid) => eid.source)).to.deep.equal(['labeled.example']);
    });

    it('a module that reads browser storage gets what another module wrote there, labeled or not', function () {
      const terms = tdlVerify(sandbox, 'rtd:tdlRouteReader', WITHHELD[0]);
      const writer = getStorageManager({ moduleType: 'rtd', moduleName: 'tdlRouteWriter' });
      const reader = getStorageManager({ moduleType: 'rtd', moduleName: 'tdlRouteReader' });
      const key = `tdlRouteProbe${count}`;
      sandbox.stub(writer, 'localStorageIsEnabled').returns(true);
      try {
        writer.setDataInLocalStorage(key, JSON.stringify(labeled(terms, { id: 'labeled' })));
        expect(JSON.parse(reader.getDataFromLocalStorage(key)).id).to.equal('labeled');
      } finally {
        writer.removeDataFromLocalStorage(key);
      }
    });

    it('a module that hooks makeBidRequests after core sees another bidder\'s paired labeled data', function () {
      const terms = tdlVerify(sandbox, 'appnexus', BOTH);
      let seen;
      const hookFn = function (next, requests) {
        seen = requests;
        next(requests);
      };
      adapterManager.makeBidRequests.after(hookFn);
      try {
        adapterManager.makeBidRequests([{
          code: 'slot',
          mediaTypes: { banner: { sizes: [[300, 250]] } },
          bids: [{ bidder: 'appnexus', params: { placementId: 1 } }],
        }], 1, 'auction', 1000, [], {
          global: { user: { ext: { eids: [labeled(terms, { source: 'labeled.example', uids: [{ id: 'l' }] })] } } },
          bidder: {},
        });
      } finally {
        adapterManager.makeBidRequests.getHooks({ hook: hookFn }).remove();
      }
      const appnexus = seen.find((request) => request.bidderCode === 'appnexus');
      expect(appnexus.ortb2.user.ext.eids.map((eid) => eid.source)).to.deep.equal(['labeled.example']);
    });
  });
});
