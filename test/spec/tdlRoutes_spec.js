import { expect } from 'chai';
import * as dictionary from 'src/tdlDictionary.js';
import * as refererDetection from 'src/refererDetection.js';
import * as events from 'src/events.js';
import { config } from 'src/config.js';
import { EVENTS } from 'src/constants.js';
import { auctionManager } from 'src/auctionManager.js';
import { getGlobal } from 'src/prebidGlobal.js';
import { getStorageManager } from 'src/storageManager.js';
import { checkAdUnitSetup, startAuction } from 'src/prebid.js';
import { processBidderRequests, registerBidder } from 'src/adapters/bidderFactory.js';
import { _internal as videoCacheInternal, callPrebidCache, store, storeBatch, storeLocally } from 'src/videoCache.js';
import { labelDerived, termsOf } from 'src/tdlDerived.js';
import * as utils from 'src/utils.js';
import { Renderer } from 'src/Renderer.js';
import { makebidInterceptor } from 'modules/debugging/bidInterceptor.js';
import makeResponseResolvers from 'modules/debugging/responses.js';
import { tdlScope } from 'src/tdlScope.js';
import { MODULE_TYPE_ANALYTICS } from 'src/activities/modules.js';
import { server } from 'test/mocks/xhr.js';
import { getHook } from 'src/hook.js';
import { markWinningBid, getRenderingData, doRender } from 'src/adRendering.js';
import { beforeInitAuction } from 'src/auction.js';
import { getCreativeDefaultRendererSource } from 'src/creativeRenderers.js';
import { enrichFPD } from 'src/fpd/enrichment.js';
import { normalizeFPD } from 'src/fpd/normalize.js';
import { isMessageAllowed, receiveMessage } from 'src/secureCreatives.js';
import { getHighestCpmBidsFromBidPool, targeting } from 'src/targeting.js';
import { isRendererAllowed } from 'src/utils/renderers.js';
import { videoBidRequiresRenderer } from 'src/video.js';
import { buildActivityParams } from 'src/activities/params.js';
import 'modules/prebidServerBidAdapter/index.js';
import 'modules/yieldoneAnalyticsAdapter.js';
import { buildGamVideoUrl } from 'modules/gamAdServerVideo.js';
import { getNativeRenderingData, setNativeResponseProperties } from 'src/native.js';
import { enable as enableGpt, disable as disableGpt, makeSlot } from 'test/spec/integration/faker/googletag.js';
import { getPPID } from 'src/adserver.js';
import { init as initUserIds, setSubmoduleRegistry } from 'modules/userId/index.js';
import 'modules/videoModule/index.js';
import { filterBidData } from 'modules/dataControllerModule/index.js';
import adapterManager from 'src/adapterManager.js';
import { spec as livewrapped } from 'modules/livewrappedBidAdapter.js';
import { spec as eplanning } from 'modules/eplanningBidAdapter.js';
import { medianetRtdModule } from 'modules/medianetRtdProvider.js';
import { onBidResponseEvent as mileOnBidResponse } from 'modules/mileRtdProvider.js';
import yandexAnalytics, { EVENTS_TO_TRACK } from 'modules/yandexAnalyticsAdapter.js';
import { getUserSyncs as mgidUserSyncs } from 'libraries/mgidUtils/mgidUtils.js';
import * as rtdModule from 'modules/rtdModule/index.js';
import AnalyticsAdapter from 'libraries/analyticsAdapter/AnalyticsAdapter.js';
import { bindHooks, bindReads } from 'src/tdlBinding.js';
import { tdlControl } from 'src/tdlControl.js';
import 'modules/genericAnalyticsAdapter.js';
import 'modules/appnexusBidAdapter.js';
import 'modules/ixBidAdapter.js';
import { resetCurrency, setOrtbCurrency } from 'modules/currency.js';
import 'modules/priceFloors.js';
import 'modules/multibid/index.js';
import 'modules/dchain.js';
import 'modules/schain.js';
import 'modules/dsaControl.js';
import { addBidResponseHook as filterBidResponse, BID_CATEGORY_REJECTION_REASON, BID_MEDIA_TYPE_REJECTION_REASON } from 'modules/bidResponseFilter/index.js';
import 'modules/fpdModule/index.js';
import { resetPreviousAuctionInfo } from 'modules/previousAuctionInfo/index.js';
import 'modules/sizeMappingV2.js';
import 'modules/consentManagementTcf.js';
import 'modules/consentManagementUsp.js';
import 'modules/rules/index.js';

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
// Core hooks registered by vendor modules follow the same four cases, and
// then what a hook's writes do. Browser storage, a stated limit, is at the end,
// measured rather than assumed.

const PUBLISHER = 'publisher.example';
const WITHHELD = ['the receiver does not advertise the TDL', 'the publisher does not advertise the TDL', 'the check cannot decide'];
const BOTH = 'both advertise the TDL';
let count = 0;

// The outcome of TDL-Verify for one test, as the inlined dictionary and the
// page domain. Each test names a TDL of its own, because the rule keeps what
// it reads of a TDL for the life of the page.
// `others` are receivers the publisher pairs for the TDL wherever the check
// can decide, so a test can show the receiver doesn't get what they're given.
function tdlVerify(sandbox, receiver, outcome, others = []) {
  const terms = `https://terms.example/route/${++count}.txt`;
  const entries = {
    [WITHHELD[0]]: { [terms]: { [PUBLISHER]: ['someone-else', ...others] } },
    [WITHHELD[1]]: { [terms]: Object.assign({ 'other-publisher.example': [receiver] }, others.length > 0 ? { [PUBLISHER]: others } : {}) },
    [WITHHELD[2]]: {},
    [BOTH]: { [terms]: { [PUBLISHER]: [receiver, ...others] } },
  };
  sandbox.replace(dictionary, 'TDL_DICTIONARY', entries[outcome]);
  const real = refererDetection.getRefererInfo;
  sandbox.stub(refererDetection, 'getRefererInfo').callsFake(() => Object.assign({}, real(), {
    domain: outcome === WITHHELD[2] ? undefined : `www.${PUBLISHER}`,
  }));
  return terms;
}

// Two bidders for whole auctions, registered as core registers any bidder.
// Each records what it is handed. The first answers with a bid whose meta
// carries the TDL of the test, set in `bidMeta`.
const handed = { tdlRouteA: [], tdlRouteB: [] };
const handedRaw = { tdlRouteA: [], tdlRouteB: [] };
const deletion = { tdlRouteA: [], tdlRouteB: [] };
let bidMeta = null;
// The currency of the first bidder's bid, and whether its request body is
// text it builds from the user data it was handed.
let bidCurrency = 'USD';
let bodyFromUser = false;
// A renderer the first bidder supplies on its bid, where set.
let bidRenderer = null;
// Fields the first bidder adds to each bid, where set, and the fields of each
// further bid it gives for a request.
let bidExtra = null;
let extraBids = [];
// Whether the first bidder hands back, on its bid, the renderer of the request,
// itself (true) or a spread copy of it ('copy').
let rendererFromRequest = false;
['tdlRouteA', 'tdlRouteB'].forEach((code) => registerBidder({
  code,
  isBidRequestValid: () => true,
  buildRequests: (bids, bidderRequest) => {
    handed[code].push(JSON.stringify({ ortb2: bidderRequest.ortb2, bids }));
    handedRaw[code].push({ bidderRequest, bids });
    const data = bodyFromUser ? JSON.stringify(bidderRequest.ortb2?.user ?? {}) : '{}';
    return code === 'tdlRouteA' && bidMeta != null ? [{ method: 'POST', url: 'https://bidder-a.example/bid', data, bids }] : [];
  },
  onDataDeletionRequest: (bidderRequests) => deletion[code].push(JSON.stringify(bidderRequests)),
  interpretResponse: (response, request) => request.bids.flatMap((bid) => [{}, ...extraBids].map((extra) => ({
    requestId: bid.bidId,
    cpm: 1,
    currency: bidCurrency,
    width: 300,
    height: 250,
    ad: '<div></div>',
    ttl: 60,
    creativeId: 'creative',
    netRevenue: true,
    mediaType: 'banner',
    meta: bidMeta,
    ...(bidRenderer != null ? { renderer: bidRenderer } : {}),
    ...(rendererFromRequest ? { renderer: rendererFromRequest === 'copy' ? { ...bid.renderer } : bid.renderer } : {}),
    ...(bidExtra ?? {}),
    ...extra,
  }))),
}));

// A bidder whose callbacks record what core hands them.
const called = {};
registerBidder({
  code: 'tdlRouteCallbacks',
  isBidRequestValid: () => true,
  buildRequests: () => [],
  interpretResponse: () => [],
  ...Object.fromEntries(['onBidWon', 'onTimeout', 'onSetTargeting', 'onBidderError', 'onBidBillable', 'onBidViewable', 'onAdRenderSucceeded', 'onIntervention']
    .map((method) => [method, (handed) => { called[method] = JSON.stringify(handed); }])),
});

// A bidder that bids, and whose callbacks write to what core hands them, as a
// bidder fills its price macro in the creative in onBidWon (deltaprojects) or
// marks a bid it has reported. Each callback records what it was handed.
const WRITES = 'tdlRouteWrites';
const wrote = {};
let writesMeta = null;
let writesRenderer = null;
registerBidder({
  code: WRITES,
  isBidRequestValid: () => true,
  buildRequests: (bids) => (writesMeta != null ? [{ method: 'POST', url: 'https://bidder-w.example/bid', data: '{}', bids }] : []),
  interpretResponse: (response, request) => request.bids.map((bid) => ({
    requestId: bid.bidId,
    cpm: 1,
    currency: 'USD',
    width: 300,
    height: 250,
    ad: '<div>price=${AUCTION_PRICE:B64}</div>',
    ttl: 60,
    creativeId: 'creative',
    netRevenue: true,
    mediaType: 'banner',
    meta: writesMeta,
    ...(writesRenderer != null ? { renderer: writesRenderer } : {}),
  })),
  ...Object.fromEntries(['onBidWon', 'onTimeout', 'onSetTargeting', 'onBidderError', 'onBidBillable', 'onBidViewable', 'onAdRenderSucceeded', 'onIntervention']
    .map((method) => [method, (handed) => {
      wrote[method] = handed;
      const target = Array.isArray(handed) ? handed[0] : (handed.bidderRequest ?? handed.bid ?? handed);
      target.written = method;
      if (method === 'onBidWon') {
        handed.ad = handed.ad.replace('${AUCTION_PRICE:B64}', 'won');
      }
    }])),
});

// The global as a module keeps it from load, as the build binds it (the
// plugin puts exactly this call in place of the module's getGlobal import).
const keeper = bindReads({ components: [['bidder', 'keeper']] });
const keptAtLoad = keeper.getGlobal();

const labeled = (terms, data) => Object.assign({}, data, { ext: Object.assign({}, data.ext, { tdl: [terms] }) });

// Waits 5 ms from a fresh task, so waits in a loop don't nest. Safari delays
// the 11th and later timers of a nested chain after some time in a page.
const freshWait5 = () => new Promise((resolve) => {
  const fresh = new MessageChannel();
  fresh.port1.onmessage = () => {
    fresh.port1.close();
    setTimeout(resolve, 5);
  };
  fresh.port2.postMessage(null);
});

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
  function route(receiver, arrives, others) {
    WITHHELD.forEach((outcome) => {
      it(`gives ${receiver} nothing labeled where ${outcome}`, async function () {
        expect(await arrives(tdlVerify(sandbox, receiver, outcome, others))).to.equal(false);
      });
    });
    it(`gives ${receiver} the labeled data where ${BOTH}`, async function () {
      expect(await arrives(tdlVerify(sandbox, receiver, BOTH, others))).to.equal(true);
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

  // A module that writes into data it read writes, once a label has been seen
  // on the page, through its live view, so the write reaches the shared data
  // as it does without the rule, after the read has returned too, and what
  // the module may not have stays where it was. Measured with mile, source as
  // shipped, which writes its targeting onto the auction's ad units from a
  // promise.
  describe('a module\'s write into what it read', function () {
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

    it('gives mile nothing labeled and lands its write where the ad unit carries a TDL it is not paired for', async function () {
      const terms = tdlVerify(sandbox, 'rtd:mile', WITHHELD[0]);
      await run({ code: 'slot', ortb2Imp: labeled(terms, { ext: { data: { segment: 's' } } }) });
      const seen = window.mileRtdRuntimeUtils.extractAuctionSnapshot.args[0][0].adUnits[0];
      expect(seen.ortb2Imp?.ext?.data?.segment).to.equal(undefined);
      expect(adUnit.adserverTargeting).to.deep.equal({ mile_rtd: 'segA' });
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
  // A vendor module's hook on a core function, as the build binds it: the
  // plugin turns each `x.before(fn, priority)`, `x.after(fn, priority)` and
  // `x.getHooks(options)` in a module that is a party into this call, with the
  // module's receivers from its metadata.
  const asModule = (components) => bindHooks({ components });

  // Registers `probe` on `hookable` as the module would, with an observer that
  // runs right after it, unbound, as the next hook or core would, and records
  // what the module passed on. The observer stops the call, so core's own
  // function doesn't run for a before hook.
  function withHook(components, hookable, kind, probe, run) {
    const hooks = asModule(components);
    const passedOn = {};
    const observer = function (next, ...args) {
      passedOn.args = args;
      if (kind === 'before') {
        next.bail();
      } else {
        next(...args);
      }
    };
    hooks(hookable, kind, probe, 1000);
    hookable[kind](observer, 999);
    try {
      run();
    } finally {
      expect(hooks(hookable, 'getHooks', { hook: probe }).length).to.equal(1);
      hooks(hookable, 'getHooks', { hook: probe }).remove();
      hookable.getHooks({ hook: observer }).remove();
    }
    return passedOn.args;
  }

  const eidOf = (terms, source) => labeled(terms, { source, uids: [{ id: source }] });
  const sources = (eids) => (eids || []).map((eid) => eid.source);
  const fragments = (terms) => ({ global: { user: { ext: { eids: [eidOf(terms, 'labeled.example'), { source: 'plain.example', uids: [{ id: 'p' }] }] } } }, bidder: {} });
  const AD_UNITS = [{ code: 'slot', mediaTypes: { banner: { sizes: [[300, 250]] } }, bids: [{ bidder: 'appnexus', params: { placementId: 1 } }] }];

  // Each hook a vendor module registers on a core function, by the function
  // and by before or after. MEASURED by the plugin's rewrite of every
  // `.before(`, `.after(` and `.getHooks(` call in the vendor files (only
  // these five modules have any).
  const HOOKS = [
    {
      name: 'startAuction, before (encypher x2, stackup, transfon x2)',
      modules: [['rtd', 'encypher'], ['rtd', 'stackupRtd'], ['rtd', 'transfonSecurity']],
      hookable: startAuction,
      kind: 'before',
      run: (terms) => startAuction({ adUnits: [], ortb2Fragments: fragments(terms) }),
      read: ([options]) => sources(options?.ortb2Fragments?.global?.user?.ext?.eids),
    },
    {
      name: 'makeBidRequests, before (transfon)',
      modules: [['rtd', 'transfonSecurity']],
      hookable: adapterManager.makeBidRequests,
      kind: 'before',
      run: (terms) => adapterManager.makeBidRequests(AD_UNITS, 1, 'auction', 1000, [], fragments(terms)),
      read: (args) => sources(args[5]?.global?.user?.ext?.eids),
    },
    {
      name: 'makeBidRequests, after, with appnexus paired for the TDL (transfon)',
      modules: [['rtd', 'transfonSecurity']],
      others: ['appnexus'],
      hookable: adapterManager.makeBidRequests,
      kind: 'after',
      run: (terms) => adapterManager.makeBidRequests(AD_UNITS, 1, 'auction', 1000, [], fragments(terms)),
      read: ([requests]) => (requests || []).flatMap((request) => sources(request.ortb2?.user?.ext?.eids)),
    },
    {
      name: 'processBidderRequests, before (raveltech)',
      modules: [['rtd', 'raveltech']],
      hookable: processBidderRequests,
      kind: 'before',
      run: (terms) => processBidderRequests({ code: 'appnexus' }, [{ bidId: 'b1', userIdAsEids: [eidOf(terms, 'labeled.example')] }],
        { bidderCode: 'appnexus', ortb2: fragments(terms).global }, () => {}, (fn) => fn, {}),
      read: (args) => sources(args[2]?.ortb2?.user?.ext?.eids).concat(sources(args[1]?.[0]?.userIdAsEids)),
    },
    {
      name: 'callPrebidCache, before (magnite analytics)',
      modules: [['analytics', 'magnite']],
      hookable: callPrebidCache,
      kind: 'before',
      run: (terms) => callPrebidCache({}, { adId: 'b1', bidder: 'appnexus', signal: labeled(terms, { id: 'labeled' }) }, () => {}, {}),
      read: (args) => args[1]?.signal?.id === 'labeled' ? ['labeled.example'] : [],
    },
  ];

  describe('core hooks registered by vendor modules, as the build binds them', function () {
    HOOKS.forEach((hook) => {
      hook.modules.forEach(([moduleType, moduleName]) => {
        describe(`${hook.name}, as ${moduleType}:${moduleName}`, function () {
          route(`${moduleType}:${moduleName}`, (terms) => {
            let seen;
            withHook([[moduleType, moduleName]], hook.hookable, hook.kind, function (next, ...args) {
              seen = hook.read(args);
              next(...args);
            }, () => hook.run(terms));
            return seen.includes('labeled.example');
          }, hook.others);
        });
      });
    });

    // A label has been seen on the page by now, so the module is handed its
    // own copy even where nothing in the arguments is labeled.
    it('gives a module its own copy of the arguments, and keeps what it passes on, where nothing is labeled', function () {
      tdlVerify(sandbox, 'rtd:transfonSecurity', WITHHELD[0]);
      const options = { adUnits: [], ortb2Fragments: { global: { user: { ext: { eids: [{ source: 'plain.example', uids: [{ id: 'p' }] }] } } }, bidder: {} } };
      let given;
      const passed = withHook([['rtd', 'transfonSecurity']], startAuction, 'before', function (next, received) {
        given = received;
        received.ortb2Fragments.global.user.ext.eids = [];
        next(received);
      }, () => startAuction(options));
      expect(given).to.not.equal(options);
      expect(passed[0]).to.equal(options);
      expect(passed[0].ortb2Fragments.global.user.ext.eids).to.deep.equal([]);
    });
  });

  describe('a hook\'s writes, where data carries a TDL the module is not paired for', function () {
    it('lands a write to what the module could see, and keeps the labeled element it could not', function () {
      const terms = tdlVerify(sandbox, 'rtd:transfonSecurity', WITHHELD[0]);
      const options = { adUnits: [], ortb2Fragments: fragments(terms) };
      const passed = withHook([['rtd', 'transfonSecurity']], startAuction, 'before', function (next, received) {
        received.ortb2Fragments.global.user.ext.eids.push({ source: 'added.example', uids: [{ id: 'a' }] });
        received.ortb2Fragments.global.site = { page: 'https://publisher.example/' };
        next(received);
      }, () => startAuction(options));
      expect(passed[0]).to.equal(options);
      expect(sources(passed[0].ortb2Fragments.global.user.ext.eids)).to.have.members(['labeled.example', 'plain.example', 'added.example']);
      expect(passed[0].ortb2Fragments.global.site.page).to.equal('https://publisher.example/');
    });

    it('keeps the labeled element where the module empties the list that holds it', function () {
      const terms = tdlVerify(sandbox, 'rtd:transfonSecurity', WITHHELD[0]);
      const passed = withHook([['rtd', 'transfonSecurity']], startAuction, 'before', function (next, received) {
        received.ortb2Fragments.global.user.ext.eids = [];
        next(received);
      }, () => startAuction({ adUnits: [], ortb2Fragments: fragments(terms) }));
      expect(sources(passed[0].ortb2Fragments.global.user.ext.eids)).to.deep.equal(['labeled.example']);
    });

    it('keeps the labeled element where the module passes on a new object in place of the argument', function () {
      const terms = tdlVerify(sandbox, 'rtd:transfonSecurity', WITHHELD[0]);
      const passed = withHook([['rtd', 'transfonSecurity']], startAuction, 'before', function (next, received) {
        next({ adUnits: [], ortb2Fragments: { global: { user: { ext: { eids: [] } }, site: { page: 'new' } }, bidder: {} } });
      }, () => startAuction({ adUnits: [], ortb2Fragments: fragments(terms) }));
      expect(sources(passed[0].ortb2Fragments.global.user.ext.eids)).to.deep.equal(['labeled.example']);
      expect(passed[0].ortb2Fragments.global.site.page).to.equal('new');
    });
  });

  describe('a hook\'s removals and replacements', function () {
    // Each runs where the module, transfon unless named, doesn't advertise the
    // TDL, where the check can't decide, and, as the control, where both
    // advertise it. Appnexus is paired wherever the check can decide.
    const CASES = [WITHHELD[0], WITHHELD[2], BOTH];
    const TWO_BIDDERS = [{ code: 'slot', mediaTypes: { banner: { sizes: [[300, 250]] } }, bids: [{ bidder: 'appnexus', params: { placementId: 1 } }, { bidder: 'ix', params: { siteId: '1', size: [300, 250] } }] }];
    const holdsLabeled = (value) => JSON.stringify(value).includes('labeled.example');
    function threeWays(title, test, receiver = 'rtd:transfonSecurity') {
      CASES.forEach((outcome) => {
        it(`${title}, where ${outcome}`, function () {
          test(tdlVerify(sandbox, receiver, outcome, ['appnexus']), outcome);
        });
      });
    }

    threeWays('transfon blocks the auction with labeled data present', (terms) => {
      const passed = withHook([['rtd', 'transfonSecurity']], adapterManager.makeBidRequests, 'after', function (next) {
        next([]);
      }, () => adapterManager.makeBidRequests(TWO_BIDDERS, 1, 'auction', 1000, [], fragments(terms)));
      expect(passed[0]).to.deep.equal([]);
    });

    threeWays('a receiver that removes one bidder request removes the labeled elements in it', (terms, outcome) => {
      let before;
      const passed = withHook([['rtd', 'transfonSecurity']], adapterManager.makeBidRequests, 'after', function (next, requests) {
        before = requests.map((request) => request.bidderCode);
        next(requests.filter((request) => request.bidderCode !== 'appnexus'));
      }, () => adapterManager.makeBidRequests(TWO_BIDDERS, 1, 'auction', 1000, [], fragments(terms)));
      expect(before).to.have.members(['appnexus', 'ix']);
      expect(passed[0].map((request) => request.bidderCode)).to.deep.equal(['ix']);
      expect(holdsLabeled(passed[0])).to.equal(false);
    });

    threeWays('a receiver that removes an unlabeled eid leaves the labeled eid in place', (terms) => {
      const passed = withHook([['rtd', 'transfonSecurity']], startAuction, 'before', function (next, options) {
        const user = options.ortb2Fragments.global.user;
        user.ext.eids = user.ext.eids.filter((eid) => eid.source !== 'plain.example');
        next(options);
      }, () => startAuction({ adUnits: [], ortb2Fragments: fragments(terms) }));
      expect(sources(passed[0].ortb2Fragments.global.user.ext.eids)).to.deep.equal(['labeled.example']);
    });

    threeWays('a receiver that replaces ortb2.user with a spread copy keeps the labeled eids', (terms) => {
      const passed = withHook([['rtd', 'transfonSecurity']], startAuction, 'before', function (next, options) {
        const global = options.ortb2Fragments.global;
        global.user = { ...global.user, keywords: 'added' };
        next(options);
      }, () => startAuction({ adUnits: [], ortb2Fragments: fragments(terms) }));
      const user = passed[0].ortb2Fragments.global.user;
      expect(user.keywords).to.equal('added');
      expect(sources(user.ext.eids)).to.have.members(['labeled.example', 'plain.example']);
    });

    threeWays('a receiver that replaces the eids with a spread copy of the list keeps the labeled eid', (terms) => {
      const passed = withHook([['rtd', 'transfonSecurity']], startAuction, 'before', function (next, options) {
        const user = options.ortb2Fragments.global.user;
        user.ext = { ...user.ext, eids: [...user.ext.eids, { source: 'added.example', uids: [{ id: 'a' }] }] };
        next(options);
      }, () => startAuction({ adUnits: [], ortb2Fragments: fragments(terms) }));
      expect(sources(passed[0].ortb2Fragments.global.user.ext.eids)).to.have.members(['labeled.example', 'plain.example', 'added.example']);
    });

    threeWays('a receiver that puts a value of another shape in place of the eids drops the labeled eid there and moves it nowhere', (terms) => {
      const passed = withHook([['rtd', 'transfonSecurity']], startAuction, 'before', function (next, options) {
        options.ortb2Fragments.global.user.ext.eids = 'none';
        next(options);
      }, () => startAuction({ adUnits: [], ortb2Fragments: fragments(terms) }));
      expect(passed[0].ortb2Fragments.global.user.ext.eids).to.equal('none');
      expect(holdsLabeled(passed[0])).to.equal(false);
    });

    // Encypher keeps the ad units array its startAuction hook was handed and
    // injects only where its RTD getBidRequestData is handed the same array
    // (encypherRtdProvider.ts lines 363 to 375). Once a label has been seen on
    // the page, both are handed encypher's own copy, and it is the same one.
    threeWays('encypher\'s hook and its RTD hand-off see the same ad units array', (terms) => {
      const kept = new WeakSet();
      const adUnits = [{ code: 'slot', ortb2Imp: { ext: { data: labeled(terms, { id: 'labeled.example' }) } }, bids: [] }];
      const options = { adUnits, ortb2Fragments: { global: {}, bidder: {} } };
      withHook([['rtd', 'encypher']], startAuction, 'before', function (next, received) {
        kept.add(received.adUnits);
        next(received);
      }, () => startAuction(options));
      const scope = tdlControl.keptScopeFor('rtd', 'encypher', options.adUnits);
      expect(kept.has(scope.version)).to.equal(true);
      scope.mergeBack();
    }, 'rtd:encypher');

    // Transfon's enforceBlock replaces the ad units with copies that have no
    // bids (transfonSecurityRtdProvider.js lines 378 to 386 and 422). This does
    // the same through the binding and measures what a bid it couldn't see does.
    threeWays('transfon\'s ad unit block, where one bid it cannot see is labeled', (terms, outcome) => {
      const adUnits = [{ code: 'slot', mediaTypes: { banner: { sizes: [[300, 250]] } }, bids: [labeled(terms, { bidder: 'appnexus', params: { placementId: 1 } }), { bidder: 'ix', params: { siteId: '1' } }] }];
      const passed = withHook([['rtd', 'transfonSecurity']], startAuction, 'before', function (next, options) {
        options.adUnits = options.adUnits.map(({ ortb2Imp, ...adUnit }) => ({ ...adUnit, bids: [] }));
        next(options);
      }, () => startAuction({ adUnits, ortb2Fragments: { global: {}, bidder: {} } }));
      // The labeled bid transfon couldn't see is never removed, so it stays in
      // the new ad unit, and only where transfon could see it does the block
      // take it out. Its auction is still blocked at makeBidRequests, above.
      expect(passed[0].adUnits[0].bids.map((bid) => bid.bidder)).to.deep.equal(outcome === BOTH ? [] : ['appnexus']);
    });

    // Magnite's analytics adapter keeps the bid its callPrebidCache hook was
    // handed and looks for it in a later BID_RESPONSE event
    // (magniteAnalyticsAdapter.js lines 690 and 772), which reaches it through
    // the analytics library's version, not a write scope.
    threeWays('magnite\'s cache hook and its BID_RESPONSE event see the same bid', (terms) => {
      const bid = { adId: 'b1', bidder: 'appnexus', signal: labeled(terms, { id: 'labeled' }) };
      const cached = new WeakSet();
      withHook([['analytics', 'magnite']], callPrebidCache, 'before', function (next, ...args) {
        cached.add(args[1]);
        next(...args);
      }, () => callPrebidCache({}, bid, () => {}, {}));
      const seen = tdlControl.versionFor('analytics', 'magnite', bid);
      // Measured: never the same object, as once a label has been seen on the
      // page the hook is handed its own copy of the bid.
      expect(cached.has(seen)).to.equal(false);
    }, 'analytics:magnite');

    // Transfon marks the ortb2Fragments object it blocks in a startAuction hook
    // and looks for the same object in its makeBidRequests hook
    // (transfonSecurityRtdProvider.js lines 398 and 424). This measures whether
    // the two hook calls see the same object.
    threeWays('transfon\'s two hooks see the same ortb2Fragments object', (terms) => {
      const marked = new WeakSet();
      const options = { adUnits: [], ortb2Fragments: fragments(terms) };
      withHook([['rtd', 'transfonSecurity']], startAuction, 'before', function (next, received) {
        marked.add(received.ortb2Fragments);
        next(received);
      }, () => startAuction(options));
      let found;
      withHook([['rtd', 'transfonSecurity']], adapterManager.makeBidRequests, 'before', function (next, ...args) {
        found = marked.has(args[5]);
        next(...args);
      }, () => adapterManager.makeBidRequests(TWO_BIDDERS, 1, 'auction', 1000, [], options.ortb2Fragments));
      expect(found).to.equal(true);
    });
  });

  // Which of Prebid.js's own modules hooks core as Prebid.js, unwrapped, and
  // which as a receiver, is decided at build (plugins/tdlBinding.js,
  // PREBID_JS_HOOKS) by whether the module sends request data out of Prebid.js.
  describe('a Prebid.js module\'s hook, unwrapped (dataController, source as shipped)', function () {
    it('sees a labeled eid the publisher has not paired with anyone and removes it as configured', async function () {
      const terms = tdlVerify(sandbox, 'prebid:dataControllerModule', WITHHELD[0]);
      config.setConfig({ dataController: { filterEIDwhenSDA: ['*'] } });
      const options = {
        adUnits: [{ code: 'slot', mediaTypes: { banner: { sizes: [[300, 250]] } }, bids: [{ bidder: 'appnexus', params: { placementId: 1 } }] }],
        ortb2Fragments: { global: { user: { data: [{ name: 'segments.example', segment: [{ id: '1' }] }], ext: { eids: [eidOf(terms, 'labeled.example')] } } }, bidder: { appnexus: {} } },
      };
      let seen;
      let reached;
      const passedOn = new Promise((resolve) => { reached = resolve; });
      const observer = function (next, received) {
        seen = received.ortb2Fragments.global.user.ext.eids;
        reached();
        next.bail();
      };
      startAuction.before(observer, 1);
      try {
        startAuction(options);
        await passedOn;
      } finally {
        startAuction.getHooks({ hook: observer }).remove();
        startAuction.getHooks({ hook: filterBidData }).remove();
      }
      expect(seen).to.deep.equal([]);
    });
  });

  describe('a Prebid.js module\'s hook as a receiver (gptPreAuction makeBidRequests before, as the build binds it)', function () {
    route('prebid:gptPreAuction', (terms) => {
      let seen;
      withHook([['prebid', 'gptPreAuction']], adapterManager.makeBidRequests, 'before', function (next, ...args) {
        seen = sources(args[5]?.global?.user?.ext?.eids);
        next(...args);
      }, () => adapterManager.makeBidRequests(AD_UNITS, 1, 'auction', 1000, [], fragments(terms)));
      return seen.includes('labeled.example');
    });
  });

  describe('a stated limit, browser storage', function () {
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
  });

  // A whole auction with Prebid.js's own modules on, for routes 1 and 4.
  const MODULES_ON = {
    currency: { adServerCurrency: 'USD', rates: { USD: { USD: 1 } } },
    floors: { enforcement: { enforceJS: false }, data: { currency: 'USD', schema: { fields: ['mediaType'] }, values: { '*': 0.01 } } },
    multibid: [{ bidder: 'tdlRouteA', maxBids: 2 }],
    dchain: { validation: 'off' },
    schain: { validation: 'off', config: { ver: '1.0', complete: 1, nodes: [{ asi: 'publisher.example', sid: '1', hp: 1 }] } },
    firstPartyData: { skipValidations: true },
    previousAuctionInfo: { enabled: true, bidders: ['tdlRouteA', 'tdlRouteB'] },
    bidResponseFilter: { cat: { blockUnknown: false }, adv: { blockUnknown: false } },
    consentManagement: {
      gdpr: { cmpApi: 'static', timeout: 0, consentData: { getTCData: { tcString: 'CO', gdprApplies: false } } },
      usp: { cmpApi: 'static', timeout: 0, consentData: { getUSPData: { uspString: '1---' } } },
    },
  };

  function labeledRequest(terms) {
    return {
      adUnits: [{
        code: 'slot',
        mediaTypes: { banner: { sizeConfig: [{ minViewPort: [0, 0], sizes: [[300, 250]] }] } },
        ortb2Imp: { ext: { data: labeled(terms, { id: 'labeled.example' }) } },
        bids: [{ bidder: 'tdlRouteA', params: {} }, { bidder: 'tdlRouteB', params: {} }],
      }],
      ortb2: {
        regs: { ext: { dsa: { dsarequired: 1 } } },
        user: {
          data: [labeled(terms, { name: 'labeled.example', segment: [{ id: '1' }] })],
          ext: { eids: [eidOf(terms, 'labeled.example'), { source: 'plain.example', uids: [{ id: 'p' }] }] },
        },
      },
    };
  }

  async function wholeAuction(terms, { withBid = false, settings = {}, base = MODULES_ON } = {}) {
    handed.tdlRouteA.length = 0;
    handed.tdlRouteB.length = 0;
    bidMeta = withBid ? labeled(terms, { advertiserDomains: ['labeled.example'], mediaType: 'banner' }) : null;
    server.respondWith('POST', 'https://bidder-a.example/bid', [200, { 'Content-Type': 'application/json' }, '{}']);
    config.setConfig(base);
    config.setConfig(settings);
    const { adUnits, ortb2 } = labeledRequest(terms);
    const done = new Promise((resolve) => getGlobal().requestBids({ adUnits, ortb2, timeout: 1000, bidsBackHandler: resolve }));
    if (withBid) {
      for (let i = 0; i < 20; i++) {
        await freshWait5();
        server.respond();
      }
    }
    await done;
    bidMeta = null;
    bidCurrency = 'USD';
    bodyFromUser = false;
  }

  // Route 1. Prebid.js's own modules hook core unwrapped, as Prebid.js. With
  // each class of them on, in a whole auction, a receiver after them gets the
  // labeled data only where it is paired, and the never paired bidder never
  // does, so none of them puts labeled data back after core's filtering point
  // (the makeBidRequests hooks core installs at load). Their settings are kept
  // to what needs no network call and no consent platform on the page.
  describe('route 1, the unwrapped hooks of Prebid.js\'s own modules, in a whole auction', function () {
    describe('before the filtering point: what a bidder after the modules is handed', function () {
      route('tdlRouteA', async (terms) => {
        await wholeAuction(terms);
        expect(handed.tdlRouteB.length).to.equal(1);
        expect(handed.tdlRouteB[0]).to.not.include('labeled.example');
        expect(handed.tdlRouteA.length).to.equal(1);
        return handed.tdlRouteA[0].includes('labeled.example');
      });
    });

    // An analytics adapter on the analytics library that writes down each
    // event as the library hands it over. The generic adapter batches events
    // and reads them later, after a module may have changed the objects they
    // hold, which is a module keeping a reference and reading it later.
    describe('after the filtering point: what an analytics adapter after the bid response hooks is handed', function () {
      let tracked;
      beforeEach(function () {
        tracked = [];
        const adapter = new AnalyticsAdapter({ url: 'https://analytics.example/endpoint', analyticsType: 'endpoint' });
        adapter.track = (event) => tracked.push(JSON.stringify(event));
        adapterManager.registerAnalyticsAdapter({ adapter, code: 'tdlRouteAnalytics' });
        adapterManager.enableAnalytics({ provider: 'tdlRouteAnalytics' });
      });
      afterEach(function () {
        adapterManager.getAnalyticsAdapter('tdlRouteAnalytics')?.adapter.disableAnalytics();
        delete adapterManager.analyticsRegistry.tdlRouteAnalytics;
      });
      route('analytics:tdlRouteAnalytics', async (terms) => {
        await wholeAuction(terms, { withBid: true });
        const response = tracked.find((event) => event.includes(`"eventType":"${EVENTS.BID_RESPONSE}"`));
        expect(response).to.include('"hb_bidder":"tdlRouteA"');
        return tracked.join().includes('labeled.example');
      }, ['tdlRouteA']);
    });
  });

  // Route 2. A vendor module's hook on any core function, bound as the plugin
  // binds a vendor module, on every hookable among the 36 whose arguments or
  // result can carry request data. Each argument holds a labeled element
  // nested in it. callDataDeletionRequest, discloseStorageUse,
  // enableAnalyticsCb and the submodule registries carry none and are left
  // out. getPPID takes no argument and gives no request data.
  describe('route 2, a vendor hook on each hookable that can carry request data', function () {
    const NAMED = ['requestBids', 'startAuction', 'makeBidRequests', 'processBidderRequests', 'processPBSRequest', 'addBidderRequests',
      'filterBidsForAdUnit', 'setupAdUnitMediaTypes', 'partitionBidders', 'checkAdUnitSetup', 'addBidResponse', 'bidsBackCallback',
      'setTargetingForGPT', 'targetingDone', 'updateVast', 'callPrebidCache', 'checkAudioBidSetup', 'registerSyncs'];
    const IMPORTED = {
      markWinningBid,
      getRenderingData,
      doRender,
      beforeInitAuction,
      getCreativeDefaultRendererSource,
      enrichFPD,
      normalizeFPD,
      isMessageAllowed,
      getHighestCpmBidsFromBidPool,
      isRendererAllowed,
      videoBidRequiresRenderer,
      buildActivityParams,
    };
    const hookables = Object.assign(Object.fromEntries(NAMED.map((name) => [name, getHook(name)])), IMPORTED);
    const carrying = (terms) => Array.from({ length: 5 }, (_, index) => ({ position: index, nested: labeled(terms, { id: 'labeled.example' }) }));

    Object.entries(hookables).forEach(([name, hookable]) => {
      describe(`${name}, before`, function () {
        route('rtd:tdlRouteProbe', (terms) => {
          let seen;
          withHook([['rtd', 'tdlRouteProbe']], hookable, 'before', function (next, ...args) {
            seen = JSON.stringify(args);
            next(...args);
          }, () => hookable(...carrying(terms)));
          expect(seen).to.include('"position":0');
          return seen.includes('labeled.example');
        });
      });
    });

    // Core functions whose body hands its argument back, so an after hook sees
    // a result that carries request data.
    const AFTER = {
      buildActivityParams: (terms) => ({ position: 0, nested: labeled(terms, { id: 'labeled.example' }) }),
      normalizeFPD: (terms) => ({ global: { position: 0, nested: labeled(terms, { id: 'labeled.example' }) }, bidder: {} }),
    };
    Object.entries(AFTER).forEach(([name, argument]) => {
      describe(`${name}, after`, function () {
        route('rtd:tdlRouteProbe', (terms) => {
          let seen;
          const hooks = asModule([['rtd', 'tdlRouteProbe']]);
          const probe = function (next, result) {
            seen = JSON.stringify(result);
            next(result);
          };
          hooks(hookables[name], 'after', probe, 1000);
          try {
            hookables[name](argument(terms));
          } finally {
            hooks(hookables[name], 'getHooks', { hook: probe }).remove();
          }
          expect(seen).to.include('"position":0');
          return seen.includes('labeled.example');
        });
      });
    });

    // A promise core hands a hook, as an argument or as an after hook's
    // result, becomes a promise of the receiver's version of what it
    // resolves to, and what the hook passes on resolves to the real value
    // with the hook's writes merged in.
    const PROMISED = [
      ['enrichFPD, after', () => enrichFPD, 'after', (hookable, fpd) => hookable(Promise.resolve(fpd))],
      ['enrichFPD, before', () => enrichFPD, 'before', (hookable, fpd) => hookable(Promise.resolve(fpd))],
      ['responsesReady, before', () => getHook('responsesReady'), 'before', (hookable, fpd) => hookable(Promise.resolve(fpd))],
    ];
    PROMISED.forEach(([name, hookableOf, kind, call]) => {
      describe(`${name}, through the promise core hands it`, function () {
        route('rtd:tdlRouteProbe', async (terms) => {
          const hookable = hookableOf();
          const fpd = { user: { ext: { eids: [eidOf(terms, 'labeled.example'), { source: 'plain.example', uids: [{ id: 'p' }] }] } } };
          let read;
          let passedOn;
          const hooks = asModule([['rtd', 'tdlRouteProbe']]);
          const probe = function (next, promise) {
            const written = promise.then((value) => {
              read = JSON.stringify(value);
              value.user.written = true;
              return value;
            });
            next(written);
          };
          const observer = function (next, promise) {
            passedOn = promise;
            if (kind === 'before') {
              next.bail(promise);
            } else {
              next(promise);
            }
          };
          hooks(hookable, kind, probe, 1000);
          hookable[kind](observer, 999);
          try {
            await call(hookable, fpd);
            const value = await passedOn;
            expect(sources(value.user.ext.eids)).to.have.members(['labeled.example', 'plain.example']);
            expect(value.user.written).to.equal(true);
          } finally {
            hooks(hookable, 'getHooks', { hook: probe }).remove();
            hookable.getHooks({ hook: observer }).remove();
          }
          expect(read).to.include('plain.example');
          return read.includes('labeled.example');
        });
      });
    });
  });

  // Route 3. The bid adapter callbacks, called by core through adapterManager.
  // Each is handed data with a labeled element in it: the won bid's meta and
  // its ad unit's params, a timed out request's first party data, and the
  // bidder request of an error.
  describe('route 3, the bid adapter callbacks through adapterManager', function () {
    const RECEIVER = 'tdlRouteCallbacks';
    const adUnitsFor = (terms) => [{ code: 'slot', bids: [{ bidder: RECEIVER, params: labeled(terms, { id: 'labeled.example' }) }] }];
    const bidFor = (terms) => ({ bidder: RECEIVER, bidderCode: RECEIVER, adUnitCode: 'slot', adId: `ad${count}`, meta: labeled(terms, { advertiserDomains: ['labeled.example'] }) });
    const CALLS = {
      onBidWon: (terms) => adapterManager.callBidWonBidder(RECEIVER, bidFor(terms), adUnitsFor(terms)),
      onTimeout: (terms) => adapterManager.callTimedOutBidders(adUnitsFor(terms), [{ bidder: RECEIVER, adUnitCode: 'slot', ortb2: { user: { ext: { eids: [eidOf(terms, 'labeled.example')] } } } }], 1000),
      onSetTargeting: (terms) => adapterManager.callSetTargetingBidder(RECEIVER, bidFor(terms)),
      onBidderError: (terms) => adapterManager.callBidderError(RECEIVER, { status: 500 }, { bidderCode: RECEIVER, ortb2: { user: { ext: { eids: [eidOf(terms, 'labeled.example')] } } } }),
      onBidBillable: (terms) => adapterManager.triggerBilling(bidFor(terms)),
      onBidViewable: (terms) => adapterManager.callBidViewableBidder(RECEIVER, bidFor(terms)),
      onAdRenderSucceeded: (terms) => adapterManager.callAdRenderSucceededBidder(RECEIVER, bidFor(terms)),
      onIntervention: (terms) => adapterManager.callOnInterventionBidder(RECEIVER, bidFor(terms), { reason: 'test' }),
    };
    Object.entries(CALLS).forEach(([method, call]) => {
      describe(method, function () {
        route(RECEIVER, (terms) => {
          delete called[method];
          call(terms);
          expect(called[method]).to.be.a('string');
          return called[method].includes('labeled.example');
        });
      });
    });
  });

  // Writes a bidder callback, a renderer or an RTD event handler makes to what
  // it is handed. Upstream hands each the object core holds, so a write lands
  // where core and the creative read it, as deltaprojects and mgid fill their
  // price macro in the creative in onBidWon, and geoedge, humansecurity and
  // symitri change the creative in onBidResponseEvent. With nothing labeled,
  // each is handed the object itself, also a bid the currency module
  // converted. With labeled data, a receiver handed a copy has its writes to
  // what it can see taken back into the object, and gets nothing labeled it
  // isn't paired for.
  describe('writes to what a bidder callback, a renderer or an RTD event handler is handed', function () {
    let unit = 0;
    const plainMeta = () => ({ advertiserDomains: ['plain.example'], mediaType: 'banner' });
    const labeledMeta = (terms) => labeled(terms, { advertiserDomains: ['labeled.example'], mediaType: 'banner' });
    afterEach(function () {
      writesMeta = null;
      writesRenderer = null;
      resetCurrency();
    });
    // A whole auction with Prebid.js's own modules on, the currency module
    // among them, the bidder answering with one bid with the meta given.
    // Answers the bid core holds.
    async function auctionFor(meta, { adUnit = {} } = {}) {
      writesMeta = meta;
      server.respondWith('POST', 'https://bidder-w.example/bid', [200, { 'Content-Type': 'application/json' }, '{}']);
      config.setConfig(MODULES_ON);
      const code = `writes${++unit}`;
      const adUnits = [{ code, mediaTypes: { banner: { sizes: [[300, 250]] } }, bids: [{ bidder: WRITES, params: {} }], ...adUnit }];
      const done = new Promise((resolve) => getGlobal().requestBids({ adUnits, timeout: 1000, bidsBackHandler: resolve }));
      for (let i = 0; i < 20; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        server.respond();
      }
      await done;
      writesMeta = null;
      const bid = auctionManager.getBidsReceived().find((received) => received.adUnitCode === code);
      expect(bid, 'the bid').to.not.equal(undefined);
      expect(typeof bid.getCpmInNewCurrency).to.equal('function');
      return bid;
    }
    // Each callback, what upstream hands it (`real`) and what it was handed.
    const CALLBACKS = {
      onBidWon: (bid) => {
        adapterManager.callBidWonBidder(WRITES, bid, []);
        return { real: bid, handed: wrote.onBidWon };
      },
      onSetTargeting: (bid) => {
        adapterManager.callSetTargetingBidder(WRITES, bid);
        return { real: bid, handed: wrote.onSetTargeting };
      },
      onBidViewable: (bid) => {
        adapterManager.callBidViewableBidder(WRITES, bid);
        return { real: bid, handed: wrote.onBidViewable };
      },
      onBidBillable: (bid) => {
        adapterManager.triggerBilling(bid);
        return { real: bid, handed: wrote.onBidBillable };
      },
      onAdRenderSucceeded: (bid) => {
        adapterManager.callAdRenderSucceededBidder(WRITES, bid);
        return { real: bid, handed: wrote.onAdRenderSucceeded };
      },
      onIntervention: (bid) => {
        adapterManager.callOnInterventionBidder(WRITES, bid, { reason: 'test' });
        return { real: bid, handed: wrote.onIntervention?.bid };
      },
      onTimeout: (bid, terms) => {
        const timedOut = { bidder: WRITES, adUnitCode: bid.adUnitCode, ortb2: { user: { ext: { eids: [terms ? eidOf(terms, 'labeled.example') : { source: 'plain.example', uids: [{ id: 'p' }] }] } } } };
        adapterManager.callTimedOutBidders([], [timedOut], 1000);
        return { real: timedOut, handed: wrote.onTimeout?.[0] };
      },
      onBidderError: (bid, terms) => {
        const bidderRequest = { bidderCode: WRITES, ortb2: { user: { ext: { eids: [terms ? eidOf(terms, 'labeled.example') : { source: 'plain.example', uids: [{ id: 'p' }] }] } } } };
        adapterManager.callBidderError(WRITES, { status: 500 }, bidderRequest);
        return { real: bidderRequest, handed: wrote.onBidderError?.bidderRequest };
      },
    };
    const landed = (method, real) => {
      expect(real.written, `${method} wrote`).to.equal(method);
      if (method === 'onBidWon') {
        expect(real.ad).to.equal('<div>price=won</div>');
      }
    };
    Object.entries(CALLBACKS).forEach(([method, call]) => {
      describe(`the bidder's ${method}`, function () {
        // A label has been seen on the page by now, so the callback is handed
        // its own copy even where nothing in it is labeled.
        it('is handed its own copy where nothing is labeled, and its write lands', async function () {
          const bid = await auctionFor(plainMeta());
          Object.keys(wrote).forEach((key) => delete wrote[key]);
          const { real, handed } = call(bid);
          expect(handed === real, 'the object itself').to.equal(false);
          expect(handed, 'handed').to.be.an('object');
          landed(method, real);
        });
        route(WRITES, async (terms) => {
          const bid = await auctionFor(labeledMeta(terms));
          Object.keys(wrote).forEach((key) => delete wrote[key]);
          const { real, handed } = call(bid, terms);
          expect(handed, 'handed').to.be.an('object');
          landed(method, real);
          // The labeled element stays in the object core holds.
          expect(JSON.stringify(real)).to.include('labeled.example');
          return JSON.stringify(handed).includes('labeled.example');
        });
      });
    });

    // A renderer the bidder supplied on its bid is handed the bidder's version.
    describe('a renderer the bidder supplied', function () {
      let given;
      const renderer = () => ({
        renderNow: true,
        config: {},
        render: (bid) => {
          given = bid;
          bid.rendererWrote = true;
        },
      });
      const render = async (bid) => {
        given = null;
        doRender({ renderFn: () => {}, resizeFn: () => {}, bidResponse: bid, options: {}, doc: document });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(given, 'rendered').to.not.equal(null);
      };
      it('is handed its own copy of the bid where nothing is labeled, and its write lands', async function () {
        writesRenderer = renderer();
        const bid = await auctionFor(plainMeta());
        await render(bid);
        expect(given === bid, 'the bid itself').to.equal(false);
        expect(given.adId).to.equal(bid.adId);
        expect(bid.rendererWrote).to.equal(true);
      });
      route(WRITES, async (terms) => {
        writesRenderer = renderer();
        const bid = await auctionFor(labeledMeta(terms));
        await render(bid);
        expect(bid.rendererWrote).to.equal(true);
        expect(JSON.stringify(bid.meta)).to.include('labeled.example');
        return JSON.stringify(given).includes('labeled.example');
      });
    });

    // A renderer from the ad unit isn't one receiver's, so it is handed the bid
    // with every labeled element left out.
    describe('a renderer from the ad unit', function () {
      let given;
      const adUnit = () => ({
        renderer: {
          render: (bid) => {
            given = bid;
            bid.rendererWrote = true;
          },
        },
      });
      const render = async (bid) => {
        given = null;
        doRender({ renderFn: () => {}, resizeFn: () => {}, bidResponse: bid, options: {}, doc: document });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(given, 'rendered').to.not.equal(null);
      };
      it('is handed its own copy of the bid where nothing is labeled, and its write lands', async function () {
        const bid = await auctionFor(plainMeta(), { adUnit: adUnit() });
        await render(bid);
        expect(given === bid, 'the bid itself').to.equal(false);
        expect(given.adId).to.equal(bid.adId);
        expect(bid.rendererWrote).to.equal(true);
      });
      [...WITHHELD, BOTH].forEach((outcome) => {
        it(`is handed nothing labeled, and its write lands, where ${outcome}`, async function () {
          const terms = tdlVerify(sandbox, WRITES, outcome);
          const bid = await auctionFor(labeledMeta(terms), { adUnit: adUnit() });
          await render(bid);
          expect(bid.rendererWrote).to.equal(true);
          expect(JSON.stringify(bid.meta)).to.include('labeled.example');
          expect(JSON.stringify(given)).to.not.include('labeled.example');
        });
      });
    });

    // An RTD submodule's onBidResponseEvent that wraps the creative, as
    // geoedge, humansecurity and symitri do.
    describe('an RTD submodule\'s onBidResponseEvent', function () {
      let given;
      const probe = {
        name: 'tdlRouteWrap',
        init: () => true,
        onBidResponseEvent: (bid) => {
          if (bid?.bidderCode === WRITES) {
            given = bid;
            bid.ad = `<div class="wrapped">${bid.ad}</div>`;
          }
        },
      };
      before(function () {
        rtdModule.attachRealTimeDataProvider(probe);
      });
      after(function () {
        rtdModule.detachRealTimeDataProvider(probe);
      });
      const start = () => {
        given = null;
        config.setConfig({ realTimeData: { auctionDelay: 0, dataProviders: [{ name: 'tdlRouteWrap', waitForIt: false }] } });
        rtdModule.init(config);
      };
      it('is handed its own copy of the bid where nothing is labeled, and its write lands', async function () {
        start();
        const bid = await auctionFor(plainMeta());
        expect(given === bid, 'the bid itself').to.equal(false);
        expect(given.adId).to.equal(bid.adId);
        expect(bid.ad).to.equal('<div class="wrapped"><div>price=${AUCTION_PRICE:B64}</div></div>');
      });
      route('rtd:tdlRouteWrap', async (terms) => {
        start();
        const bid = await auctionFor(labeledMeta(terms));
        expect(given, 'handed').to.not.equal(null);
        expect(bid.ad).to.equal('<div class="wrapped"><div>price=${AUCTION_PRICE:B64}</div></div>');
        expect(JSON.stringify(bid.meta)).to.include('labeled.example');
        return JSON.stringify(given).includes('labeled.example');
      });
    });
  });

  // Route 4. The adapter manager's other members. The inventory is taken from
  // the object itself. Only callDataDeletionRequest hands a bidder request data
  // beyond makeBidRequests and the callbacks of route 3. It gives each bidder
  // the requests core made for it in past auctions.
  describe('route 4, the adapter manager\'s other members', function () {
    const INVENTORY = [
      'aliasBidAdapter',
      'aliasRegistry',
      'analyticsRegistry',
      'bidderRegistry',
      'callAdRenderSucceededBidder',
      'callBidViewableBidder',
      'callBidWonBidder',
      'callBidderError',
      'callBids',
      'callDataDeletionRequest',
      'callOnInterventionBidder',
      'callSetTargetingBidder',
      'callTimedOutBidders',
      'disableAnalytics',
      'enableAnalytics',
      'getAnalyticsAdapter',
      'getBidAdapter',
      'makeBidRequests',
      'refreshAnalytics',
      'registerAnalyticsAdapter',
      'registerBidAdapter',
      'resolveAlias',
      'triggerBilling',
      'videoAdapters',
    ];
    it('has the members the inventory lists', function () {
      expect(Object.keys(adapterManager).sort()).to.deep.equal(INVENTORY);
    });

    describe('callDataDeletionRequest, after a whole auction', function () {
      route('tdlRouteA', async (terms) => {
        // Only this test's auction, so an earlier test's auction, where the
        // bidder was paired, is not among the requests core hands over.
        auctionManager.clearAllAuctions();
        await wholeAuction(terms);
        deletion.tdlRouteA.length = 0;
        deletion.tdlRouteB.length = 0;
        adapterManager.callDataDeletionRequest();
        expect(deletion.tdlRouteB.join()).to.not.include('labeled.example');
        expect(deletion.tdlRouteA.length).to.equal(1);
        return deletion.tdlRouteA[0].includes('labeled.example');
      });
    });
  });

  // Route 5. Targeting, end to end, after a whole auction whose bid carries a
  // TDL in its meta. A targeting value core made from that meta carries its
  // terms. yieldone's analytics adapter reads the targeting at auction end and
  // sends it, gamAdServerVideo builds the ad server's address from it, and core
  // sets it on the page's ad slots for GPT. The ad server is the receiver
  // `adserver:gam`.
  describe('route 5, targeting end to end', function () {
    describe('yieldoneAnalyticsAdapter, what it sends', function () {
      afterEach(function () {
        adapterManager.getAnalyticsAdapter('yieldone')?.adapter.disableAnalytics();
      });
      route('analytics:yieldone', async (terms) => {
        const before = server.requests.length;
        adapterManager.enableAnalytics({ provider: 'yieldone', options: { pubId: '1', url: 'https://yieldone.example/stat' } });
        await wholeAuction(terms, { withBid: true });
        await new Promise((resolve) => setTimeout(resolve, 50));
        const sent = server.requests.slice(before).filter((request) => request.url.startsWith('https://yieldone.example/'))
          .map((request) => String(request.requestBody)).join();
        expect(sent).to.include('"hb_bidder":"tdlRouteA"');
        return sent.includes('labeled.example');
      }, ['tdlRouteA']);
    });

    describe('gamAdServerVideo, the address it builds', function () {
      route('adserver:gam', async (terms) => {
        await wholeAuction(terms, { withBid: true });
        const url = decodeURIComponent(decodeURIComponent(buildGamVideoUrl({ adUnit: { code: 'slot', mediaTypes: { video: { playerSize: [640, 480] } } }, params: { iu: '/1/slot' } })));
        expect(url).to.include('hb_bidder=tdlRouteA');
        return url.includes('labeled.example');
      }, ['tdlRouteA']);
    });

    describe('core\'s targeting on the page\'s GPT ad slots', function () {
      beforeEach(function () {
        enableGpt();
      });
      afterEach(function () {
        disableGpt();
      });
      route('adserver:gam', async (terms) => {
        const slot = makeSlot({ code: 'slot', divId: 'slot' });
        await wholeAuction(terms, { withBid: true });
        config.setConfig({ targetingControls: { addTargetingKeys: ['ADOMAIN'] } });
        targeting.setTargetingForGPT('slot');
        const set = JSON.stringify(slot.targeting);
        expect(set).to.include('tdlRouteA');
        return set.includes('labeled.example');
      }, ['tdlRouteA']);
    });
  });

  // Route 6. Rendering. The winning bidder's creative is handed its rendering
  // data in the reply to its frame's render request, which core finds with
  // getBidForMessage and getBidToRender. A native creative also gets the
  // native rendering data, built from the bid and the ad unit's native request.
  // These record what arrives in each case.
  describe('route 6, rendering, what the winning bidder\'s creative is handed', function () {
    const seen = {};
    [...WITHHELD, BOTH].forEach((outcome) => {
      it(`display: the reply to a render request, where ${outcome}`, async function () {
        const terms = tdlVerify(sandbox, 'tdlRouteA', outcome);
        auctionManager.clearAllAuctions();
        await wholeAuction(terms, { withBid: true });
        const bid = auctionManager.getBidsReceived().find((received) => received.bidderCode === 'tdlRouteA');
        const replies = [];
        receiveMessage({
          data: JSON.stringify({ message: 'Prebid Request', adId: bid.adId }),
          origin: 'https://creative.example',
          ports: [],
          source: { postMessage: (message) => replies.push(message) },
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
        seen[`display ${outcome}`] = replies.join();
        expect(replies.length).to.equal(1);
        // Measured: the reply carries the bidder's own ad and size and nothing
        // from the bid's labeled meta, its targeting or the request, in every
        // case, so this route has nothing labeled to hand.
        expect(replies[0]).to.not.include('labeled.example');
      });

      it(`native: the native rendering data, with a labeled element in the ad unit's native request, where ${outcome}`, function () {
        const terms = tdlVerify(sandbox, 'tdlRouteA', outcome);
        const request = { assets: [{ id: 1, required: 1, title: { len: 80 }, ext: labeled(terms, { id: 'labeled.example' }) }] };
        const data = getNativeRenderingData(
          { bidderCode: 'tdlRouteA', native: { title: 'A title' } },
          { code: 'slot', mediaTypes: { native: { ortb: request } }, nativeOrtbRequest: request },
        );
        // The creative's response is built from its bidder's version of the
        // request, so the labeled extension arrives only where it is paired.
        expect(JSON.stringify(data.ortb.assets)).to.include('"title"');
        expect(JSON.stringify(data).includes('labeled.example')).to.equal(outcome === BOTH);
      });
    });
  });

  // Route 7, the RTD module's event hooks and getTargetingData. A probe
  // submodule records what each is handed in a whole auction with a labeled
  // eid, segment, ad unit and bid. The hb_adomain value core copies into a
  // bid's targeting (see route 1) is taken out before the check and counted
  // apart.
  describe('route 7, the RTD module\'s event hooks and getTargetingData', function () {
    const HANDLERS = ['onAuctionInitEvent', 'onBidRequestEvent', 'onBidResponseEvent', 'onBidAcceptedEvent', 'onAuctionEndEvent', 'getTargetingData'];
    const received = {};
    const probe = {
      name: 'tdlRouteEvents',
      init: () => true,
      ...Object.fromEntries(HANDLERS.map((handler) => [handler, (...args) => {
        received[handler] = (received[handler] || '') + JSON.stringify(handler === 'getTargetingData' ? args[3] : args[0]);
        return handler === 'getTargetingData' ? {} : undefined;
      }])),
    };
    const withoutAdomain = (text) => text.replace(/"hb_adomain":"labeled\.example"/g, '');
    before(function () {
      rtdModule.attachRealTimeDataProvider(probe);
    });
    after(function () {
      rtdModule.detachRealTimeDataProvider(probe);
    });
    [...WITHHELD, BOTH].forEach((outcome) => {
      it(`hands each the labeled data only where both advertise, apart from the targeting copy, where ${outcome}`, async function () {
        const terms = tdlVerify(sandbox, 'rtd:tdlRouteEvents', outcome, ['tdlRouteA']);
        HANDLERS.forEach((handler) => delete received[handler]);
        config.setConfig({ realTimeData: { auctionDelay: 0, dataProviders: [{ name: 'tdlRouteEvents', waitForIt: false }] } });
        rtdModule.init(config);
        await wholeAuction(terms, { withBid: true });
        await new Promise((resolve) => setTimeout(resolve, 20));
        HANDLERS.forEach((handler) => {
          expect(received[handler], handler).to.be.a('string');
          expect(withoutAdomain(received[handler]).includes('labeled.example'), handler).to.equal(outcome === BOTH);
        });
      });
    });
  });

  // Route 7, the video module and the user ID module. The video module hands
  // the player its own version of a video bid when core renders it. The user ID
  // module reads the IDs it takes the PPID from in its own version, and the
  // PPID goes to the ad server. User ID submodules are handed their settings,
  // consent and stored ID only, so no request data reaches them through it.
  describe('route 7, the video module and the user ID module', function () {
    describe('the video module, the bid it hands the player', function () {
      route('prebid:videoModule', (terms) => {
        const renderBid = sandbox.spy();
        sandbox.stub(getGlobal(), 'videoModule').value({ renderBid });
        sandbox.stub(auctionManager.index, 'getAdUnit').returns({ video: { divId: 'div1' } });
        doRender({
          bidResponse: { mediaType: 'video', adUnitId: 'unit', vastXml: '<VAST/>', meta: labeled(terms, { advertiserDomains: ['labeled.example'] }) },
          renderFn: () => {},
          resizeFn: () => {},
          doc: document,
        });
        expect(renderBid.calledOnce).to.equal(true);
        return JSON.stringify(renderBid.args[0][1]).includes('labeled.example');
      });
    });

    describe('the user ID module, the PPID it hands the ad server', function () {
      const PPID = 'labeledexample0123456789abcdef';
      let idTerms;
      const submodule = {
        name: 'tdlRouteIds',
        getId: () => ({ id: PPID }),
        decode: (value) => ({ tdlRouteIds: value }),
        eids: { tdlRouteIds: { source: 'labeled.example', atype: 1, getValue: (value) => value, getEidExt: () => ({ tdl: [idTerms] }) } },
      };
      route('prebid:userId', async (terms) => {
        idTerms = terms;
        initUserIds(config);
        setSubmoduleRegistry([submodule]);
        config.setConfig({ userSync: { ppid: 'labeled.example', userIds: [{ name: 'tdlRouteIds', value: { tdlRouteIds: PPID } }] } });
        await getGlobal().getUserIdsAsync();
        const eids = getGlobal().getUserIdsAsEids();
        expect(JSON.stringify(eids)).to.include('labeled.example');
        return getPPID() === PPID;
      });
    });
  });

  // Route 8. Prebid Server hosts, through the hooks core installs. Bidder
  // tdlRouteA is moved to a Prebid Server host, and the request the Prebid
  // Server adapter sends there is checked. The bidder is paired wherever the
  // check can decide, so what decides each case is the host.
  describe('route 8, a Prebid Server host, in a whole auction', function () {
    afterEach(function () {
      config.setConfig({ s2sConfig: [] });
    });
    route('s2s:pbs.example', async (terms) => {
      const before = server.requests.length;
      server.respondWith('POST', /^https:\/\/pbs\.example\//, [200, { 'Content-Type': 'application/json' }, '{}']);
      config.setConfig({
        s2sConfig: {
          accountId: '1',
          enabled: true,
          adapter: 'prebidServer',
          bidders: ['tdlRouteA'],
          timeout: 500,
          endpoint: { p1Consent: 'https://pbs.example/openrtb2/auction', noP1Consent: 'https://pbs.example/openrtb2/auction' },
        },
      });
      const auction = wholeAuction(terms);
      for (let i = 0; i < 20; i++) {
        await freshWait5();
        server.respond();
      }
      await auction;
      const sent = server.requests.slice(before).filter((request) => request.url.startsWith('https://pbs.example/'));
      expect(sent.length).to.equal(1);
      expect(handed.tdlRouteB[0]).to.not.include('labeled.example');
      return String(sent[0].requestBody).includes('labeled.example');
    }, ['tdlRouteA']);
  });

  // Route 8 with two Prebid Server hosts, each carrying one of the bidders, and
  // a tid taken from a labeled ortb2Imp. pbs-a.example is paired wherever the
  // check can decide, and pbs-b.example is the receiver. Core copies the ad
  // units for each host, and each copy carries the tid as its transactionId,
  // so both the request sent to the host and the ad units the Prebid Server
  // adapter is handed for it are checked.
  describe('route 8, a tid from a labeled ortb2Imp, with one Prebid Server host paired and one not', function () {
    const HOSTS = { 'pbs-a.example': 'tdlRouteA', 'pbs-b.example': 'tdlRouteB' };
    afterEach(function () {
      config.setConfig({ s2sConfig: [] });
    });
    route('s2s:pbs-b.example', async (terms) => {
      const tid = `labeled-tid-${count}`;
      const before = server.requests.length;
      Object.keys(HOSTS).forEach((host) => server.respondWith('POST', new RegExp(`^https://${host.replace('.', '\\.')}/`), [200, { 'Content-Type': 'application/json' }, '{}']));
      const s2sAdapter = adapterManager.bidderRegistry.prebidServer;
      const callBids = sandbox.spy(s2sAdapter, 'callBids');
      config.setConfig({
        enableTIDs: true,
        s2sConfig: Object.entries(HOSTS).map(([host, bidder]) => ({
          accountId: '1',
          enabled: true,
          adapter: 'prebidServer',
          bidders: [bidder],
          timeout: 500,
          endpoint: { p1Consent: `https://${host}/openrtb2/auction`, noP1Consent: `https://${host}/openrtb2/auction` },
        })),
      });
      const { adUnits, ortb2 } = labeledRequest(terms);
      adUnits[0].ortb2Imp = { ext: { tid, tdl: [terms] } };
      config.setConfig(MODULES_ON);
      const auction = new Promise((resolve) => getGlobal().requestBids({ adUnits, ortb2, timeout: 1000, bidsBackHandler: resolve }));
      for (let i = 0; i < 20; i++) {
        await freshWait5();
        server.respond();
      }
      await auction;
      const sentTo = (host) => server.requests.slice(before).filter((request) => request.url.startsWith(`https://${host}/`));
      const handedFor = (host) => callBids.args
        .filter(([s2sBidRequest]) => String(s2sBidRequest.s2sConfig.endpoint.p1Consent).startsWith(`https://${host}/`))
        .map(([s2sBidRequest]) => s2sBidRequest.ad_units);
      const seen = Object.fromEntries(Object.keys(HOSTS).map((host) => [host, {
        requests: sentTo(host).length,
        requestCarriesTid: sentTo(host).some((request) => String(request.requestBody).includes(tid)),
        adUnitsHanded: handedFor(host).length,
        adUnitsCarryTransactionId: handedFor(host).some((adUnits) => adUnits.some((adUnit) => adUnit.transactionId === tid)),
      }]));
      // eslint-disable-next-line no-console
      console.log(`TDL-S2S-TID terms=${terms} ${JSON.stringify(seen)}`);
      expect(seen['pbs-a.example'].requests).to.equal(1);
      expect(seen['pbs-b.example'].requests).to.equal(1);
      // What the adapter is handed for a host carries the tid only where the
      // request it sends there may.
      expect(seen['pbs-b.example'].adUnitsCarryTransactionId).to.equal(seen['pbs-b.example'].requestCarriesTid);
      return seen['pbs-b.example'].requestCarriesTid;
    }, ['tdlRouteA', 'tdlRouteB', 's2s:pbs-a.example']);
  });

  // The values a version passes through as they are, by kind and last name,
  // as a whole auction hands them on. The metrics methods time the auction and
  // hold no request data. getSize reads the bid's own size, and bidsBackHandler
  // is the publisher's own callback. getFloor and getCpmInNewCurrency compute
  // from module state, the floors and the currency rates. userIdAsEids reads the
  // bidder request's own eids.
  const CENSUS_FUNCTIONS = ['checkpoint', 'fork', 'getMetrics', 'join', 'measureHookTime', 'measureTime', 'newMetrics',
    'renameWith', 'setMetric', 'startTiming', 'timeBetween', 'timeSince', 'toJSON', 'getFloor', 'getCpmInNewCurrency',
    'getSize', 'bidsBackHandler'];
  const CENSUS_GETTERS = ['userIdAsEids'];

  // What a version passes through as it is: everything that is not a plain
  // object or a list. This walks what core handed the bidders and the events
  // of a whole auction and records the path and kind of each such value.
  describe('the kinds of value a version passes through', function () {
    it('finds, in what a whole auction hands on, only these', async function () {
      const terms = tdlVerify(sandbox, 'tdlRouteA', BOTH);
      handedRaw.tdlRouteA.length = 0;
      auctionManager.clearAllAuctions();
      await wholeAuction(terms, { withBid: true });
      const found = new Map();
      const walk = (value, path, seen) => {
        if (value == null || (typeof value !== 'object' && typeof value !== 'function')) return;
        if (seen.has(value)) return;
        seen.add(value);
        const tag = Object.prototype.toString.call(value).slice(8, -1);
        if (typeof value === 'function') {
          found.set(`function ${path.replace(/\.\d+/g, '.*')}`, true);
          return;
        }
        if (tag !== 'Object' && tag !== 'Array') {
          found.set(`${tag} ${path.replace(/\.\d+/g, '.*')}`, true);
          return;
        }
        Object.getOwnPropertyNames(value).forEach((key) => {
          const descriptor = Object.getOwnPropertyDescriptor(value, key);
          if (descriptor.get) {
            found.set(`getter ${path.replace(/\.\d+/g, '.*')}.${key}`, true);
            return;
          }
          walk(descriptor.value, `${path}.${key}`, seen);
        });
      };
      walk(handedRaw.tdlRouteA[0], 'bidder', new Set());
      events.getEvents().forEach((event) => walk(event.args, `event:${event.eventType}`, new Set()));
      const kinds = Array.from(found.keys()).sort();
      // A new kind, or a function or getter not yet listed, fails this test.
      expect(kinds.length).to.be.greaterThan(0);
      kinds.forEach((kind) => {
        const [what, path] = kind.split(' ');
        const name = path.split('.').pop();
        if (what === 'function') {
          expect(CENSUS_FUNCTIONS, kind).to.include(name);
        } else {
          expect(what, kind).to.equal('getter');
          expect(CENSUS_GETTERS, kind).to.include(name);
        }
      });
    });
  });

  // The userIdAsEids getter userId puts on each bid reads the bidder request's
  // own eids. Once userId is on, the bids every event carries hold it, so this
  // runs the generic analytics adapter through a whole auction again with it.
  describe('the userIdAsEids getter on the bids events carry, with userId on', function () {
    afterEach(function () {
      adapterManager.getAnalyticsAdapter('generic')?.adapter.disableAnalytics();
    });
    route('analytics:generic', async (terms) => {
      const batches = [];
      adapterManager.enableAnalytics({ provider: 'generic', options: { handler: (batch) => batches.push(...batch), batchSize: 1, batchDelay: 1 } });
      await wholeAuction(terms);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const requested = batches.filter((event) => event.eventType === EVENTS.BID_REQUESTED);
      expect(requested.length).to.be.greaterThan(0);
      return JSON.stringify(requested).includes('labeled.example');
    }, ['tdlRouteA']);
  });

  // Fix 5. schain, priceFloors and rules are Prebid.js's own, so they read the
  // publisher's settings in full, as core does. What they hand a bidder after
  // core's filtering point is that bidder's version: the schain node in its
  // request, and the floor its bids give. The publisher's settings carry the
  // TDL here.
  describe('Prebid.js\'s own modules, from the publisher\'s labeled settings', function () {
    const floorOf = (code) => {
      const bids = handedRaw[code][0]?.bids || [];
      return bids.map((bid) => (typeof bid.getFloor === 'function' ? bid.getFloor({ currency: 'USD', mediaType: 'banner', size: '*' }) : null));
    };
    async function labeledSettingsAuction(terms) {
      handedRaw.tdlRouteA.length = 0;
      handedRaw.tdlRouteB.length = 0;
      await wholeAuction(terms, {
        settings: {
          schain: { validation: 'off', config: { ver: '1.0', complete: 1, nodes: [{ asi: 'labeled.example', sid: '1', hp: 1, ext: { tdl: [terms] } }] } },
          floors: { enforcement: { enforceJS: false }, data: { currency: 'USD', schema: { fields: ['mediaType'] }, values: { banner: 1.5 }, ext: { tdl: [terms] } } },
        },
      });
    }

    describe('the schain node in a bidder\'s request', function () {
      route('tdlRouteA', async (terms) => {
        await labeledSettingsAuction(terms);
        expect(handed.tdlRouteB[0]).to.not.include('labeled.example');
        return handed.tdlRouteA[0].includes('labeled.example');
      });
    });

    describe('the floor a bidder\'s bid gives', function () {
      route('tdlRouteA', async (terms) => {
        await labeledSettingsAuction(terms);
        expect(floorOf('tdlRouteB').every((floor) => floor == null || floor.floor == null)).to.equal(true);
        return floorOf('tdlRouteA').some((floor) => floor?.floor === 1.5);
      });
    });

    describe('a rule from the publisher\'s labeled settings', function () {
      [...WITHHELD, BOTH].forEach((outcome) => {
        it(`applies where ${outcome}`, async function () {
          const terms = tdlVerify(sandbox, 'tdlRouteA', outcome);
          handed.tdlRouteB.length = 0;
          await wholeAuction(terms, {
            settings: {
              shapingRules: {
                rules: {
                  enabled: true,
                  timestamp: '1',
                  ext: { tdl: [terms] },
                  ruleSets: [{ name: 'labeled', stage: 'processed-auction-request', version: '1', modelGroups: [{ weight: 100, selected: true, analyticsKey: 'k', version: '1', schema: [{ function: 'adUnitCode', args: [] }], rules: [{ conditions: ['slot'], results: [{ function: 'excludeBidders', args: [{ bidders: ['tdlRouteB'], analyticsValue: 'excluded' }] }] }] }] }],
                },
              },
            },
          });
          expect(handed.tdlRouteB.length).to.equal(0);
          config.setConfig({ shapingRules: { rules: { enabled: false, timestamp: '2', ruleSets: [] } } });
        });
      });
    });
  });

  // Fields core copies from an ad unit's ortb2Imp into its mediaTypes, and the
  // targeting core sets for GPT as the SET_TARGETING event hands it on.
  describe('values core copies from labeled data into what it hands on', function () {
    describe('a field copied from a labeled ortb2Imp.banner into mediaTypes', function () {
      route('tdlRouteA', async (terms) => {
        handedRaw.tdlRouteA.length = 0;
        handedRaw.tdlRouteB.length = 0;
        const { adUnits, ortb2 } = labeledRequest(terms);
        adUnits[0].mediaTypes = { banner: { sizes: [[300, 250]] } };
        adUnits[0].ortb2Imp = { banner: { pos: 7, ext: { tdl: [terms] } } };
        config.setConfig(MODULES_ON);
        await new Promise((resolve) => getGlobal().requestBids({ adUnits, ortb2, timeout: 1000, bidsBackHandler: resolve }));
        const posOf = (code) => handedRaw[code][0].bids[0].mediaTypes?.banner?.pos;
        expect(handedRaw.tdlRouteB[0].bids[0].mediaTypes.banner.sizes).to.deep.equal([[300, 250]]);
        expect(posOf('tdlRouteB')).to.equal(undefined);
        return posOf('tdlRouteA') === 7;
      });
    });

    describe('the targeting set for GPT, as the SET_TARGETING event hands it to analytics', function () {
      let tracked;
      beforeEach(function () {
        enableGpt();
        tracked = [];
        const adapter = new AnalyticsAdapter({ url: 'https://analytics.example/endpoint', analyticsType: 'endpoint' });
        adapter.track = (event) => tracked.push(JSON.stringify(event));
        adapterManager.registerAnalyticsAdapter({ adapter, code: 'tdlRouteAnalytics' });
        adapterManager.enableAnalytics({ provider: 'tdlRouteAnalytics' });
      });
      afterEach(function () {
        adapterManager.getAnalyticsAdapter('tdlRouteAnalytics')?.adapter.disableAnalytics();
        delete adapterManager.analyticsRegistry.tdlRouteAnalytics;
        disableGpt();
      });
      route('analytics:tdlRouteAnalytics', async (terms) => {
        makeSlot({ code: 'slot', divId: 'slot' });
        await wholeAuction(terms, { withBid: true });
        config.setConfig({ targetingControls: { addTargetingKeys: ['ADOMAIN'] } });
        tracked.length = 0;
        targeting.setTargetingForGPT('slot');
        const set = tracked.find((event) => event.includes(`"eventType":"${EVENTS.SET_TARGETING}"`));
        expect(set).to.include('"hb_bidder":"tdlRouteA"');
        return set.includes('labeled.example');
      }, ['tdlRouteA', 'adserver:gam']);
    });
  });

  // The second round of leaks. Files a Prebid.js module fetches, and the rest
  // of the values core copies or computes from labeled data.
  describe('files Prebid.js\'s own modules fetch, and the other values core derives', function () {
    let tracked;
    // The adapter is handed the events of earlier auctions too, as it is
    // enabled, so a test reads those of its own auction.
    const ownEvents = () => tracked.filter((event) => event.includes(auctionManager.getLastAuctionId()));
    const trackedWith = (text) => ownEvents().filter((event) => event.includes(text));
    beforeEach(function () {
      const own = [];
      tracked = own;
      const adapter = new AnalyticsAdapter({ url: 'https://analytics.example/endpoint', analyticsType: 'endpoint' });
      adapter.track = (event) => own.push(JSON.stringify(event));
      adapterManager.registerAnalyticsAdapter({ adapter, code: 'tdlRouteAnalytics' });
      adapterManager.enableAnalytics({ provider: 'tdlRouteAnalytics' });
    });
    afterEach(function () {
      adapterManager.getAnalyticsAdapter('tdlRouteAnalytics')?.adapter.disableAnalytics();
      delete adapterManager.analyticsRegistry.tdlRouteAnalytics;
      config.setConfig({ shapingRules: { rules: { enabled: false, timestamp: '2', ruleSets: [] } } });
    });
    const flush = () => new Promise((resolve) => setTimeout(resolve, 150));
    const answer = (url, body) => server.respondWith('GET', url, [200, { 'Content-Type': 'application/json' }, JSON.stringify(body)]);

    describe('the floor from a fetched floors file', function () {
      route('tdlRouteA', async (terms) => {
        handedRaw.tdlRouteA.length = 0;
        handedRaw.tdlRouteB.length = 0;
        const url = `https://floors.example/${count}.json`;
        answer(url, { currency: 'USD', schema: { fields: ['mediaType'] }, values: { banner: 2.5 }, ext: { tdl: [terms] } });
        await wholeAuction(terms, {
          withBid: true,
          settings: { floors: { auctionDelay: 500, enforcement: { enforceJS: false }, endpoint: { url } } },
        });
        const floorOf = (code) => (handedRaw[code][0]?.bids || []).map((bid) => (typeof bid.getFloor === 'function' ? bid.getFloor({ currency: 'USD', mediaType: 'banner', size: '*' })?.floor : null));
        expect(floorOf('tdlRouteB').every((floor) => floor == null)).to.equal(true);
        return floorOf('tdlRouteA').includes(2.5);
      });
    });

    describe('a cpm converted with a fetched rates file, and its price buckets', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        const url = `https://rates.example/${count}.json`;
        answer(url, { conversions: { USD: { EUR: 0.5 } }, ext: { tdl: [terms] } });
        bidCurrency = 'EUR';
        resetCurrency();
        const { currency, ...others } = MODULES_ON;
        await wholeAuction(terms, {
          withBid: true,
          base: others,
          settings: { currency: { adServerCurrency: 'USD', conversionRateFile: url } },
        });
        await flush();
        const response = trackedWith(`"eventType":"${EVENTS.BID_RESPONSE}"`)[0];
        expect(response).to.include('"originalCpm":1');
        return response.includes('"cpm":2') && response.includes('"pbMg":"2.00"');
      }, ['tdlRouteA']);
    });

    describe('an analytics label from a fetched rules file', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        const url = `https://rules.example/${count}.json`;
        answer(url, {
          enabled: true,
          timestamp: String(count),
          ext: { tdl: [terms] },
          ruleSets: [{ name: 'labeled', stage: 'processed-auction-request', version: '1', modelGroups: [{ weight: 100, selected: true, analyticsKey: 'k', version: '1', schema: [{ function: 'adUnitCode', args: [] }], rules: [{ conditions: ['slot'], results: [{ function: 'logAtag', analyticsKey: 'k', args: { analyticsValue: 'labeled-value' } }] }] }] }],
        });
        // The rules are fetched before the auction, as the module waits for a
        // fetch only before its first.
        config.setConfig({ shapingRules: { endpoint: { url, method: 'GET' } } });
        server.respond();
        await wholeAuction(terms, { withBid: true });
        await flush();
        expect(ownEvents().length).to.be.greaterThan(0);
        return ownEvents().some((event) => event.includes('labeled-value'));
      });
    });

    describe('a tid taken from a labeled ortb2Imp', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        const { adUnits, ortb2 } = labeledRequest(terms);
        adUnits[0].ortb2Imp = { ext: { tid: `labeled-tid-${count}`, tdl: [terms] } };
        config.setConfig(MODULES_ON);
        await new Promise((resolve) => getGlobal().requestBids({ adUnits, ortb2, timeout: 1000, bidsBackHandler: resolve }));
        await flush();
        expect(trackedWith(`"eventType":"${EVENTS.BID_REQUESTED}"`).length).to.be.greaterThan(0);
        return ownEvents().some((event) => event.includes(`labeled-tid-${count}`));
      }, ['tdlRouteA', 'tdlRouteB']);
    });

    // The analytics library hands an adapter the first argument of an event,
    // so the request reaches a module that listens to the event itself, which
    // core hands its version of every argument.
    describe('the text body a bidder built from its version, at BEFORE_BIDDER_HTTP', function () {
      route('analytics:tdlRouteListener', async (terms) => {
        const sent = [];
        const scope = tdlScope(MODULE_TYPE_ANALYTICS, () => 'tdlRouteListener');
        const listener = (bidderRequest, request) => sent.push(JSON.stringify(request));
        scope.events.on(EVENTS.BEFORE_BIDDER_HTTP, listener);
        bodyFromUser = true;
        try {
          await wholeAuction(terms, { withBid: true });
        } finally {
          scope.events.off(EVENTS.BEFORE_BIDDER_HTTP, listener);
        }
        expect(sent.length).to.equal(1);
        expect(sent[0]).to.include('bidder-a.example');
        return sent[0].includes('labeled.example');
      }, ['tdlRouteA']);
    });

    if (FEATURES.NATIVE) {
      describe('the native request core made from labeled native params', function () {
        route('tdlRouteA', async (terms) => {
          handedRaw.tdlRouteA.length = 0;
          const { adUnits, ortb2 } = labeledRequest(terms);
          adUnits[0].mediaTypes = { banner: { sizes: [[300, 250]] }, native: { title: { required: true, len: 80 }, ext: { tdl: [terms] } } };
          config.setConfig(MODULES_ON);
          await new Promise((resolve) => getGlobal().requestBids({ adUnits, ortb2, timeout: 1000, bidsBackHandler: resolve }));
          return handedRaw.tdlRouteA[0].bids[0].nativeOrtbRequest != null;
        });
      });
    }
  });

  describe('values core computes for a creative', function () {
    describe('the price macro, from a cpm converted under labeled rates', function () {
      route('tdlRouteA', async (terms) => {
        const bid = { bidder: 'tdlRouteA', bidderCode: 'tdlRouteA', cpm: 2, ad: '<p>${AUCTION_PRICE}</p>' };
        labelDerived(bid, 'cpm', [terms]);
        return getRenderingData(bid).ad === '<p>2</p>';
      });
    });

    describe('instl, from a labeled ortb2Imp', function () {
      route('tdlRouteA', async (terms) => {
        const bid = { bidder: 'tdlRouteA', bidderCode: 'tdlRouteA', cpm: 2, ad: '<p></p>', instl: true };
        labelDerived(bid, 'instl', [terms]);
        return getRenderingData(bid).instl === true;
      });
    });
  });

  describe('Prebid Cache, as the receiver cache:<host>', function () {
    afterEach(function () {
      config.resetConfig();
    });
    route('cache:cache.example', async (terms) => {
      config.setConfig({ cache: { url: 'https://cache.example/cache' } });
      let sent = null;
      const getAjax = () => (url, callbacks, body) => {
        sent = body;
        callbacks.success(JSON.stringify({ responses: [{ uuid: 'stored' }] }));
      };
      const ids = await new Promise((resolve) => store([{ bidder: 'tdlRouteA', vastXml: '<VAST labeled="labeled.example"/>', ttl: 60, ext: { tdl: [terms] } }], (error, uuids) => resolve(error ? [] : uuids), getAjax));
      if (sent == null) {
        expect(ids).to.deep.equal([null]);
        return false;
      }
      expect(ids).to.deep.equal([{ uuid: 'stored' }]);
      return sent.includes('labeled.example');
    });
  });

  describe('AST, as the receiver adserver:ast', function () {
    let keywords;
    beforeEach(function () {
      keywords = [];
      window.apntag = {
        getTag: () => ({ keywords: {} }),
        modifyTag: () => {},
        setKeywords: (id, words) => keywords.push(JSON.stringify(words)),
      };
    });
    afterEach(function () {
      delete window.apntag;
    });
    route('adserver:ast', async (terms) => {
      await wholeAuction(terms, { withBid: true });
      config.setConfig({ targetingControls: { addTargetingKeys: ['ADOMAIN'] } });
      targeting.setTargetingForAst('slot');
      expect(keywords.some((words) => words.includes('HB_BIDDER'))).to.equal(true);
      return keywords.some((words) => words.includes('labeled.example'));
    }, ['tdlRouteA']);
  });
  // The review of 11 December and the census after it. A value core or one of
  // Prebid.js's own modules copies from labeled data, by any kind of copy,
  // carries the terms, so the filter at the next hand-off finds them.
  describe('values copied from labeled data, by any kind of copy', function () {
    let tracked;
    const ownEvents = () => tracked.filter((event) => event.includes(auctionManager.getLastAuctionId()));
    const trackedWith = (text) => ownEvents().filter((event) => event.includes(text));
    const flush = () => new Promise((resolve) => setTimeout(resolve, 150));
    const rates = (terms) => {
      const url = `https://rates.example/copy-${count}.json`;
      server.respondWith('GET', url, [200, { 'Content-Type': 'application/json' }, JSON.stringify({ conversions: { USD: { EUR: 0.5 } }, ext: { tdl: [terms] } })]);
      bidCurrency = 'EUR';
      resetCurrency();
      return { adServerCurrency: 'USD', conversionRateFile: url };
    };
    const { currency: unusedCurrency, previousAuctionInfo: unusedPrevious, ...BASE } = MODULES_ON;
    beforeEach(function () {
      const own = [];
      tracked = own;
      const adapter = new AnalyticsAdapter({ url: 'https://analytics.example/endpoint', analyticsType: 'endpoint' });
      adapter.track = (event) => own.push(JSON.stringify(event));
      adapterManager.registerAnalyticsAdapter({ adapter, code: 'tdlRouteAnalytics' });
      adapterManager.enableAnalytics({ provider: 'tdlRouteAnalytics' });
    });
    afterEach(function () {
      adapterManager.getAnalyticsAdapter('tdlRouteAnalytics')?.adapter.disableAnalytics();
      delete adapterManager.analyticsRegistry.tdlRouteAnalytics;
      resetPreviousAuctionInfo();
      bidRenderer = null;
      bidCurrency = 'USD';
    });

    describe('previousAuctionInfo, a cpm converted under labeled rates, handed to another bidder in the next auction', function () {
      route('tdlRouteB', async (terms) => {
        resetPreviousAuctionInfo();
        const settings = { currency: rates(terms), previousAuctionInfo: { enabled: true, bidders: ['tdlRouteB'] } };
        await wholeAuction(terms, { withBid: true, base: BASE, settings });
        const first = auctionManager.getBidsReceived().find((bid) => bid.auctionId === auctionManager.getLastAuctionId());
        expect(first?.cpm).to.equal(2);
        handedRaw.tdlRouteB.length = 0;
        await wholeAuction(terms, { base: BASE, settings });
        const info = handedRaw.tdlRouteB[0].bidderRequest.ortb2?.ext?.prebid?.previousauctioninfo || [];
        expect(info.length).to.be.greaterThan(0);
        return info.some((entry) => entry.highestBidCpm === 2);
      });
    });

    describe('priceFloors, the floor from a labeled floors setting on the bid response', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        await wholeAuction(terms, {
          withBid: true,
          settings: { floors: { enforcement: { enforceJS: false }, data: { currency: 'USD', schema: { fields: ['mediaType'] }, values: { banner: 1.5 }, ext: { tdl: [terms] } } } },
        });
        await flush();
        const response = trackedWith(`"eventType":"${EVENTS.BID_RESPONSE}"`).pop();
        expect(response).to.include('"bidderCode":"tdlRouteA"');
        expect(response).to.include('"floorData"');
        return response.includes('"floorValue":1.5');
      }, ['tdlRouteA']);
    });

    describe('priceFloors, the floor data from floors labeled at the top of the setting', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        await wholeAuction(terms, {
          settings: { floors: { enforcement: { enforceJS: false }, ext: { tdl: [terms] }, data: { currency: 'USD', modelVersion: 'labeled-model', schema: { fields: ['mediaType'] }, values: { banner: 1.5 } } } },
        });
        await flush();
        const requested = trackedWith(`"eventType":"${EVENTS.BID_REQUESTED}"`);
        expect(requested.length).to.be.greaterThan(0);
        return requested.some((event) => event.includes('labeled-model'));
      }, ['tdlRouteA', 'tdlRouteB']);
    });

    describe('priceFloors, the floor data from an ad unit\'s labeled floors, in the bidder\'s request', function () {
      route('tdlRouteA', async (terms) => {
        handedRaw.tdlRouteA.length = 0;
        const { adUnits, ortb2 } = labeledRequest(terms);
        adUnits[0].mediaTypes = { banner: { sizes: [[300, 250]] } };
        adUnits[0].floors = { currency: 'USD', modelVersion: 'unit-model', schema: { fields: ['mediaType'] }, values: { banner: 1.5 }, ext: { tdl: [terms] } };
        config.setConfig({ ...BASE, floors: { enforcement: { enforceJS: false } } });
        await new Promise((resolve) => getGlobal().requestBids({ adUnits, ortb2, timeout: 1000, bidsBackHandler: resolve }));
        const bid = handedRaw.tdlRouteA[0].bids[0];
        expect(bid.floorData).to.not.equal(undefined);
        return bid.floorData.modelVersion === 'unit-model';
      });
    });

    describe('banner sizes core takes from a labeled ortb2Imp.banner.format item', function () {
      route('tdlRouteA', async (terms) => {
        handedRaw.tdlRouteA.length = 0;
        config.setConfig(BASE);
        await new Promise((resolve) => getGlobal().requestBids({
          adUnits: [{
            code: 'slot',
            mediaTypes: { banner: {} },
            ortb2Imp: { banner: { format: [{ w: 300, h: 250 }, { w: 728, h: 90, ext: { tdl: [terms] } }] } },
            bids: [{ bidder: 'tdlRouteA', params: {} }],
          }],
          timeout: 1000,
          bidsBackHandler: resolve,
        }));
        const bid = handedRaw.tdlRouteA[0].bids[0];
        // The sizes of the items the bidder may have are kept.
        expect(bid.mediaTypes.banner.sizes).to.deep.include([300, 250]);
        expect(bid.sizes).to.deep.include([300, 250]);
        return JSON.stringify([bid.mediaTypes.banner.sizes, bid.sizes]).includes('728,90');
      });
    });

    describe('a renderer the bidder supplied, the price converted under labeled rates', function () {
      route('tdlRouteA', async (terms) => {
        let rendered = null;
        bidRenderer = { renderNow: true, config: {}, render: (given) => { rendered = given; } };
        await wholeAuction(terms, { withBid: true, base: BASE, settings: { currency: rates(terms) } });
        const bid = auctionManager.getBidsReceived().find((received) => received.auctionId === auctionManager.getLastAuctionId());
        expect(bid?.cpm).to.equal(2);
        doRender({ renderFn: () => {}, resizeFn: () => {}, bidResponse: bid, options: {}, doc: document });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(rendered).to.not.equal(null);
        expect(rendered.adId).to.equal(bid.adId);
        return rendered.cpm === 2;
      });
    });

    // A renderer from the ad unit isn't one receiver's, so it never gets a
    // value labeled or derived from labeled data, whatever is paired.
    describe('a renderer from the ad unit, the price converted under labeled rates', function () {
      [...WITHHELD, BOTH].forEach((outcome) => {
        it(`is handed the bid without the converted price where ${outcome}`, async function () {
          const terms = tdlVerify(sandbox, 'tdlRouteA', outcome);
          let rendered = null;
          const { adUnits, ortb2 } = labeledRequest(terms);
          adUnits[0].mediaTypes = { banner: { sizes: [[300, 250]] } };
          adUnits[0].renderer = { render: (given) => { rendered = given; } };
          bidMeta = { advertiserDomains: ['plain.example'], mediaType: 'banner' };
          server.respondWith('POST', 'https://bidder-a.example/bid', [200, { 'Content-Type': 'application/json' }, '{}']);
          config.setConfig({ ...BASE, currency: rates(terms) });
          const done = new Promise((resolve) => getGlobal().requestBids({ adUnits, ortb2, timeout: 1000, bidsBackHandler: resolve }));
          for (let i = 0; i < 20; i++) {
            await freshWait5();
            server.respond();
          }
          await done;
          bidMeta = null;
          const bid = auctionManager.getBidsReceived().find((received) => received.auctionId === auctionManager.getLastAuctionId());
          expect(bid?.cpm).to.equal(2);
          doRender({ renderFn: () => {}, resizeFn: () => {}, bidResponse: bid, options: {}, doc: document });
          await new Promise((resolve) => setTimeout(resolve, 10));
          expect(rendered).to.not.equal(null);
          expect(rendered.adId).to.equal(bid.adId);
          expect(rendered.cpm).to.equal(undefined);
        });
      });
    });

    describe('Prebid Server, a field copied from a labeled ortb2Imp.banner into the mediaTypes of the ad units copied for it', function () {
      afterEach(function () {
        config.setConfig({ s2sConfig: [] });
      });
      route('s2s:pbs.example', async (terms) => {
        const before = server.requests.length;
        server.respondWith('POST', /^https:\/\/pbs\.example\//, [200, { 'Content-Type': 'application/json' }, '{}']);
        config.setConfig({
          ...BASE,
          s2sConfig: {
            accountId: '1',
            enabled: true,
            adapter: 'prebidServer',
            bidders: ['tdlRouteA'],
            timeout: 500,
            endpoint: { p1Consent: 'https://pbs.example/openrtb2/auction', noP1Consent: 'https://pbs.example/openrtb2/auction' },
          },
        });
        const done = new Promise((resolve) => getGlobal().requestBids({
          adUnits: [{
            code: 'slot',
            mediaTypes: { banner: { sizes: [[300, 250]] } },
            ortb2Imp: { banner: { pos: 7, ext: { tdl: [terms] } } },
            bids: [{ bidder: 'tdlRouteA', params: {} }],
          }],
          timeout: 1000,
          bidsBackHandler: resolve,
        }));
        for (let i = 0; i < 20; i++) {
          await freshWait5();
          server.respond();
        }
        await done;
        const sent = server.requests.slice(before).filter((request) => request.url.startsWith('https://pbs.example/'));
        expect(sent.length).to.equal(1);
        const body = JSON.parse(sent[0].requestBody);
        expect(body.imp[0].banner.format).to.deep.equal([{ w: 300, h: 250 }]);
        return body.imp[0].banner?.pos === 7;
      }, ['tdlRouteA']);
    });

    // The write rule of 17:10, rule 3: the left out elements inside a replaced
    // value are never put into a container that was already in the data, here
    // a real container the module was handed unchanged.
    describe('the write rule, a real container moved into the place of a copied one', function () {
      route('rtd:tdlRouteProbe', async (terms) => {
        const site = { page: 'https://publisher.example/' };
        const data = { user: { secret: { id: 'labeled.example', ext: { tdl: [terms] } }, a: 1 }, site };
        const scope = tdlControl.writeScopeFor('rtd', 'tdlRouteProbe', data);
        const saw = scope.version.user.secret != null;
        expect(scope.version.site).to.equal(site);
        scope.version.user = scope.version.site;
        scope.mergeBack();
        expect(data.site).to.equal(site);
        expect(Object.keys(site)).to.deep.equal(['page']);
        return saw;
      });
    });
  });
  // The census of every copy core and Prebid.js's own modules make from data
  // that can be labeled. Each test is one kind of copy the census found losing
  // the terms, in a whole auction where the route can be reached that way.
  describe('the census of copies from labeled data', function () {
    let tracked;
    const ownEvents = () => tracked.filter((event) => event.includes(auctionManager.getLastAuctionId()));
    const eventsOf = (type) => ownEvents().filter((event) => event.includes(`"eventType":"${type}"`));
    const flush = () => new Promise((resolve) => setTimeout(resolve, 150));
    const { currency: noCurrency, previousAuctionInfo: noPrevious, ...BASE } = MODULES_ON;
    const plainUnit = (extra = {}) => Object.assign({ code: 'slot', mediaTypes: { banner: { sizes: [[300, 250]] } }, bids: [{ bidder: 'tdlRouteA', params: {} }, { bidder: 'tdlRouteB', params: {} }] }, extra);
    // An auction with the given ad units and ortb2, where the first bidder bids
    // with `meta`, answered as wholeAuction answers it.
    async function auctionWith({ adUnits = [plainUnit()], ortb2, meta = null, settings = {} } = {}) {
      handedRaw.tdlRouteA.length = 0;
      handedRaw.tdlRouteB.length = 0;
      bidMeta = meta;
      server.respondWith('POST', 'https://bidder-a.example/bid', [200, { 'Content-Type': 'application/json' }, '{}']);
      config.setConfig(BASE);
      config.setConfig(settings);
      const done = new Promise((resolve) => getGlobal().requestBids({ adUnits, ortb2, timeout: 1000, bidsBackHandler: resolve }));
      for (let i = 0; i < 20; i++) {
        await freshWait5();
        server.respond();
      }
      await done;
      bidMeta = null;
      bidCurrency = 'USD';
      await flush();
    }
    const labeledMeta = (terms) => labeled(terms, { advertiserDomains: ['labeled.example'], mediaType: 'banner' });
    const plainMeta = { advertiserDomains: ['plain.example'], mediaType: 'banner' };
    beforeEach(function () {
      const own = [];
      tracked = own;
      const adapter = new AnalyticsAdapter({ url: 'https://analytics.example/endpoint', analyticsType: 'endpoint' });
      adapter.track = (event) => own.push(JSON.stringify(event));
      adapterManager.registerAnalyticsAdapter({ adapter, code: 'tdlRouteAnalytics' });
      adapterManager.enableAnalytics({ provider: 'tdlRouteAnalytics' });
    });
    afterEach(function () {
      adapterManager.getAnalyticsAdapter('tdlRouteAnalytics')?.adapter.disableAnalytics();
      delete adapterManager.analyticsRegistry.tdlRouteAnalytics;
      delete getGlobal().bidderSettings.tdlRouteA;
      config.setConfig({ shapingRules: { rules: { enabled: false, timestamp: '2', ruleSets: [] } } });
      bidCurrency = 'USD';
    });

    // mergeDeep put the later element's tdl string in place of the earlier
    // one's, so the merged element named only the later terms.
    describe('ortb2 from the configuration and from the auction, merged, each labeled', function () {
      route('tdlRouteA', async (terms) => {
        const open = `${terms}-open`;
        dictionary.TDL_DICTIONARY[open] = { [PUBLISHER]: ['tdlRouteA', 'tdlRouteB'] };
        // Where the check can't decide, every labeled element is left out
        // whatever its terms, so the merge itself is checked too.
        expect(termsOf(utils.mergeDeep({}, { site: { page: 'https://labeled.example/', tdl: terms } }, { site: { name: 'plain', tdl: open } }).site)).to.include(terms);
        await auctionWith({
          settings: { ortb2: { site: { page: 'https://labeled.example/', tdl: terms } } },
          ortb2: { site: { name: 'plain', tdl: open } },
        });
        config.setConfig({ ortb2: {} });
        return JSON.stringify(handedRaw.tdlRouteA[0].bidderRequest.ortb2?.site ?? {}).includes('labeled.example');
      });
    });

    // sizeMappingV2 made new media types objects with Object.assign.
    describe('a field copied from a labeled ortb2Imp.banner, with sizeConfig', function () {
      route('tdlRouteA', async (terms) => {
        await auctionWith({ adUnits: [plainUnit({ mediaTypes: { banner: { sizes: [[300, 250]], sizeConfig: [{ minViewPort: [0, 0], sizes: [[300, 250]] }] } }, ortb2Imp: { banner: { pos: 7, ext: { tdl: [terms] } } } })] });
        const posOf = (code) => handedRaw[code][0].bids[0].mediaTypes?.banner?.pos;
        expect(posOf('tdlRouteB')).to.equal(undefined);
        return posOf('tdlRouteA') === 7;
      });
    });

    // The bid response took the tid from the request with Object.assign.
    describe('a tid taken from a labeled ortb2Imp, on the bid response', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        const tid = `labeled-response-tid-${count}`;
        await auctionWith({ adUnits: [plainUnit({ ortb2Imp: { ext: { tid, tdl: [terms] } } })], meta: plainMeta });
        const responses = eventsOf(EVENTS.BID_RESPONSE);
        expect(responses.length).to.be.greaterThan(0);
        return responses.some((event) => event.includes(tid));
      }, ['tdlRouteA', 'tdlRouteB']);
    });

    // Core made a Renderer from the publisher's definition, without its terms.
    describe('a renderer made from a labeled definition on the ad unit, on the bid response', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        await auctionWith({ adUnits: [plainUnit({ renderer: { url: 'https://renderer.example/r.js', render: () => {}, ext: { tdl: [terms] } } })], meta: plainMeta });
        const response = eventsOf(EVENTS.BID_RESPONSE).pop();
        expect(response).to.include('"bidderCode":"tdlRouteA"');
        return response.includes('renderer.example');
      }, ['tdlRouteA']);
    });

    // rendererSupport is decided from the renderers the publisher set.
    describe('rendererSupport, decided from a labeled renderer on the ad unit', function () {
      route('tdlRouteA', async (terms) => {
        await auctionWith({ adUnits: [plainUnit({ renderer: { url: 'https://renderer.example/r.js', render: () => {}, ext: { tdl: [terms] } } })] });
        const bid = handedRaw.tdlRouteA[0].bids[0];
        expect(handedRaw.tdlRouteB[0].bids[0].rendererSupport).to.equal(undefined);
        return bid.rendererSupport != null;
      });
    });

    // A custom key longer than the ad server allows was cut, and the cut key
    // was never matched to its label.
    describe('a custom targeting key longer than GPT allows, from a labeled meta', function () {
      beforeEach(function () {
        enableGpt();
      });
      afterEach(function () {
        disableGpt();
      });
      route('analytics:tdlRouteAnalytics', async (terms) => {
        makeSlot({ code: 'slot', divId: 'slot' });
        // A value with a comma in it, under a key longer than GPT allows.
        getGlobal().bidderSettings.tdlRouteA = { adserverTargeting: [{ key: 'hb_labeled_domain_long', val: (bid) => `${bid.meta?.advertiserDomains?.[0]},second` }] };
        await auctionWith({ meta: labeledMeta(terms) });
        tracked.length = 0;
        targeting.setTargetingForGPT('slot');
        const set = tracked.find((event) => event.includes(`"eventType":"${EVENTS.SET_TARGETING}"`));
        expect(set).to.include('"hb_bidder":"tdlRouteA"');
        return set.includes('labeled.example');
      }, ['tdlRouteA', 'adserver:gam']);
    });

    // desirability, houseBid and priority are computed from the price and the
    // deal in the meta.
    describe('desirability, from a bid with a labeled meta', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        await auctionWith({ meta: labeledMeta(terms) });
        const response = eventsOf(EVENTS.BID_RESPONSE).pop();
        expect(response).to.include('"bidderCode":"tdlRouteA"');
        return response.includes('"desirability"');
      }, ['tdlRouteA']);
    });

    // A native type replaced the labeled params with a template.
    if (FEATURES.NATIVE) {
      describe('the native template chosen by a labeled native type', function () {
        route('tdlRouteA', async (terms) => {
          await auctionWith({ adUnits: [plainUnit({ mediaTypes: { banner: { sizes: [[300, 250]] }, native: { type: 'image', ext: { tdl: [terms] } } } })] });
          expect(handedRaw.tdlRouteB[0].bids[0].nativeParams).to.equal(undefined);
          return handedRaw.tdlRouteA[0].bids[0].nativeParams != null;
        });
      });
    }

    // The native ortb request of labeled native params was handed on by
    // reference, outside the element that labeled it.
    if (FEATURES.NATIVE) {
      describe('the native ortb request inside labeled native params', function () {
        route('tdlRouteA', async (terms) => {
          await auctionWith({ adUnits: [plainUnit({ mediaTypes: { banner: { sizes: [[300, 250]] }, native: { ortb: { ver: '1.2', assets: [{ id: 1, required: 1, title: { len: 80 } }] }, ext: { tdl: [terms] } } } })] });
          expect(handedRaw.tdlRouteB[0].bids[0].nativeOrtbRequest).to.equal(undefined);
          return handedRaw.tdlRouteA[0].bids[0].nativeOrtbRequest != null;
        });
      });
    }

    // A reason a Prebid.js module rejects a bid for, found from labeled data,
    // is handed on with the rejected bid.
    describe('the reason priceFloors rejects a bid for, from labeled floors', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        await auctionWith({ meta: plainMeta, settings: { floors: { enforcement: { enforceJS: true }, data: { currency: 'USD', schema: { fields: ['mediaType'] }, values: { banner: 1.5 }, ext: { tdl: [terms] } } } } });
        const rejected = eventsOf(EVENTS.BID_REJECTED);
        expect(rejected.length).to.be.greaterThan(0);
        return rejected.some((event) => event.includes('Bid does not meet price floor'));
      }, ['tdlRouteA']);
    });

    describe('the reason dsaControl rejects a bid for, from a labeled meta', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        await auctionWith({ meta: labeledMeta(terms), ortb2: { regs: { ext: { dsa: { dsarequired: 2 } } } } });
        const rejected = eventsOf(EVENTS.BID_REJECTED);
        expect(rejected.length).to.be.greaterThan(0);
        return rejected.some((event) => event.includes('DSA transparency'));
      }, ['tdlRouteA']);
    });

    describe('the reason bidResponseFilter rejects a bid for, from a labeled badv', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        await auctionWith({ meta: plainMeta, ortb2: { badv: ['plain.example'], tdl: [terms] } });
        const rejected = eventsOf(EVENTS.BID_REJECTED);
        return rejected.some((event) => event.includes('Adv domain is not allowed'));
      }, ['tdlRouteA']);
    });

    describe('the reason rules rejects a bid for, from labeled rules', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        await auctionWith({
          meta: plainMeta,
          settings: { shapingRules: { rules: { enabled: true, timestamp: String(count), ext: { tdl: [terms] }, ruleSets: [{ name: 'labeled', stage: 'processed-auction', version: '1', modelGroups: [{ weight: 100, selected: true, analyticsKey: 'k', version: '1', schema: [{ function: 'adUnitCode', args: [] }], rules: [{ conditions: ['slot'], results: [{ function: 'excludeBidders', args: [{ bidders: ['tdlRouteA'], analyticsValue: 'excluded' }] }] }] }] }] } } },
        });
        const rejected = eventsOf(EVENTS.BID_REJECTED);
        expect(rejected.length).to.be.greaterThan(0);
        return rejected.some((event) => event.includes('"rejectionReason"'));
      }, ['tdlRouteA']);
    });

    // A label the rules set from what they read of a bid with a labeled meta.
    describe('an analytics label the rules set after reading a bid with a labeled meta', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        await auctionWith({
          meta: labeledMeta(terms),
          settings: { shapingRules: { rules: { enabled: true, timestamp: String(count), ruleSets: [{ name: 'plain', stage: 'processed-auction', version: '1', modelGroups: [{ weight: 100, selected: true, analyticsKey: 'k', version: '1', schema: [{ function: 'adUnitCode', args: [] }], rules: [{ conditions: ['slot'], results: [{ function: 'logAtag', analyticsKey: 'k', args: { analyticsValue: 'read-labeled-bid' } }] }] }] }] } } },
        });
        expect(ownEvents().length).to.be.greaterThan(0);
        return ownEvents().some((event) => event.includes('read-labeled-bid'));
      }, ['tdlRouteA']);
    });

    // getFloor converts a floor with the currency rates where a bidder asks for
    // another currency.
    describe('getFloor, with labeled currency rates', function () {
      route('tdlRouteA', async (terms) => {
        const url = `https://rates.example/floor-${count}.json`;
        server.respondWith('GET', url, [200, { 'Content-Type': 'application/json' }, JSON.stringify({ conversions: { USD: { EUR: 0.5 } }, ext: { tdl: [terms] } })]);
        resetCurrency();
        await auctionWith({ settings: { currency: { adServerCurrency: 'USD', conversionRateFile: url }, floors: { enforcement: { enforceJS: false }, data: { currency: 'USD', schema: { fields: ['mediaType'] }, values: { banner: 1.5 } } } } });
        const floorOf = (code) => (handedRaw[code][0]?.bids || []).map((bid) => (typeof bid.getFloor === 'function' ? bid.getFloor({ currency: 'EUR', mediaType: 'banner', size: '*' })?.floor : null));
        expect(floorOf('tdlRouteB').every((floor) => floor == null)).to.equal(true);
        return floorOf('tdlRouteA').some((floor) => floor != null);
      });
    });

    // The ad server currency, copied from a labeled currency setting into the
    // ortb2 every bidder shares.
    describe('the ad server currency from a labeled currency setting, in ortb2', function () {
      route('tdlRouteA', async (terms) => {
        resetCurrency();
        await auctionWith({ settings: { currency: { adServerCurrency: 'JPY', rates: { USD: { JPY: 100 } }, ext: { tdl: [terms] } } } });
        expect(handedRaw.tdlRouteB[0].bidderRequest.ortb2?.ext?.prebid?.adServerCurrency).to.equal(undefined);
        return handedRaw.tdlRouteA[0].bidderRequest.ortb2?.ext?.prebid?.adServerCurrency === 'JPY';
      });
    });
    // Setting a bidder's config without merging put the new ortb2's terms in
    // place of the current one's.
    describe('a bidder\'s ortb2 set twice without merging, each labeled', function () {
      afterEach(function () {
        config.resetConfig();
      });
      route('tdlRouteA', async (terms) => {
        const open = `${terms}-open`;
        dictionary.TDL_DICTIONARY[open] = { [PUBLISHER]: ['tdlRouteA', 'tdlRouteB'] };
        config.setBidderConfig({ bidders: ['tdlRouteA'], config: { ortb2: { site: { page: 'https://labeled.example/' }, tdl: terms } } });
        config.setBidderConfig({ bidders: ['tdlRouteA'], config: { ortb2: { user: { keywords: 'plain' }, tdl: open } } }, false);
        // Where the check can't decide, every labeled element is left out
        // whatever its terms, so the setting itself is checked too.
        expect(termsOf(config.getBidderConfig().tdlRouteA.ortb2)).to.include(terms);
        await auctionWith();
        return JSON.stringify(handedRaw.tdlRouteA[0].bidderRequest.ortb2?.site ?? {}).includes('labeled.example');
      });
    });

    // The GPT slot priceFloors matched a floor on, read from a labeled ortb2Imp.
    describe('the matched fields on a bid response, from a labeled ortb2Imp', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        await auctionWith({
          meta: plainMeta,
          adUnits: [plainUnit({ ortb2Imp: { ext: { data: { adserver: { name: 'gam', adslot: '/labeled-slot' } }, tdl: [terms] } } })],
          settings: { floors: { enforcement: { enforceJS: false }, data: { currency: 'USD', schema: { fields: ['gptSlot'] }, values: { '/labeled-slot': 0.5, '*': 0.5 } } } },
        });
        const response = eventsOf(EVENTS.BID_RESPONSE).pop();
        expect(response).to.include('"floorData"');
        return response.includes('/labeled-slot');
      }, ['tdlRouteA', 'tdlRouteB']);
    });

    // The receiver's version of what a core function or a module made, called
    // as the auction calls it.
    describe('a field core copies from labeled banner media types into ortb2Imp', function () {
      route('tdlRouteA', async (terms) => {
        const [adUnit] = checkAdUnitSetup([{ code: 'slot', mediaTypes: { banner: { sizes: [[300, 250]], pos: 3, ext: { tdl: [terms] } } }, bids: [] }]);
        expect(adUnit.ortb2Imp.banner.pos).to.equal(3);
        return tdlControl.versionFor('bidder', 'tdlRouteA', adUnit.ortb2Imp)?.banner?.pos === 3;
      });
    });

    if (FEATURES.VIDEO) {
      describe('the sizes core takes from labeled video media types', function () {
        route('tdlRouteA', async (terms) => {
          const [adUnit] = checkAdUnitSetup([{ code: 'slot', mediaTypes: { video: { playerSize: [640, 480], context: 'outstream', ext: { tdl: [terms] } } }, bids: [] }]);
          expect(adUnit.sizes).to.deep.equal([[640, 480]]);
          return tdlControl.versionFor('bidder', 'tdlRouteA', adUnit)?.sizes != null;
        });
      });
    }

    if (FEATURES.NATIVE) {
      describe('a renderer address core puts on a native bid from its bidder\'s labeled native params', function () {
        route('analytics:tdlRouteAnalytics', async (terms) => {
          const bid = { bidder: 'tdlRouteA', bidderCode: 'tdlRouteA', native: {} };
          setNativeResponseProperties(bid, { nativeParams: { rendererUrl: 'https://labeled.example/renderer.js', ext: { tdl: [terms] } } });
          return tdlControl.versionFor('analytics', 'tdlRouteAnalytics', bid)?.native?.rendererUrl != null;
        }, ['tdlRouteA']);
      });
    }

    if (FEATURES.VIDEO) {
      describe('the address of VAST core stores in the page, from a VAST made from labeled data', function () {
        route('analytics:tdlRouteAnalytics', async (terms) => {
          const bid = { bidder: 'tdlRouteA', vastXml: '<VAST version="3.0"></VAST>' };
          labelDerived(bid, 'vastXml', [terms]);
          storeLocally(bid);
          expect(bid.vastUrl).to.be.a('string');
          return tdlControl.versionFor('analytics', 'tdlRouteAnalytics', bid)?.vastUrl != null;
        });
      });
    }

    describe('the currency the currency module puts in a bidder\'s ORTB request, from a labeled setting', function () {
      afterEach(function () {
        resetCurrency();
      });
      route('tdlRouteA', async (terms) => {
        resetCurrency();
        config.setConfig({ currency: { adServerCurrency: 'JPY', rates: { USD: { JPY: 100 } }, ext: { tdl: [terms] } } });
        const ortbRequest = {};
        setOrtbCurrency(ortbRequest, { bidderCode: 'tdlRouteA' }, {});
        return ortbRequest.cur != null;
      });
    });

    describe('the size the debugging module gives a mock bid, from sizes taken from a labeled format', function () {
      route('analytics:tdlRouteAnalytics', async (terms) => {
        const BidInterceptor = makebidInterceptor({ utils, BANNER: 'banner', NATIVE: 'native', VIDEO: 'video', Renderer });
        const banner = { sizes: [[728, 90]] };
        labelDerived(banner, 'sizes', [terms]);
        const response = new BidInterceptor({ logger: { logError() {}, logInfo() {}, logWarn() {} } }).responseDefaults({ bidId: '1', mediaTypes: { banner } });
        expect(response.width).to.equal(728);
        return tdlControl.versionFor('analytics', 'tdlRouteAnalytics', response)?.width === 728;
      });
    });

    // The rows of the census fixed in the fourth round without a test of
    // their own, each with one now.
    describe('the rows fixed without a test of their own', function () {
      afterEach(function () {
        bidExtra = null;
        extraBids = [];
        resetCurrency();
        resetPreviousAuctionInfo();
      });

      // A twin ad unit took the tid of the first ad unit with its code, from a
      // labeled ortb2Imp, into the ortb2Imp of its own bid requests.
      describe('a tid a twin ad unit takes from a labeled ortb2Imp, in the request of the twin\'s bidder', function () {
        route('tdlRouteB', async (terms) => {
          const tid = `labeled-twin-tid-${count}`;
          await auctionWith({
            adUnits: [
              { code: 'slot', mediaTypes: { banner: { sizes: [[300, 250]] } }, ortb2Imp: { ext: { tid, tdl: [terms] } }, bids: [{ bidder: 'tdlRouteA', params: {} }] },
              { code: 'slot', mediaTypes: { banner: { sizes: [[300, 250]] } }, bids: [{ bidder: 'tdlRouteB', params: {} }] },
            ],
            settings: { consistentTIDs: true, enableTIDs: true },
          });
          const bid = handedRaw.tdlRouteB[0].bids[0];
          expect(bid.ortb2Imp?.ext?.tidSource).to.equal('pbjsStable');
          return bid.ortb2Imp.ext.tid === tid;
        });
      });

      // The granularity of a video bid's price buckets can follow its context,
      // read from labeled video media types.
      if (FEATURES.VIDEO) {
        describe('the price buckets of a video bid, with the granularity its labeled video context picks', function () {
          route('analytics:tdlRouteAnalytics', async (terms) => {
            bidExtra = { mediaType: 'video', vastXml: '<VAST version="3.0"></VAST>' };
            await auctionWith({
              meta: { advertiserDomains: ['plain.example'], mediaType: 'video' },
              adUnits: [plainUnit({
                mediaTypes: { banner: { sizes: [[300, 250]] }, video: { context: 'outstream', playerSize: [[640, 480]], mimes: ['video/mp4'], ext: { tdl: [terms] } } },
                renderer: { url: 'https://renderer.example/r.js', render: () => {} },
              })],
              settings: {
                mediaTypePriceGranularity: { 'video-outstream': 'high', banner: 'low' },
                bidResponseFilter: { cat: { blockUnknown: false }, adv: { blockUnknown: false }, mediaTypes: { enforce: false } },
              },
            });
            const response = eventsOf(EVENTS.BID_RESPONSE).pop();
            if (response === undefined) {
              // Where the check can't decide, the bidder's own request had no
              // video media type, so its video bid was not taken.
              expect(handedRaw.tdlRouteA[0].bids[0].mediaTypes.video).to.equal(undefined);
              return false;
            }
            expect(response).to.include('"bidderCode":"tdlRouteA"');
            return response.includes('"pbHg"');
          }, ['tdlRouteA']);
        });
      }

      describe('targeting the bidder supplied on a labeled bid, on the page\'s GPT ad slots', function () {
        beforeEach(function () {
          enableGpt();
        });
        afterEach(function () {
          disableGpt();
        });
        route('adserver:gam', async (terms) => {
          const slot = makeSlot({ code: 'slot', divId: 'slot' });
          bidExtra = { adserverTargeting: { tdl_supplied: 'labeled-supplied' }, ext: { tdl: [terms] } };
          await auctionWith({ meta: plainMeta });
          targeting.setTargetingForGPT('slot');
          return JSON.stringify(slot.targeting).includes('labeled-supplied');
        }, ['tdlRouteA']);
      });

      // The census numbered the address of a VAST stored in the page S60, which
      // the test above it covers, and the key and address Prebid Cache gives
      // S59.
      if (FEATURES.VIDEO) {
        describe('the key and address Prebid Cache gives a VAST made from labeled data', function () {
          route('analytics:tdlRouteAnalytics', async (terms) => {
            const key = `labeled-key-${count}`;
            const bid = { bidder: 'tdlRouteA', bidderCode: 'tdlRouteA', mediaType: 'video', adUnitCode: 'slot', adId: `cache-ad-${count}`, cpm: 1, width: 640, height: 480, getSize: () => '640x480', meta: {}, vastXml: '<VAST version="3.0"></VAST>' };
            labelDerived(bid, 'vastXml', [terms]);
            config.setConfig({ cache: { url: 'https://cache.example/cache' } });
            sandbox.stub(videoCacheInternal, 'store').callsFake((bids, done) => done(null, [{ uuid: key }]));
            storeBatch([{ bidResponse: bid, auctionInstance: { addBidReceived() {} }, afterBidAdded() {} }]);
            expect(bid.videoCacheKey).to.equal(key);
            expect(bid.vastUrl).to.include(key);
            const seen = tdlControl.versionFor('analytics', 'tdlRouteAnalytics', bid);
            return seen?.videoCacheKey != null || seen?.vastUrl != null;
          });
        });
      }

      describe('the reason bidResponseFilter rejects a bid for, from labeled media types', function () {
        route('analytics:tdlRouteAnalytics', async (terms) => {
          await auctionWith({
            meta: { advertiserDomains: ['plain.example'], mediaType: 'video' },
            adUnits: [plainUnit({ mediaTypes: { banner: { sizes: [[300, 250]], ext: { tdl: [terms] } } } })],
          });
          const rejected = eventsOf(EVENTS.BID_REJECTED);
          expect(rejected.length).to.be.greaterThan(0);
          return rejected.some((event) => event.includes('"rejectionReason"'));
        }, ['tdlRouteA']);
      });

      describe('the reason in the UNAUTHORIZED_VIDEO event, from a labeled battr', function () {
        route('analytics:tdlRouteAnalytics', async (terms) => {
          bidExtra = { ad: '<div><video src="https://video.example/v.mp4" autoplay></video></div>' };
          await auctionWith({
            meta: plainMeta,
            adUnits: [plainUnit({ ortb2Imp: { banner: { battr: [6], ext: { tdl: [terms] } } } })],
            settings: { bidResponseFilter: { cat: { blockUnknown: false }, adv: { blockUnknown: false }, unauthorizedVideo: { enabled: true } } },
          });
          config.setConfig({ bidResponseFilter: { cat: { blockUnknown: false }, adv: { blockUnknown: false } } });
          const reported = eventsOf(EVENTS.UNAUTHORIZED_VIDEO);
          expect(reported.length).to.be.greaterThan(0);
          return reported.some((event) => event.includes('"reason":"blocked"'));
        }, ['tdlRouteA']);
      });

      // The currency module copies values from its setting, which can name
      // terms, and converts with the rates it holds.
      const labeledCurrency = (terms, extra = {}) => ({ adServerCurrency: 'USD', rates: { USD: { EUR: 0.5 } }, ext: { tdl: [terms] }, ...extra });
      const lastResponse = () => JSON.parse(eventsOf(EVENTS.BID_RESPONSE).pop()).args;

      describe('the deal prices the currency module converts, with a labeled currency setting', function () {
        route('analytics:tdlRouteAnalytics', async (terms) => {
          resetCurrency();
          bidCurrency = 'EUR';
          await auctionWith({ meta: { ...plainMeta, deal: { cpm: 1, priorityAdjustedCpm: 1 } }, settings: { currency: labeledCurrency(terms) } });
          const response = lastResponse();
          expect(response.bidderCode).to.equal('tdlRouteA');
          expect(response.meta.deal).to.not.equal(undefined);
          return response.meta.deal.cpm === 2;
        }, ['tdlRouteA']);
      });

      describe('the currency of a bid converted with a labeled currency setting', function () {
        route('analytics:tdlRouteAnalytics', async (terms) => {
          resetCurrency();
          bidCurrency = 'EUR';
          await auctionWith({ meta: plainMeta, settings: { currency: labeledCurrency(terms) } });
          const response = lastResponse();
          expect(response.originalCurrency).to.equal('EUR');
          return response.currency === 'USD';
        }, ['tdlRouteA']);
      });

      describe('the currency a labeled currency setting gives a bidder\'s bid by default', function () {
        route('analytics:tdlRouteAnalytics', async (terms) => {
          resetCurrency();
          bidCurrency = 'EUR';
          await auctionWith({ meta: plainMeta, settings: { currency: labeledCurrency(terms, { adServerCurrency: 'EUR', bidderCurrencyDefault: { tdlRouteA: 'EUR' } }) } });
          const response = lastResponse();
          expect(response.originalCurrency).to.equal('EUR');
          return response.currency === 'EUR';
        }, ['tdlRouteA']);
      });

      describe('previousAuctionInfo, the currency of a bid converted with a labeled currency setting, in the next auction', function () {
        route('tdlRouteB', async (terms) => {
          resetCurrency();
          resetPreviousAuctionInfo();
          const settings = { currency: labeledCurrency(terms), previousAuctionInfo: { enabled: true, bidders: ['tdlRouteB'] } };
          bidCurrency = 'EUR';
          await auctionWith({ meta: plainMeta, settings });
          await auctionWith({ settings });
          const info = handedRaw.tdlRouteB[0].bidderRequest.ortb2?.ext?.prebid?.previousauctioninfo || [];
          expect(info.length).to.be.greaterThan(0);
          return info.some((entry) => entry.highestBidCurrency === 'USD');
        });
      });

      // The debugging module's mock responses, made from sizes and a native
      // request core labeled.
      const resolvers = () => makeResponseResolvers({ Renderer, BANNER: 'banner', NATIVE: 'native', VIDEO: 'video', utils });
      const labeledSize = (terms, response) => {
        labelDerived(response, 'width', [terms]);
        labelDerived(response, 'height', [terms]);
        return response;
      };

      describe('the ad the debugging module makes for a mock bid, from a size taken from labeled data', function () {
        route('analytics:tdlRouteAnalytics', (terms) => {
          const response = labeledSize(terms, { width: 728, height: 90 });
          resolvers().banner({}, response);
          expect(response.ad).to.include('728px');
          return tdlControl.versionFor('analytics', 'tdlRouteAnalytics', response)?.ad != null;
        });
      });

      describe('the size the debugging module\'s video renderer gives the player, from a size taken from labeled data', function () {
        route('tdlRouteA', (terms) => {
          const response = labeledSize(terms, { width: 640, height: 480, adUnitCode: 'tdl-player-slot' });
          resolvers().video({}, response);
          let setup = null;
          const div = document.createElement('div');
          div.id = 'tdl-player-slot';
          document.body.appendChild(div);
          window.jwplayer = () => ({ setup(options) { setup = options; return { on() {} }; } });
          try {
            // The renderer is handed the bid as its bidder's version.
            response.renderer._render(tdlControl.versionFor('bidder', 'tdlRouteA', response), document);
          } finally {
            delete window.jwplayer;
            div.remove();
          }
          expect(setup).to.not.equal(null);
          return setup.width === 640;
        });
      });

      describe('the native assets the debugging module makes for a mock bid, from a labeled native request', function () {
        route('analytics:tdlRouteAnalytics', (terms) => {
          const bid = { nativeOrtbRequest: { ver: '1.2', assets: [{ id: 1, required: 1, title: { len: 80 } }] } };
          labelDerived(bid, 'nativeOrtbRequest', [terms]);
          const response = {};
          resolvers().native(bid, response);
          expect(response.native.ortb.assets.length).to.equal(1);
          return tdlControl.versionFor('analytics', 'tdlRouteAnalytics', response)?.native != null;
        });
      });

      if (FEATURES.VIDEO) {
        describe('the sizes sizeMappingV2 keeps on an ad unit it validates, from labeled video media types', function () {
          route('tdlRouteA', (terms) => {
            const [adUnit] = checkAdUnitSetup([
              { code: 'slot', mediaTypes: { video: { playerSize: [640, 480], context: 'outstream', ext: { tdl: [terms] } } }, bids: [] },
              { code: 'other', mediaTypes: { banner: { sizeConfig: [{ minViewPort: [0, 0], sizes: [[300, 250]] }] } }, bids: [] },
            ]);
            expect(adUnit.sizes).to.deep.equal([[640, 480]]);
            return tdlControl.versionFor('bidder', 'tdlRouteA', adUnit)?.sizes != null;
          });
        });
      }
    });

    // The fifth round. A value withheld only where the rule asks, and the
    // multibid rank.
    describe('values withheld exactly where the rule asks', function () {
      afterEach(function () {
        bidExtra = null;
        extraBids = [];
        resetCurrency();
        config.setConfig({ s2sConfig: [] });
      });

      // getFloor converts with the rates only where a bidder asks for another
      // currency than the floors', so only then does the floor carry their
      // terms.
      describe('getFloor, in the floors\' own currency and in another, with labeled currency rates', function () {
        route('tdlRouteA', async (terms) => {
          const url = `https://rates.example/exact-${count}.json`;
          server.respondWith('GET', url, [200, { 'Content-Type': 'application/json' }, JSON.stringify({ conversions: { USD: { EUR: 0.5 } }, ext: { tdl: [terms] } })]);
          resetCurrency();
          await auctionWith({ settings: { currency: { adServerCurrency: 'USD', conversionRateFile: url }, floors: { enforcement: { enforceJS: false }, data: { currency: 'USD', schema: { fields: ['mediaType'] }, values: { banner: 1.5 } } } } });
          const floorOf = (code, currency) => (handedRaw[code][0]?.bids || []).map((bid) => (typeof bid.getFloor === 'function' ? bid.getFloor({ currency, mediaType: 'banner', size: '*' })?.floor : null));
          // A floor in the floors' own currency doesn't depend on the rates, so
          // every bidder gets it, paired or not.
          expect(floorOf('tdlRouteA', 'USD')).to.deep.equal([1.5]);
          expect(floorOf('tdlRouteB', 'USD')).to.deep.equal([1.5]);
          expect(floorOf('tdlRouteB', 'EUR').every((floor) => floor == null)).to.equal(true);
          return floorOf('tdlRouteA', 'EUR').some((floor) => floor === 0.75);
        });
      });

      // The floorMin core sends a Prebid Server host, converted with labeled
      // rates from the ad unit's floorMin in another currency.
      describe('Prebid Server, a floorMin converted with labeled currency rates', function () {
        route('s2s:pbs.example', async (terms) => {
          const before = server.requests.length;
          server.respondWith('POST', /^https:\/\/pbs\.example\//, [200, { 'Content-Type': 'application/json' }, '{}']);
          resetCurrency();
          config.setConfig({
            ...BASE,
            currency: { adServerCurrency: 'USD', rates: { USD: { EUR: 0.5 } }, ext: { tdl: [terms] } },
            floors: { enforcement: { enforceJS: false }, data: { currency: 'USD', schema: { fields: ['mediaType'] }, values: { banner: 1.5 } } },
            s2sConfig: {
              accountId: '1',
              enabled: true,
              adapter: 'prebidServer',
              bidders: ['tdlRouteA'],
              timeout: 500,
              endpoint: { p1Consent: 'https://pbs.example/openrtb2/auction', noP1Consent: 'https://pbs.example/openrtb2/auction' },
            },
          });
          const done = new Promise((resolve) => getGlobal().requestBids({
            adUnits: [{
              code: 'slot',
              mediaTypes: { banner: { sizes: [[300, 250]] } },
              ortb2Imp: { ext: { prebid: { floors: { floorMin: 0.5, floorMinCur: 'EUR' } } } },
              bids: [{ bidder: 'tdlRouteA', params: {} }],
            }],
            timeout: 1000,
            bidsBackHandler: resolve,
          }));
          for (let i = 0; i < 20; i++) {
            await freshWait5();
            server.respond();
          }
          await done;
          const sent = server.requests.slice(before).filter((request) => request.url.startsWith('https://pbs.example/'));
          expect(sent.length).to.equal(1);
          const body = JSON.parse(sent[0].requestBody);
          // The floor in the floors' own currency goes in every case.
          expect(body.imp[0].bidfloor).to.equal(1.5);
          expect(body.imp[0].bidfloorcur).to.equal('USD');
          return body.ext?.prebid?.floors?.floorMin === 1;
        }, ['tdlRouteA']);
      });

      // Multibid names the extra bids of a bidder by their rank after a sort by
      // price. The rank is computed from the prices it compares, so it carries
      // their terms, here those of the rates the prices were converted with.
      describe('the rank multibid names an extra bid by, from prices converted under labeled rates, on the page\'s GPT ad slots', function () {
        beforeEach(function () {
          enableGpt();
        });
        afterEach(function () {
          disableGpt();
        });
        route('adserver:gam', async (terms) => {
          const slot = makeSlot({ code: 'slot', divId: 'slot' });
          resetCurrency();
          bidCurrency = 'EUR';
          extraBids = [{ cpm: 2 }];
          await auctionWith({
            meta: plainMeta,
            adUnits: [plainUnit({ bids: [{ bidder: 'tdlRouteA', params: {} }] })],
            settings: {
              currency: { adServerCurrency: 'USD', rates: { USD: { EUR: 0.5 } }, ext: { tdl: [terms] } },
              multibid: [{ bidder: 'tdlRouteA', maxBids: 2, targetBiddercodePrefix: 'tdlm' }],
            },
          });
          targeting.setTargetingForGPT('slot');
          const keys = Object.keys(slot.targeting).sort();
          // The top bid was chosen from the bidder's two by price, so its own
          // keys carry the same terms as the rank.
          expect(keys.includes('hb_adid_tdlRouteA')).to.equal(keys.some((key) => key.endsWith('_tdlm2')));
          return keys.some((key) => key.endsWith('_tdlm2'));
        }, ['tdlRouteA']);
      });
    });

    // The rows a fresh reader of the census found lost at 665055da4, among
    // those counted as surviving. Each is checked here at this head.
    describe('the rows a second reading of the census found lost', function () {
      afterEach(function () {
        bidExtra = null;
        extraBids = [];
        resetCurrency();
      });
      // Terms the dictionary pairs with no one.
      const unpaired = (terms) => `${terms}-unpaired`;

      // A format item labeled on its own, inside a labeled ortb2Imp.banner, as
      // core copies the format into the media types.
      describe('a labeled item of a format core copies from a labeled ortb2Imp.banner into the media types', function () {
        route('tdlRouteA', async (terms) => {
          const open = `${terms}-open`;
          dictionary.TDL_DICTIONARY[open] = { [PUBLISHER]: ['tdlRouteA', 'tdlRouteB'] };
          await auctionWith({ adUnits: [plainUnit({ mediaTypes: { banner: {} }, ortb2Imp: { banner: { ext: { tdl: [open] }, format: [{ w: 300, h: 250 }, { w: 728, h: 90, ext: { tdl: [terms] } }] } } })] });
          const formatOf = (code) => JSON.stringify(handedRaw[code][0].bids[0].mediaTypes?.banner?.format ?? []);
          expect(formatOf('tdlRouteB')).to.not.include('728');
          return formatOf('tdlRouteA').includes('728');
        });
      });

      // Twin ad units, each with its own tid, the second labeled.
      describe('the labeled tid of the second of two twin ad units, each with its own', function () {
        route('tdlRouteB', async (terms) => {
          const tid = `labeled-second-tid-${count}`;
          await auctionWith({
            adUnits: [
              { code: 'slot', mediaTypes: { banner: { sizes: [[300, 250]] } }, ortb2Imp: { ext: { tid: `plain-first-tid-${count}` } }, bids: [{ bidder: 'tdlRouteA', params: {} }] },
              { code: 'slot', mediaTypes: { banner: { sizes: [[300, 250]] } }, ortb2Imp: { ext: { tid, tdl: [terms] } }, bids: [{ bidder: 'tdlRouteB', params: {} }] },
            ],
            settings: { enableTIDs: true },
          });
          return JSON.stringify(handedRaw.tdlRouteB[0].bids).includes(tid);
        });
      });

      // A value core copied into the banner media types from a labeled
      // ortb2Imp.banner, where a bidder's view copies the banner object.
      describe('a field core copies from a labeled ortb2Imp.banner, after a bidder\'s view copied the banner media type', function () {
        route('analytics:tdlRouteAnalytics', async (terms) => {
          await auctionWith({ adUnits: [plainUnit({ ortb2Imp: { banner: { expdir: [1], ext: { tdl: [terms] }, format: [{ w: 300, h: 250 }, { w: 728, h: 90, ext: { tdl: [unpaired(terms)] } }] } } })] });
          const requested = eventsOf(EVENTS.BID_REQUESTED).map((event) => JSON.parse(event).args).find((args) => args.bidderCode === 'tdlRouteA');
          expect(requested).to.not.equal(undefined);
          expect(requested.bids[0].mediaTypes.banner).to.not.equal(undefined);
          return requested.bids[0].mediaTypes.banner.expdir != null;
        }, ['tdlRouteA']);
      });

      // The sizes core copies to the top of a bid request from banner sizes
      // taken from a labeled format.
      describe('the sizes at the top of a bid request, from banner sizes taken from a labeled ortb2Imp.banner', function () {
        route('analytics:tdlRouteAnalytics', async (terms) => {
          await auctionWith({ adUnits: [plainUnit({ mediaTypes: { banner: {} }, ortb2Imp: { banner: { ext: { tdl: [terms] }, format: [{ w: 300, h: 250 }] } } })] });
          const requested = eventsOf(EVENTS.BID_REQUESTED).map((event) => JSON.parse(event).args).find((args) => args.bidderCode === 'tdlRouteA');
          expect(requested).to.not.equal(undefined);
          return requested.bids[0].sizes != null;
        }, ['tdlRouteA']);
      });

      // Normalizing the first party data moves device.ext.sua to device.sua,
      // out of the element that labels it.
      describe('device.ext.sua in a labeled device.ext, moved to device.sua', function () {
        route('tdlRouteA', async (terms) => {
          await auctionWith({ settings: { ortb2: { device: { ext: { sua: { platform: { brand: 'labeled-os' } }, ext: { tdl: [terms] } } } } } });
          expect(JSON.stringify(handedRaw.tdlRouteB[0].bidderRequest.ortb2?.device ?? {})).to.not.include('labeled-os');
          return JSON.stringify(handedRaw.tdlRouteA[0].bidderRequest.ortb2?.device ?? {}).includes('labeled-os');
        });
      });

      // getCpmInNewCurrency, handed to analytics with the rates in use as the
      // bid arrived, which named no terms, and called after labeled rates took
      // their place. With nothing labeled at hand-off, each receiver was handed
      // the bid itself, as without the rule, so the function it holds is the
      // bid's own, which doesn't convert with rates naming terms the price
      // didn't carry. It throws then for every receiver, paired or not, so it
      // gives no one a price it may not have. A receiver handed the bid after
      // the labeled rates took their place gets its own, which converts with
      // them only where that receiver is paired for their terms, and throws
      // where it isn't.
      describe('getCpmInNewCurrency, handed on before labeled rates take the place of the rates in use, and called after', function () {
        route('analytics:tdlRouteAnalytics', async (terms) => {
          const url = `https://rates.example/late-${count}.json`;
          let handed = null;
          let adId = null;
          const adapter = adapterManager.getAnalyticsAdapter('tdlRouteAnalytics').adapter;
          const track = adapter.track;
          adapter.track = (event) => {
            if (event.eventType === EVENTS.BID_RESPONSE && typeof event.args?.getCpmInNewCurrency === 'function' && handed == null) {
              handed = event.args;
              adId = event.args.adId;
            }
            track(event);
          };
          resetCurrency();
          // The rates file isn't there for the first auction, so the default
          // rates are in use as the bid arrives. It is there for the second.
          const currency = { adServerCurrency: 'USD', conversionRateFile: url, defaultRates: { USD: { EUR: 0.8 } } };
          await auctionWith({ meta: plainMeta, settings: { currency } });
          expect(handed).to.not.equal(null);
          const bid = auctionManager.getBidsReceived().find((received) => received.adId === adId);
          expect(bid).to.not.equal(undefined);
          // Nothing labeled at hand-off, so the adapter was handed the bid
          // itself, which the analytics library spreads with its labels, and
          // the function it holds is the bid's own.
          expect(handed.getCpmInNewCurrency).to.equal(bid.getCpmInNewCurrency);
          // A receiver no one pairs for anything, handed the same bid.
          const unpaired = () => tdlControl.versionFor(MODULE_TYPE_ANALYTICS, 'tdlRouteUnpaired', bid).getCpmInNewCurrency('EUR');
          // Rates that name no terms convert for every receiver.
          expect(handed.getCpmInNewCurrency('EUR')).to.equal('0.800');
          expect(unpaired()).to.equal('0.800');
          server.respondWith('GET', url, [200, { 'Content-Type': 'application/json' }, JSON.stringify({ conversions: { USD: { EUR: 0.5 } }, ext: { tdl: [terms] } })]);
          await auctionWith({ settings: { currency } });
          expect(server.requests.filter((request) => request.url === url).map((request) => request.status)).to.include(200);
          // The unpaired receiver's throws, as for a missing rate, and so does
          // the bid's own, handed while nothing was labeled.
          expect(unpaired).to.throw();
          expect(() => handed.getCpmInNewCurrency('EUR')).to.throw();
          // Handed now, the adapter's own converts with the labeled rates where
          // it is paired for their terms.
          let converted;
          try {
            converted = tdlControl.versionFor(MODULE_TYPE_ANALYTICS, 'tdlRouteAnalytics', bid).getCpmInNewCurrency('EUR');
          } catch (e) {
            converted = null;
          }
          expect([null, '0.500']).to.include(converted);
          return converted === '0.500';
        }, ['tdlRouteA']);
      });

      // A floor matched on the GPT slot read from a labeled ortb2Imp.
      describe('getFloor, a floor matched on the GPT slot of a labeled ortb2Imp', function () {
        route('tdlRouteA', async (terms) => {
          await auctionWith({
            adUnits: [plainUnit({ ortb2Imp: { ext: { tdl: [terms], data: { adserver: { name: 'gam', adslot: '/1/premium' } } } } })],
            settings: { floors: { enforcement: { enforceJS: false }, data: { currency: 'USD', schema: { fields: ['gptSlot'] }, values: { '/1/premium': 5, '*': 0.5 } } } },
          });
          const floorOf = (code) => (handedRaw[code][0]?.bids || []).map((bid) => (typeof bid.getFloor === 'function' ? bid.getFloor({ currency: 'USD', mediaType: 'banner', size: '*' })?.floor : null));
          expect(floorOf('tdlRouteB')).to.not.include(5);
          return floorOf('tdlRouteA').includes(5);
        });
      });

      // sizeMappingV2 copies the sizes out of the sizeConfig entry that applies.
      describe('the sizes sizeMappingV2 takes from a labeled sizeConfig entry', function () {
        route('tdlRouteA', async (terms) => {
          await auctionWith({ adUnits: [plainUnit({ mediaTypes: { banner: { sizeConfig: [{ minViewPort: [0, 0], sizes: [[728, 90]], ext: { tdl: [terms] } }] } } })] });
          const sizesOf = (code) => JSON.stringify([handedRaw[code][0]?.bids[0]?.mediaTypes?.banner?.sizes, handedRaw[code][0]?.bids[0]?.sizes]);
          expect(handedRaw.tdlRouteB.length).to.equal(1);
          expect(sizesOf('tdlRouteB')).to.not.include('728');
          return sizesOf('tdlRouteA').includes('728');
        });
      });
    });

    // The fifth round, from a reread of leaks-4.
    describe('the reread of leaks-4', function () {
      afterEach(function () {
        rendererFromRequest = false;
        bidRenderer = null;
        resetCurrency();
      });
      const unpaired = (terms) => `${terms}-unpaired`;

      // A bidder's view of the media types rebuilds the banner sizes from the
      // format items it may have, which a module after it gets on BID_REQUESTED.
      describe('banner sizes rebuilt for a bidder from a labeled format item, on BID_REQUESTED', function () {
        route('analytics:tdlRouteAnalytics', async (terms) => {
          await auctionWith({ adUnits: [plainUnit({ mediaTypes: { banner: {} }, ortb2Imp: { banner: { format: [{ w: 300, h: 250, ext: { tdl: [terms] } }, { w: 728, h: 90, ext: { tdl: [unpaired(terms)] } }] } }, bids: [{ bidder: 'tdlRouteA', params: {} }] })] });
          const requested = eventsOf(EVENTS.BID_REQUESTED).map((event) => JSON.parse(event).args).filter((args) => args.bidderCode === 'tdlRouteA');
          expect(requested.length).to.equal(1);
          const bid = requested[0].bids[0];
          const items = JSON.stringify([bid.ortb2Imp?.banner?.format ?? [], bid.mediaTypes?.banner?.format ?? []]);
          const sizes = JSON.stringify([bid.mediaTypes?.banner?.sizes ?? [], bid.sizes ?? []]);
          // The size from the item no one is paired for never arrives.
          expect(sizes).to.not.include('728,90');
          // The size from the labeled item arrives only with the item itself.
          expect(sizes.includes('300,250')).to.equal(items.includes('300'));
          return sizes.includes('300,250');
        }, ['tdlRouteA']);
      });

      // A bidder that hands back the request's renderer, which is the ad
      // unit's, on its bid. The renderer is still the publisher's, so it never
      // gets a value labeled or derived from labeled data, whatever is paired.
      describe('the ad unit\'s renderer handed back by a bidder on its bid, the price converted under labeled rates', function () {
        [...WITHHELD, BOTH].forEach((outcome) => {
          it(`is handed the bid without the converted price where ${outcome}`, async function () {
            const terms = tdlVerify(sandbox, 'tdlRouteA', outcome);
            let rendered = null;
            rendererFromRequest = true;
            bidCurrency = 'EUR';
            await auctionWith({
              meta: plainMeta,
              // A backup renderer, so core takes the one on the bid rather than
              // installing the ad unit's in its place.
              adUnits: [plainUnit({ renderer: { backupOnly: true, renderNow: true, config: {}, render: (given) => { rendered = given; } }, bids: [{ bidder: 'tdlRouteA', params: {} }] })],
              settings: { currency: { adServerCurrency: 'USD', rates: { USD: { EUR: 0.5 } }, ext: { tdl: [terms] } } },
            });
            const bid = auctionManager.getBidsReceived().find((received) => received.auctionId === auctionManager.getLastAuctionId());
            expect(bid?.cpm).to.equal(2);
            expect(bid.renderer).to.not.equal(undefined);
            doRender({ renderFn: () => {}, resizeFn: () => {}, bidResponse: bid, options: {}, doc: document });
            await new Promise((resolve) => setTimeout(resolve, 10));
            expect(rendered).to.not.equal(null);
            expect(rendered.adId).to.equal(bid.adId);
            expect(rendered.cpm).to.equal(undefined);
          });
        });
      });
    });

    // The sixth round: a format copied out of a labeled banner, item by item,
    // and the winner of an ad unit chosen by comparing prices.
    describe('the sixth round', function () {
      beforeEach(function () {
        enableGpt();
      });
      afterEach(function () {
        disableGpt();
        extraBids = [];
        resetCurrency();
      });

      // A format item labeled on its own, inside a labeled ortb2Imp.banner, as
      // core copies the format into the media types. A bidder paired for the
      // banner but not for the item gets the other items, and the sizes made
      // from them.
      describe('a format copied out of a labeled ortb2Imp.banner, item by item', function () {
        route('tdlRouteA', async (terms) => {
          const open = `${terms}-open`;
          dictionary.TDL_DICTIONARY[open] = { [PUBLISHER]: ['tdlRouteA', 'tdlRouteB'] };
          await auctionWith({ adUnits: [plainUnit({ mediaTypes: { banner: {} }, ortb2Imp: { banner: { ext: { tdl: [open] }, format: [{ w: 300, h: 250 }, { w: 728, h: 90, ext: { tdl: [terms] } }] } } })] });
          // Where the check can decide, both bidders are paired for the banner.
          const decided = refererDetection.getRefererInfo().domain != null;
          // The format core copied into the media types, and the sizes made
          // from it.
          const seen = (code) => {
            const bid = handedRaw[code][0].bids[0];
            return JSON.stringify([bid.mediaTypes?.banner?.format ?? [], bid.mediaTypes?.banner?.sizes ?? [], bid.sizes ?? []]);
          };
          expect(seen('tdlRouteB').includes('300')).to.equal(decided);
          expect(seen('tdlRouteB')).to.not.include('728');
          expect(seen('tdlRouteA').includes('300')).to.equal(decided);
          return seen('tdlRouteA').includes('728');
        });
      });

      // A bidder's two bids, converted under labeled rates. The one that wins
      // the ad unit is chosen by comparing their prices, so the top-level keys
      // carry the terms of both, and so do the bidder's own keys.
      describe('the winner of an ad unit, chosen by comparing prices converted under labeled rates, on the page\'s GPT ad slots', function () {
        route('adserver:gam', async (terms) => {
          const slot = makeSlot({ code: 'slot', divId: 'slot' });
          resetCurrency();
          bidCurrency = 'EUR';
          extraBids = [{ cpm: 2 }];
          await auctionWith({
            meta: plainMeta,
            adUnits: [plainUnit({ bids: [{ bidder: 'tdlRouteA', params: {} }] })],
            settings: {
              currency: { adServerCurrency: 'USD', rates: { USD: { EUR: 0.5 } }, ext: { tdl: [terms] } },
              multibid: [],
            },
          });
          targeting.setTargetingForGPT('slot');
          const keys = Object.keys(slot.targeting).sort();
          const winnerKeys = ['hb_adid', 'hb_bidder', 'hb_format', 'hb_pb', 'hb_size'];
          const bidderKeys = winnerKeys.map((key) => `${key}_tdlRouteA`);
          const arrived = winnerKeys.filter((key) => keys.includes(key));
          // The top-level keys and the bidder's own keys arrive together, whole,
          // or not at all.
          expect([0, winnerKeys.length]).to.include(arrived.length);
          expect(bidderKeys.filter((key) => keys.includes(key)).length).to.equal(arrived.length);
          if (arrived.length === 0) {
            // What the unpaired slot gets.
            expect(keys).to.deep.equal(['hb_ver']);
          } else {
            expect(slot.targeting.hb_pb).to.deep.equal(['4.00']);
          }
          return arrived.length > 0;
        }, ['tdlRouteA']);
      });
    });

    // Rows a reading of the fifth round found: the terms of each
    // bidResponseFilter reason, a copy of the publisher's renderer, the banner
    // sizes a paired bidder keeps, and a wildcard floor rule on a labeled GPT
    // slot.
    describe('the rows a reading of the fifth round found', function () {
      afterEach(function () {
        rendererFromRequest = false;
        resetCurrency();
      });

      // Each bidResponseFilter reason carries the terms of the inputs its own
      // check read. The category check doesn't read media types, so a labeled
      // video media type on the ad unit doesn't hold its reason back. The media
      // type check does.
      describe('bidResponseFilter reasons, with a labeled video media type on the ad unit', function () {
        const reasonFor = (meta, adUnitMediaTypes) => {
          config.setConfig({ bidResponseFilter: {} });
          const bid = { adUnitCode: 'slot', mediaType: 'banner', meta };
          const index = {
            getOrtb2: () => ({}),
            getBidRequest: () => ({ mediaTypes: { banner: { sizes: [[300, 250]] } } }),
            getAdUnit: () => ({ mediaTypes: adUnitMediaTypes }),
          };
          filterBidResponse(sinon.stub(), 'slot', bid, (reason) => { bid.rejectionReason = reason; }, index);
          return tdlControl.versionFor(MODULE_TYPE_ANALYTICS, 'tdlRouteAnalytics', bid)?.rejectionReason;
        };
        const plainTypes = { banner: { sizes: [[300, 250]] } };
        const category = { advertiserDomains: ['plain.example'], mediaType: 'banner' };
        const mediaType = { primaryCatId: 'IAB1', advertiserDomains: ['plain.example'], mediaType: 'video' };
        [...WITHHELD, BOTH].forEach((outcome) => {
          it(`hands analytics:tdlRouteAnalytics the category reason, and the media type reason only where both advertise, where ${outcome}`, function () {
            const terms = tdlVerify(sandbox, 'analytics:tdlRouteAnalytics', outcome);
            const labeledTypes = { banner: { sizes: [[300, 250]] }, video: { context: 'outstream', ext: { tdl: [terms] } } };
            // The control, with unlabeled media types.
            expect(reasonFor(category, plainTypes)).to.equal(BID_CATEGORY_REJECTION_REASON);
            expect(reasonFor(category, labeledTypes)).to.equal(BID_CATEGORY_REJECTION_REASON);
            expect(reasonFor(mediaType, plainTypes)).to.equal(BID_MEDIA_TYPE_REJECTION_REASON);
            expect(reasonFor(mediaType, labeledTypes)).to.equal(outcome === BOTH ? BID_MEDIA_TYPE_REJECTION_REASON : undefined);
          });
        });
      });

      // A bidder that hands back a spread copy of the ad unit's renderer. The
      // copy has the same render function, so it is still the publisher's.
      describe('a spread copy of the ad unit\'s renderer handed back by a bidder on its bid, the price converted under labeled rates', function () {
        [...WITHHELD, BOTH].forEach((outcome) => {
          it(`is handed the bid without the converted price where ${outcome}`, async function () {
            const terms = tdlVerify(sandbox, 'tdlRouteA', outcome);
            let rendered = null;
            rendererFromRequest = 'copy';
            bidCurrency = 'EUR';
            const own = { backupOnly: true, renderNow: true, config: {}, render: (given) => { rendered = given; } };
            await auctionWith({
              meta: plainMeta,
              adUnits: [plainUnit({ renderer: own, bids: [{ bidder: 'tdlRouteA', params: {} }] })],
              settings: { currency: { adServerCurrency: 'USD', rates: { USD: { EUR: 0.5 } }, ext: { tdl: [terms] } } },
            });
            const bid = auctionManager.getBidsReceived().find((received) => received.auctionId === auctionManager.getLastAuctionId());
            expect(bid?.cpm).to.equal(2);
            expect(bid.renderer).to.not.equal(undefined);
            expect(bid.renderer).to.not.equal(own);
            doRender({ renderFn: () => {}, resizeFn: () => {}, bidResponse: bid, options: {}, doc: document });
            await new Promise((resolve) => setTimeout(resolve, 10));
            expect(rendered).to.not.equal(null);
            expect(rendered.adId).to.equal(bid.adId);
            expect(rendered.cpm).to.equal(undefined);
          });
        });
      });

      // A bidder paired for a labeled banner, with one format item no one is
      // paired for, keeps the sizes of the items it may have, as it does
      // without that item (the control).
      describe('banner sizes for a bidder paired for a labeled banner, with one item it may not have', function () {
        route('tdlRouteA', async (terms) => {
          const sizesWith = async (format) => {
            await auctionWith({ adUnits: [plainUnit({ mediaTypes: { banner: {} }, ortb2Imp: { banner: { ext: { tdl: [terms] }, format } }, bids: [{ bidder: 'tdlRouteA', params: {} }] })] });
            const bid = handedRaw.tdlRouteA[0].bids[0];
            return JSON.stringify({ mt: bid.mediaTypes?.banner?.sizes ?? null, bid: bid.sizes ?? null, mtFormat: bid.mediaTypes?.banner?.format ?? null });
          };
          const control = await sizesWith([{ w: 300, h: 250 }]);
          const withItem = await sizesWith([{ w: 300, h: 250 }, { w: 728, h: 90, ext: { tdl: [`${terms}-unpaired`] } }]);
          expect(withItem).to.not.include('728');
          expect(withItem).to.equal(control);
          return withItem.includes('"mt":[[300,250]]') && withItem.includes('"bid":[[300,250]]') && withItem.includes('"w":300');
        });
      });

      // A floor rule picked by matching against a labeled GPT slot carries the
      // slot's terms, here the wildcard rule, as the slot matches no other.
      describe('getFloor, a wildcard rule picked by matching against the GPT slot of a labeled ortb2Imp', function () {
        route('tdlRouteA', async (terms) => {
          await auctionWith({
            adUnits: [plainUnit({ ortb2Imp: { ext: { tdl: [terms], data: { adserver: { name: 'gam', adslot: '/1/other' } } } } })],
            settings: { floors: { enforcement: { enforceJS: false }, data: { currency: 'USD', schema: { fields: ['gptSlot'] }, values: { '/1/premium': 5, '*': 0.5 } } } },
          });
          const floorOf = (code) => (handedRaw[code][0]?.bids || []).map((bid) => (typeof bid.getFloor === 'function' ? bid.getFloor({ currency: 'USD', mediaType: 'banner', size: '*' })?.floor : null));
          expect(floorOf('tdlRouteB')).to.not.include(0.5);
          return floorOf('tdlRouteA').includes(0.5);
        });
      });
    });
  });

  // Once a labeled element has been seen on the page, the analytics library
  // hands each adapter a copy of its version taken as the event is handed
  // over. An adapter that keeps what it was handed and reads it later sees
  // the payload as it was then, and nothing core or another module writes to
  // it afterwards. A labeled element is in the event here, so one has been
  // seen in each case.
  describe('analytics events, handed as a copy taken at hand-off', function () {
    let kept;
    beforeEach(function () {
      kept = [];
      const adapter = new AnalyticsAdapter({ url: 'https://analytics.example/endpoint', analyticsType: 'endpoint' });
      adapter.track = (event) => kept.push(event);
      adapterManager.registerAnalyticsAdapter({ adapter, code: 'tdlRouteKeeper' });
      adapterManager.enableAnalytics({ provider: 'tdlRouteKeeper', includeEvents: [EVENTS.BID_RESPONSE] });
    });
    afterEach(function () {
      adapterManager.getAnalyticsAdapter('tdlRouteKeeper')?.adapter.disableAnalytics();
      delete adapterManager.analyticsRegistry.tdlRouteKeeper;
    });
    route('analytics:tdlRouteKeeper', async (terms) => {
      const payload = { adId: `kept-${count}`, bidderCode: 'appnexus', meta: labeled(terms, { advertiserDomains: ['labeled.example'] }), ext: {} };
      events.emit(EVENTS.BID_RESPONSE, payload);
      await new Promise((resolve) => setTimeout(resolve, 150));
      // A write to the payload after the hand-off, as a module would make.
      payload.ext.later = labeled(terms, { id: 'late.example' });
      payload.meta.advertiserDomains.push('late.example');
      const mine = kept.filter((event) => event.args?.adId === `kept-${count}`);
      // eslint-disable-next-line no-console
      console.log(`TDL-KEPT terms=${terms} ${JSON.stringify({ handed: mine.length, sameObject: mine[0]?.args === payload, holdsLate: JSON.stringify(mine[0]?.args ?? {}).includes('late.example'), holdsLabeled: JSON.stringify(mine[0]?.args ?? {}).includes('labeled.example') })}`);
      expect(mine.length).to.equal(1);
      expect(mine[0].args).to.not.equal(payload);
      expect(JSON.stringify(mine[0].args)).to.not.include('late.example');
      return JSON.stringify(mine[0].args).includes('labeled.example');
    });
  });

  // The generic adapter with a batchSize above 1 keeps events and hands them
  // on later. userId's adUnitEidsHook writes userIdAsEids onto the auction's
  // ad units after the BEFORE_REQUEST_BIDS event is handed over, and the
  // paired bidder's eids hold the labeled one. The batch is read after the
  // auction.
  describe('the generic analytics adapter, batched, with userId writing userIdAsEids after BEFORE_REQUEST_BIDS', function () {
    afterEach(function () {
      adapterManager.getAnalyticsAdapter('generic')?.adapter.disableAnalytics();
    });
    route('analytics:generic', async (terms) => {
      const batches = [];
      adapterManager.enableAnalytics({ provider: 'generic', options: { handler: (batch) => batches.push(batch), batchSize: 50, batchDelay: 100 } });
      // The adapter is handed the events of earlier auctions as it is
      // enabled, which it sends first, so they are let go before this auction.
      await new Promise((resolve) => setTimeout(resolve, 250));
      batches.length = 0;
      await wholeAuction(terms);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(batches.length).to.be.greaterThan(0);
      expect(batches.some((batch) => batch.length > 1)).to.equal(true);
      // The hook wrote the labeled eid onto the auction's own ad units,
      // wherever the check could decide, as tdlRouteA is paired there.
      const auction = auctionManager.getAuctions().find((one) => one.getAuctionId() === auctionManager.getLastAuctionId());
      const real = auction.getAdUnits()[0].bids.find((bid) => bid.bidder === 'tdlRouteA');
      const decided = Object.keys(dictionary.TDL_DICTIONARY).length > 0;
      expect(JSON.stringify(real.userIdAsEids ?? []).includes('labeled.example')).to.equal(decided);
      const tracked = [].concat(...batches);
      const before = tracked.filter((event) => event.eventType === EVENTS.BEFORE_REQUEST_BIDS);
      // eslint-disable-next-line no-console
      console.log(`TDL-BATCH terms=${terms} ${JSON.stringify({ decided, beforeRequestBids: before.length, beforeHoldsUserIdAsEids: JSON.stringify(before).includes('userIdAsEids'), beforeHoldsLabeled: JSON.stringify(before).includes('labeled.example'), batchHoldsLabeled: JSON.stringify(tracked).includes('labeled.example') })}`);
      expect(before.length).to.equal(1);
      // Handed over before the hook ran, the event holds no userIdAsEids in
      // any case.
      expect(JSON.stringify(before)).to.not.include('userIdAsEids');
      return JSON.stringify(tracked).includes('labeled.example');
    }, ['tdlRouteA']);
  });
});
