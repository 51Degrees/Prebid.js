import { expect } from 'chai';
import * as dictionary from 'src/tdlDictionary.js';
import * as refererDetection from 'src/refererDetection.js';
import * as events from 'src/events.js';
import { config } from 'src/config.js';
import { EVENTS } from 'src/constants.js';
import { auctionManager } from 'src/auctionManager.js';
import { getGlobal } from 'src/prebidGlobal.js';
import { startAuction } from 'src/prebid.js';
import { registerBidder } from 'src/adapters/bidderFactory.js';
import adapterManager from 'src/adapterManager.js';
import { executeRenderer } from 'src/Renderer.js';
import { targeting } from 'src/targeting.js';
import { bindHooks } from 'src/tdlBinding.js';
import { coreObjectOf, isLiveView } from 'src/tdlLiveView.js';
import * as rtdModule from 'modules/rtdModule/index.js';
import { init as initUserIds, setSubmoduleRegistry } from 'modules/userId/index.js';

// What a module that keeps what core hands it, and reads it later, is handed,
// from the moment the page loads. One class of hand-off at a time: a bidder's callbacks, a renderer, an RTD submodule's
// handlers of a bid and its getBidRequestData, a user ID submodule, a vendor
// module's hook on a core function and an ad server's targeting.
//
// The first tests run on a page with no label, and each checks that the
// module is handed its live view of core's object, not the object itself.
// Each test after them hands over data that holds nothing labeled, then
// writes a labeled element into core's object, and checks that it doesn't
// reach what the module kept. The last check that a
// write the module makes from a timer, after the call returns, reaches core's
// object, as without the rule.

const PUBLISHER = 'publisher.example';
let count = 0;

const plainEid = () => ({ source: 'plain.example', uids: [{ id: 'p', atype: 1 }] });
const labeledEid = (terms) => ({ source: 'labeled.example', uids: [{ id: 'l', atype: 1 }], ext: { tdl: [terms] } });
const holdsLabeled = (value) => JSON.stringify(value).includes('labeled.example');

// What a module is handed in place of core's object: its live view of it.
function expectLiveViewOf(handed, real) {
  expect(isLiveView(handed)).to.equal(true);
  expect(coreObjectOf(handed)).to.equal(real);
}

// Terms of the test's own, listed for the publisher with a receiver that is
// none of the modules here, so none of them is paired for them.
function unpairedTerms(sandbox) {
  const terms = `https://terms.example/kept/${++count}.txt`;
  sandbox.replace(dictionary, 'TDL_DICTIONARY', { [terms]: { [PUBLISHER]: ['someone-else'] } });
  const real = refererDetection.getRefererInfo;
  sandbox.stub(refererDetection, 'getRefererInfo').callsFake(() => Object.assign({}, real(), { domain: `www.${PUBLISHER}` }));
  return terms;
}

// A bidder that keeps what its callbacks are handed.
const keptByCallbacks = {};
const CALLBACKS = 'keptCallbacks';
const bidderRequest = () => ({
  bidderCode: CALLBACKS,
  auctionId: 'auction',
  bidderRequestId: 'request',
  ortb2: { user: { ext: { eids: [plainEid()] } } },
  bids: [{ bidder: CALLBACKS, bidId: 'bid', adUnitCode: 'slot', auctionId: 'auction', params: { placement: 1 } }],
});
registerBidder({
  code: CALLBACKS,
  isBidRequestValid: () => true,
  buildRequests: () => [],
  interpretResponse: () => [],
  onBidWon: (bid) => {
    keptByCallbacks.won = bid;
  },
  onDataDeletionRequest: (requests) => {
    keptByCallbacks.deletion = requests;
  },
});
const wonBid = () => ({ adId: 'won', bidder: CALLBACKS, bidderCode: CALLBACKS, adUnitCode: 'slot', cpm: 1, meta: { advertiserDomains: ['plain.example'] }, ortb2: { user: { ext: { eids: [plainEid()] } } } });

// A renderer the publisher set, which keeps the bid it renders.
let keptByRenderer = null;
const publisherRenderer = () => ({ config: {}, render: (bid) => { keptByRenderer = bid; } });

// An RTD submodule that keeps what each of its handlers is handed.
const keptByRtd = {};
const RTD = {
  name: 'keptRtd',
  init: () => true,
  onBidResponseEvent: (bid) => {
    keptByRtd.bidResponse = bid;
  },
  getBidRequestData: (request, done) => {
    keptByRtd.adUnits = request.adUnits;
    done();
  },
};
function rtdOn() {
  rtdModule.attachRealTimeDataProvider(RTD);
  config.setConfig({ realTimeData: { auctionDelay: 0, dataProviders: [{ name: RTD.name, waitForIt: false }] } });
  rtdModule.init(config);
}
const rtdRequest = () => ({ adUnits: [{ code: 'slot', ortb2Imp: { ext: { data: { eids: [plainEid()] } } }, bids: [] }], ortb2Fragments: { global: {}, bidder: {} } });

// A user ID submodule that keeps the configuration getId is handed.
const keptByIds = {};
const idSubmodule = (name) => ({
  name,
  getId: (cfg) => {
    keptByIds[name] = cfg;
    return { id: 'id' };
  },
  decode: (value) => ({ [name]: value }),
});
async function idsHandOff(name) {
  initUserIds(config);
  setSubmoduleRegistry([idSubmodule(name)]);
  config.setConfig({ userSync: { userIds: [{ name, params: { eids: [plainEid()] } }] } });
  await getGlobal().getUserIdsAsync();
  return config.getConfig('userSync').userIds[0];
}

// A vendor module's hook on startAuction, as the build binds it, which keeps
// the options it is handed. An observer after it stops the call there.
function hookHandOff(options) {
  let kept;
  const hooks = bindHooks({ components: [['rtd', 'keptHooks']] });
  const probe = function (next, received) {
    kept = received;
    next(received);
  };
  const observer = function (next) {
    next.bail();
  };
  hooks(startAuction, 'before', probe, 1000);
  startAuction.before(observer, 999);
  try {
    startAuction(options);
  } finally {
    hooks(startAuction, 'getHooks', { hook: probe }).remove();
    startAuction.getHooks({ hook: observer }).remove();
  }
  return kept;
}

// AST, which keeps the keywords it is set.
let keptByAst = [];
function astHandOff(sandbox, computed) {
  keptByAst = [];
  window.apntag = {
    getTag: () => ({ keywords: {} }),
    modifyTag: () => {},
    setKeywords: (id, words) => keptByAst.push(words),
  };
  sandbox.stub(targeting, 'getAllTargeting').returns(computed);
  targeting.setTargetingForAst('slot');
  return keptByAst.find((words) => words.HB_LIST != null)?.HB_LIST;
}

describe('TDL, what a module that keeps what it is handed holds later', function () {
  let sandbox;
  beforeEach(function () {
    sandbox = sinon.createSandbox();
  });
  afterEach(function () {
    sandbox.restore();
    rtdModule.detachRealTimeDataProvider(RTD);
    config.resetConfig();
    delete window.apntag;
  });

  describe('on a page with no label, the module\'s live view of core\'s object', function () {
    it('a bidder\'s onBidWon', function () {
      const bid = wonBid();
      adapterManager.callBidWonBidder(CALLBACKS, bid, []);
      expectLiveViewOf(keptByCallbacks.won, bid);
    });

    it('a bidder\'s onDataDeletionRequest', function () {
      const real = bidderRequest();
      sandbox.stub(auctionManager, 'getBidsRequested').returns([real]);
      adapterManager.callDataDeletionRequest();
      expectLiveViewOf(keptByCallbacks.deletion[0], real);
    });

    it('a renderer', async function () {
      const bid = wonBid();
      await executeRenderer(publisherRenderer(), bid);
      expectLiveViewOf(keptByRenderer, bid);
    });

    it('an RTD submodule\'s onBidResponseEvent', function () {
      rtdOn();
      const bid = wonBid();
      events.emit(EVENTS.BID_RESPONSE, bid);
      expectLiveViewOf(keptByRtd.bidResponse, bid);
    });

    it('an RTD submodule\'s getBidRequestData', async function () {
      rtdOn();
      const request = rtdRequest();
      await new Promise((resolve) => rtdModule.setBidRequestsData(resolve, request));
      expectLiveViewOf(keptByRtd.adUnits, request.adUnits);
    });

    it('a user ID submodule\'s getId', async function () {
      const stored = await idsHandOff('keptIdsBefore');
      expectLiveViewOf(keptByIds.keptIdsBefore.params, stored.params);
    });

    it('a vendor module\'s hook on a core function', function () {
      const options = { adUnits: [], ortb2Fragments: { global: { user: { ext: { eids: [plainEid()] } } }, bidder: {} } };
      expectLiveViewOf(hookHandOff(options), options);
    });

    it('an ad server\'s targeting, AST', function () {
      const list = ['a'];
      expectLiveViewOf(astHandOff(sandbox, { slot: { hb_bidder: 'keptBidder', hb_list: list } }), list);
    });
  });

  describe('what a labeled element written later doesn\'t reach', function () {
    let terms;
    beforeEach(function () {
      terms = unpairedTerms(sandbox);
    });

    it('a bidder\'s onBidWon', function () {
      const bid = wonBid();
      adapterManager.callBidWonBidder(CALLBACKS, bid, []);
      bid.ortb2.user.ext.eids.push(labeledEid(terms));
      expect(holdsLabeled(bid)).to.equal(true);
      expect(keptByCallbacks.won.adId).to.equal('won');
      expect(holdsLabeled(keptByCallbacks.won)).to.equal(false);
    });

    it('a bidder\'s onDataDeletionRequest', function () {
      const real = bidderRequest();
      sandbox.stub(auctionManager, 'getBidsRequested').returns([real]);
      adapterManager.callDataDeletionRequest();
      real.ortb2.user.ext.eids.push(labeledEid(terms));
      expect(keptByCallbacks.deletion[0].bidderRequestId).to.equal('request');
      expect(holdsLabeled(keptByCallbacks.deletion)).to.equal(false);
    });

    it('a renderer', async function () {
      const bid = wonBid();
      await executeRenderer(publisherRenderer(), bid);
      bid.ortb2.user.ext.eids.push(labeledEid(terms));
      expect(keptByRenderer.adId).to.equal('won');
      expect(holdsLabeled(keptByRenderer)).to.equal(false);
    });

    it('a renderer\'s write, taken back once as the call returns and again once the render has run', async function () {
      const bid = wonBid();
      await executeRenderer({ config: {}, render: (handed) => { handed.meta.advertiserDomains.push('renderer.example'); } }, bid);
      expect(bid.meta.advertiserDomains).to.eql(['plain.example', 'renderer.example']);
    });

    it('an RTD submodule\'s onBidResponseEvent', function () {
      rtdOn();
      const bid = wonBid();
      events.emit(EVENTS.BID_RESPONSE, bid);
      bid.ortb2.user.ext.eids.push(labeledEid(terms));
      expect(keptByRtd.bidResponse.adId).to.equal('won');
      expect(holdsLabeled(keptByRtd.bidResponse)).to.equal(false);
    });

    it('an RTD submodule\'s getBidRequestData', async function () {
      rtdOn();
      const request = rtdRequest();
      await new Promise((resolve) => rtdModule.setBidRequestsData(resolve, request));
      request.adUnits[0].ortb2Imp.ext.data.eids.push(labeledEid(terms));
      expect(keptByRtd.adUnits[0].code).to.equal('slot');
      expect(holdsLabeled(keptByRtd.adUnits)).to.equal(false);
    });

    it('a user ID submodule\'s getId', async function () {
      const stored = await idsHandOff('keptIdsAfter');
      stored.params.eids.push(labeledEid(terms));
      expect(keptByIds.keptIdsAfter.params.eids).to.have.length(1);
      expect(holdsLabeled(keptByIds.keptIdsAfter)).to.equal(false);
    });

    it('a vendor module\'s hook on a core function', function () {
      const options = { adUnits: [], ortb2Fragments: { global: { user: { ext: { eids: [plainEid()] } } }, bidder: {} } };
      const kept = hookHandOff(options);
      options.ortb2Fragments.global.user.ext.eids.push(labeledEid(terms));
      expect(kept.ortb2Fragments.global.user.ext.eids).to.have.length(1);
      expect(holdsLabeled(kept)).to.equal(false);
    });

    it('an ad server\'s targeting, AST', function () {
      const list = ['a'];
      const kept = astHandOff(sandbox, { slot: { hb_bidder: 'keptBidder', hb_list: list } });
      list.push(labeledEid(terms));
      expect(kept).to.eql(['a']);
      expect(holdsLabeled(kept)).to.equal(false);
    });
  });

  describe('a write the module makes after the call returns reaches core\'s object', function () {
    const later = (fn) => new Promise((resolve) => setTimeout(() => { fn(); resolve(); }, 0));
    beforeEach(function () {
      unpairedTerms(sandbox);
    });

    it('a bidder\'s onBidWon', async function () {
      const bid = wonBid();
      adapterManager.callBidWonBidder(CALLBACKS, bid, []);
      await later(() => { keptByCallbacks.won.meta.later = true; });
      expect(bid.meta.later).to.equal(true);
    });

    it('a renderer', async function () {
      const bid = wonBid();
      await executeRenderer(publisherRenderer(), bid);
      await later(() => { keptByRenderer.meta.later = true; });
      expect(bid.meta.later).to.equal(true);
    });

    it('an RTD submodule\'s onBidResponseEvent', async function () {
      rtdOn();
      const bid = wonBid();
      events.emit(EVENTS.BID_RESPONSE, bid);
      await later(() => { keptByRtd.bidResponse.meta.later = true; });
      expect(bid.meta.later).to.equal(true);
    });

    it('an RTD submodule\'s getBidRequestData, after its callback', async function () {
      rtdOn();
      const request = rtdRequest();
      await new Promise((resolve) => rtdModule.setBidRequestsData(resolve, request));
      await later(() => { keptByRtd.adUnits[0].ortb2Imp.ext.data.later = true; });
      expect(request.adUnits[0].ortb2Imp.ext.data.later).to.equal(true);
    });

    it('a user ID submodule\'s getId', async function () {
      const stored = await idsHandOff('keptIdsLater');
      await later(() => { keptByIds.keptIdsLater.params.later = true; });
      expect(stored.params.later).to.equal(true);
    });

    it('a vendor module\'s hook on a core function', async function () {
      const options = { adUnits: [], ortb2Fragments: { global: { site: {} }, bidder: {} } };
      const kept = hookHandOff(options);
      await later(() => { kept.ortb2Fragments.global.site.later = true; });
      expect(options.ortb2Fragments.global.site.later).to.equal(true);
    });
  });
});
