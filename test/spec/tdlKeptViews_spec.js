import { expect } from 'chai';
import * as dictionary from 'src/tdlDictionary.js';
import * as refererDetection from 'src/refererDetection.js';
import * as events from 'src/events.js';
import { config } from 'src/config.js';
import { EVENTS } from 'src/constants.js';
import { newBidder, processBidderRequests, registerBidder } from 'src/adapters/bidderFactory.js';
import adapterManager from 'src/adapterManager.js';
import { labeledSeen, termsOf } from 'src/tdlDerived.js';
import { bindHooks, bindReads } from 'src/tdlBinding.js';
import { auctionManager } from 'src/auctionManager.js';
import { reportBidClick, userActivation } from 'src/adRendering.js';
import { getHook } from 'src/hook.js';
import { liveViews } from 'src/tdlLiveView.js';
import * as rtdModule from 'modules/rtdModule/index.js';
import 'modules/appnexusBidAdapter.js';

// What a module that keeps what core hands it, and reads it later, is handed
// where the copy of what it is handed would cost far more than a view of it:
// a bidder's bid requests in isBidRequestValid and buildRequests, an RTD
// submodule's auction events and getTargetingData, and a vendor module's hooks
// on what makeBidRequests answers and on processBidderRequests.
//
// This file runs on its own page, and its first tests run before anything
// here reads a labeled element, so no label has been seen on the page while
// they run. Each of those checks that the module is handed what it was
// handed before, core's own object or, for a bidder, core's proxy over it.
// Each test after them hands over data that holds nothing labeled, then
// writes a labeled element into core's object, and checks that it doesn't
// reach what the module kept.

const PUBLISHER = 'publisher.example';
let count = 0;

const plainEid = () => ({ source: 'plain.example', uids: [{ id: 'p', atype: 1 }] });
const labeledEid = (terms) => ({ source: 'labeled.example', uids: [{ id: 'l', atype: 1 }], ext: { tdl: [terms] } });
const holdsLabeled = (value) => JSON.stringify(value).includes('labeled.example');

// Terms of the test's own, listed for the publisher with a receiver that is
// none of the modules here, so none of them is paired for them.
function unpairedTerms(sandbox) {
  const terms = `https://terms.example/views/${++count}.txt`;
  sandbox.replace(dictionary, 'TDL_DICTIONARY', { [terms]: { [PUBLISHER]: ['someone-else'] } });
  const real = refererDetection.getRefererInfo;
  sandbox.stub(refererDetection, 'getRefererInfo').callsFake(() => Object.assign({}, real(), { domain: `www.${PUBLISHER}` }));
  return terms;
}

// A bidder that keeps the bid requests it is handed.
const keptByBidder = {};
const BIDDER = {
  code: 'keptViewsBidder',
  isBidRequestValid: (bid) => {
    keptByBidder.valid = bid;
    return true;
  },
  buildRequests: (bids, request) => {
    keptByBidder.bids = bids;
    keptByBidder.request = request;
    return [];
  },
  interpretResponse: () => [],
};
const bidderRequest = () => ({
  bidderCode: BIDDER.code,
  auctionId: 'auction',
  bidderRequestId: 'request',
  ortb2: { user: { ext: { eids: [plainEid()] } } },
  bids: [{ bidder: BIDDER.code, bidId: 'bid', adUnitCode: 'slot', auctionId: 'auction', params: { placement: 1 }, ortb2: { user: { ext: { eids: [plainEid()] } } } }],
});
function bidderHandOff() {
  const real = bidderRequest();
  newBidder(BIDDER).callBids(real, sinon.stub(), sinon.stub(), sinon.stub(), sinon.stub(), (fn) => fn);
  return real;
}

// An RTD submodule that keeps the auction its handlers are handed.
const keptByRtd = {};
const RTD = {
  name: 'keptViewsRtd',
  init: () => true,
  onAuctionEndEvent: (auction) => {
    keptByRtd.auctionEnd = auction;
  },
  getTargetingData: (codes, cfg, consent, auction) => {
    keptByRtd.targeting = auction;
    return {};
  },
};
function rtdOn() {
  rtdModule.attachRealTimeDataProvider(RTD);
  config.setConfig({ realTimeData: { auctionDelay: 0, dataProviders: [{ name: RTD.name, waitForIt: false }] } });
  rtdModule.init(config);
}
const auction = () => ({ auctionId: 'auction', adUnitCodes: ['slot'], adUnits: [{ code: 'slot', ortb2Imp: { ext: { data: { eids: [plainEid()] } } } }], bidderRequests: [bidderRequest()] });

// A vendor module's hook on what makeBidRequests answers, as the build binds
// it, which keeps the bidder requests it is handed.
function makeBidRequestsHandOff() {
  let kept;
  const hooks = bindHooks({ components: [['rtd', 'keptViewsHooks']] });
  const probe = function (next, requests) {
    kept = requests;
    next(requests);
  };
  hooks(adapterManager.makeBidRequests, 'after', probe, 1000);
  let real;
  try {
    real = adapterManager.makeBidRequests([{ code: 'slot', mediaTypes: { banner: { sizes: [[300, 250]] } }, bids: [{ bidder: 'appnexus', params: { placementId: 1 } }] }], 1, 'auction', 1000, [], { global: { user: { ext: { eids: [plainEid()] } } }, bidder: {} });
  } finally {
    hooks(adapterManager.makeBidRequests, 'getHooks', { hook: probe }).remove();
  }
  return { kept, real };
}

// A vendor module's hook on processBidderRequests, as raveltech's, which
// keeps the bid requests it is handed and wraps the spec's buildRequests. An
// observer after it stops the call there.
function processBidderRequestsHandOff() {
  const handed = {};
  const hooks = bindHooks({ components: [['rtd', 'keptViewsRavel']] });
  const probe = function (next, spec, bids, request, ...rest) {
    handed.bids = bids;
    handed.request = request;
    const build = spec.buildRequests;
    spec.buildRequests = function (...args) {
      return build.apply(this, args);
    };
    next(spec, bids, request, ...rest);
  };
  const observer = function (next, ...args) {
    handed.passed = args;
    next.bail();
  };
  // raveltech finds the hook by its name.
  hooks(getHook('processBidderRequests'), 'before', probe, 1000);
  processBidderRequests.before(observer, 999);
  const real = bidderRequest();
  const spec = Object.assign({}, BIDDER);
  try {
    processBidderRequests(spec, real.bids, real, sinon.stub(), (fn) => fn, {});
  } finally {
    hooks(processBidderRequests, 'getHooks', { hook: probe }).remove();
    processBidderRequests.getHooks({ hook: observer }).remove();
  }
  return { handed, real, spec };
}

// A module's reads as the build binds them, a Prebid.js module that is a
// party, such as bidViewabilityIO, bidClickTracking or instreamTracking.
const reads = bindReads({ components: [['prebid', 'keptViewsReader']] });

// A bidder whose onBidBillable counts what it bills.
const billed = [];
const BILLING = 'keptViewsBilling';
registerBidder({
  code: BILLING,
  isBidRequestValid: () => true,
  buildRequests: () => [],
  interpretResponse: () => [],
  onBidBillable: (bid) => billed.push(bid.adId),
  onBidWon: (bid) => {
    wonCopy = bid;
  },
});
let wonCopy;
const billableBid = () => ({ adId: `billed-${++count}`, bidder: BILLING, bidderCode: BILLING, adUnitCode: 'slot', auctionId: 'auction', mediaType: 'native', native: {}, ortb2: { user: { ext: { eids: [plainEid()] } } } });

// What a module's events.on handler keeps.
function eventHandOff(event, payload) {
  let kept;
  const handler = (args) => {
    kept = args;
  };
  reads.events.on(event, handler);
  try {
    events.emit(event, payload);
  } finally {
    reads.events.off(event, handler);
  }
  return kept;
}

describe('TDL, what a module that keeps what it is handed holds later, where it is handed a view', function () {
  let sandbox;
  beforeEach(function () {
    sandbox = sinon.createSandbox();
  });
  afterEach(function () {
    sandbox.restore();
    rtdModule.detachRealTimeDataProvider(RTD);
    config.resetConfig();
  });

  describe('with no label seen on the page, what it was handed before', function () {
    afterEach(function () {
      expect(labeledSeen()).to.equal(false);
    });

    it('a bidder\'s isBidRequestValid and buildRequests, core\'s proxies over its requests', function () {
      const real = bidderHandOff();
      expect(keptByBidder.valid.ortb2).to.equal(real.bids[0].ortb2);
      expect(keptByBidder.bids[0].ortb2).to.equal(real.bids[0].ortb2);
      expect(keptByBidder.request.ortb2).to.equal(real.ortb2);
    });

    it('an RTD submodule\'s onAuctionEndEvent', function () {
      rtdOn();
      const payload = auction();
      events.emit(EVENTS.AUCTION_END, payload);
      expect(keptByRtd.auctionEnd).to.equal(payload);
    });

    it('an RTD submodule\'s getTargetingData', function () {
      rtdOn();
      const payload = auction();
      rtdModule.getAdUnitTargeting(payload);
      expect(keptByRtd.targeting).to.equal(payload);
    });

    it('a vendor module\'s hook on what makeBidRequests answers', function () {
      const { kept, real } = makeBidRequestsHandOff();
      expect(kept).to.equal(real);
    });

    it('a module\'s events.on handler', function () {
      const bid = billableBid();
      expect(eventHandOff(EVENTS.BID_WON, bid)).to.equal(bid);
    });

    it('a module\'s read of the configuration', function () {
      config.setConfig({ keptViews: { site: { name: 'set' } } });
      expect(reads.config.getConfig('keptViews')).to.equal(config.getConfig('keptViews'));
    });

    it('every handler of an event a module emits, the payload as it is, nested objects too', function () {
      const bid = billableBid();
      const payload = { vendor: 'keptViews', bid, bids: [bid], deep: { list: [{ bid }] } };
      let emitted;
      const handler = (args) => {
        emitted = args;
      };
      events.on(EVENTS.BILLABLE_EVENT, handler);
      try {
        events.emit(EVENTS.BILLABLE_EVENT, payload);
      } finally {
        events.off(EVENTS.BILLABLE_EVENT, handler);
      }
      expect(emitted).to.equal(payload);
      expect(emitted.bid).to.equal(bid);
      expect(emitted.bids[0]).to.equal(bid);
      expect(emitted.deep.list[0].bid).to.equal(bid);
    });

    it('a vendor module\'s hook on processBidderRequests', function () {
      const { handed, real, spec } = processBidderRequestsHandOff();
      expect(handed.bids).to.equal(real.bids);
      expect(handed.request).to.equal(real);
      expect(handed.passed[0]).to.equal(spec);
      expect(spec.buildRequests).to.not.equal(BIDDER.buildRequests);
    });
  });

  describe('once a label has been seen on the page, a view a labeled element written later doesn\'t reach', function () {
    let terms;
    beforeEach(function () {
      terms = unpairedTerms(sandbox);
      termsOf({ tdl: [terms] });
      expect(labeledSeen()).to.equal(true);
    });

    it('a bidder\'s isBidRequestValid and buildRequests', function () {
      const real = bidderHandOff();
      real.bids[0].ortb2.user.ext.eids.push(labeledEid(terms));
      real.ortb2.user.ext.eids.push(labeledEid(terms));
      expect(holdsLabeled(real)).to.equal(true);
      expect(keptByBidder.valid.bidId).to.equal('bid');
      expect(holdsLabeled(keptByBidder.valid)).to.equal(false);
      expect(holdsLabeled(keptByBidder.bids)).to.equal(false);
      expect(holdsLabeled(keptByBidder.request)).to.equal(false);
      expect(keptByBidder.request.bids[0].ortb2.user.ext.eids).to.have.length(1);
    });

    it('an RTD submodule\'s onAuctionEndEvent', function () {
      rtdOn();
      const payload = auction();
      events.emit(EVENTS.AUCTION_END, payload);
      payload.bidderRequests[0].ortb2.user.ext.eids.push(labeledEid(terms));
      expect(keptByRtd.auctionEnd.auctionId).to.equal('auction');
      expect(holdsLabeled(keptByRtd.auctionEnd)).to.equal(false);
    });

    it('an RTD submodule\'s getTargetingData', function () {
      rtdOn();
      const payload = auction();
      rtdModule.getAdUnitTargeting(payload);
      payload.adUnits[0].ortb2Imp.ext.data.eids.push(labeledEid(terms));
      expect(keptByRtd.targeting.adUnits[0].code).to.equal('slot');
      expect(holdsLabeled(keptByRtd.targeting)).to.equal(false);
    });

    it('a vendor module\'s hook on what makeBidRequests answers', function () {
      const { kept, real } = makeBidRequestsHandOff();
      expect(kept).to.have.length(1);
      real[0].ortb2.user.ext.eids.push(labeledEid(terms));
      expect(holdsLabeled(real)).to.equal(true);
      expect(holdsLabeled(kept)).to.equal(false);
    });

    it('a vendor module\'s hook on processBidderRequests, whose write to the spec reaches it', function () {
      const { handed, real, spec } = processBidderRequestsHandOff();
      real.bids[0].ortb2.user.ext.eids.push(labeledEid(terms));
      real.ortb2.user.ext.eids.push(labeledEid(terms));
      expect(handed.bids[0].bidId).to.equal('bid');
      expect(holdsLabeled(handed.bids)).to.equal(false);
      expect(holdsLabeled(handed.request)).to.equal(false);
      expect(handed.passed[0]).to.equal(spec);
      expect(handed.passed[1]).to.equal(real.bids);
      expect(handed.passed[2]).to.equal(real);
      expect(spec.buildRequests).to.not.equal(BIDDER.buildRequests);
    });

    it('a module\'s events.on handler', function () {
      const bid = billableBid();
      const kept = eventHandOff(EVENTS.BID_WON, bid);
      bid.ortb2.user.ext.eids.push(labeledEid(terms));
      expect(kept.adId).to.equal(bid.adId);
      expect(holdsLabeled(bid)).to.equal(true);
      expect(holdsLabeled(kept)).to.equal(false);
    });

    it('a module\'s scoped read of the auction manager', function () {
      const bid = billableBid();
      sandbox.stub(auctionManager, 'getBidsReceived').returns([bid]);
      const [kept] = reads.auctionManager.getBidsReceived();
      bid.ortb2.user.ext.eids.push(labeledEid(terms));
      expect(kept.adId).to.equal(bid.adId);
      expect(holdsLabeled(kept)).to.equal(false);
    });
  });

  // What upstream relies on where a module keeps what it read or was handed,
  // and hands it back to core or writes to it: the view is mapped back to
  // core's object, and a write reaches core's object whenever it is made.
  describe('once a label has been seen on the page, what upstream relies on', function () {
    let terms;
    beforeEach(function () {
      terms = unpairedTerms(sandbox);
      termsOf({ tdl: [terms] });
      billed.length = 0;
    });

    it('triggerBilling bills core\'s bid once, when a module hands back the bid it kept', function () {
      const bid = billableBid();
      const kept = eventHandOff(EVENTS.AD_RENDER_SUCCEEDED, { bid }).bid;
      expect(kept).to.not.equal(bid);
      adapterManager.triggerBilling(bid);
      adapterManager.triggerBilling(kept);
      expect(billed).to.eql([bid.adId]);
    });

    it('triggerBilling bills core\'s bid once, when a bidder hands back the copy its onBidWon was handed', function () {
      const bid = billableBid();
      adapterManager.callBidWonBidder(BILLING, bid, []);
      expect(wonCopy).to.not.equal(bid);
      adapterManager.triggerBilling(wonCopy);
      adapterManager.triggerBilling(bid);
      expect(billed).to.eql([bid.adId]);
    });

    it('a write to what getConfig gave reaches the configuration', function () {
      config.setConfig({ keptViews: { site: { name: 'set' } } });
      const read = reads.config.getConfig('keptViews');
      read.site.name = 'written';
      expect(config.getConfig('keptViews').site.name).to.equal('written');
    });

    it('a write a module makes after its handler returns, from a timer, reaches core\'s object', async function () {
      const bid = billableBid();
      const kept = eventHandOff(EVENTS.BID_WON, bid);
      await new Promise((resolve) => setTimeout(() => {
        kept.written = 'later';
        kept.ortb2.user.ext.eids.push(plainEid());
        resolve();
      }, 0));
      expect(bid.written).to.equal('later');
      expect(bid.ortb2.user.ext.eids).to.have.length(2);
    });

    it('an RTD submodule\'s write to the auction after its handler returns, from a promise, reaches the auction', async function () {
      rtdOn();
      const payload = auction();
      events.emit(EVENTS.AUCTION_END, payload);
      await Promise.resolve().then(() => {
        keptByRtd.auctionEnd.adUnits[0].written = 'later';
      });
      expect(payload.adUnits[0].written).to.equal('later');
    });

    it('a write never replaces an element the module may not have', function () {
      const bid = billableBid();
      bid.ortb2.user.ext.data = labeledEid(terms);
      const kept = eventHandOff(EVENTS.BID_WON, bid);
      expect(kept.ortb2.user.ext.data).to.equal(undefined);
      kept.ortb2.user.ext.data = { mine: true };
      kept.ortb2.user.ext.eids = kept.ortb2.user.ext.eids.concat([plainEid()]);
      expect(holdsLabeled(bid.ortb2.user.ext.data)).to.equal(true);
      expect(bid.ortb2.user.ext.eids).to.have.length(2);
    });

    it('reportBidClick reports core\'s bid once, when a module hands back the bid it kept', function () {
      config.setConfig({ bidClickTracking: { enabled: true } });
      sandbox.stub(userActivation, 'hasBeenActive').returns(true);
      const bid = billableBid();
      const kept = eventHandOff(EVENTS.AD_RENDER_SUCCEEDED, { bid }).bid;
      expect(reportBidClick(kept, 'nativeClick')).to.equal(true);
      expect(reportBidClick(bid, 'nativeClick')).to.equal(false);
    });

    it('emit hands every handler core\'s bid, when a module emits a payload of its own holding the bid it kept', function () {
      const bid = billableBid();
      const kept = eventHandOff(EVENTS.BID_WON, bid);
      const payload = { vendor: 'keptViews', bid: kept, bids: [kept] };
      let emitted;
      const handler = (args) => {
        emitted = args;
      };
      events.on(EVENTS.BILLABLE_EVENT, handler);
      try {
        events.emit(EVENTS.BILLABLE_EVENT, payload);
      } finally {
        events.off(EVENTS.BILLABLE_EVENT, handler);
      }
      expect(emitted.bid).to.equal(bid);
      expect(emitted.bids[0]).to.equal(bid);
      expect(emitted.vendor).to.equal('keptViews');
      expect(payload.bid).to.equal(kept);
      expect(payload.bids[0]).to.equal(kept);
    });

    it('addWinningBid adds core\'s bid, and emit hands every handler core\'s bid, when a module hands back the bid it kept', function () {
      const auctionId = `kept-views-${++count}`;
      const created = auctionManager.createAuction({ adUnits: [], adUnitCodes: [], auctionId, ortb2Fragments: { global: {}, bidder: {} } });
      const bid = Object.assign(billableBid(), { auctionId, deferBilling: true });
      const kept = eventHandOff(EVENTS.BID_RESPONSE, bid);
      auctionManager.addWinningBid(kept);
      expect(created.getWinningBids()[0]).to.equal(bid);
      let emitted;
      const handler = (args) => {
        emitted = args;
      };
      events.on(EVENTS.BID_WON, handler);
      try {
        events.emit(EVENTS.BID_WON, kept);
      } finally {
        events.off(EVENTS.BID_WON, handler);
      }
      expect(emitted).to.equal(bid);
    });
  });
});

// What encypher's startAuction hook does through its view: it spreads each ad
// unit, its ortb2Imp and ext, writes the new list and reads it back. The read
// back is a view of what the module wrote, not that list, so nothing labeled
// that the spread left out, or that core writes later, reaches what it kept.
describe('TDL, a list a module wrote through its view and reads back', function () {
  const TERMS = ['https://terms.example/enc-guarantee.txt'];
  function setup() {
    const core = { adUnits: [{ code: 'a', ortb2Imp: { ext: { gpid: 'g', lab: { tdl: TERMS, v: 'direct' }, data: { seg: [1], labeled: { tdl: TERMS, v: 'nested' } } } } }] };
    const view = liveViews(() => false).viewOf(core);
    const mapped = view.adUnits.map((unit) => {
      const made = { ...unit };
      made.ortb2Imp = { ...unit.ortb2Imp };
      made.ortb2Imp.ext = { ...unit.ortb2Imp.ext };
      return made;
    });
    view.adUnits = mapped;
    return { core, mapped, kept: view.adUnits };
  }

  it('is not the list the module wrote', function () {
    const { mapped, kept } = setup();
    expect(kept).to.not.equal(mapped);
  });

  it('leaves out a labeled element the spread left out', function () {
    expect(setup().kept[0].ortb2Imp.ext.lab).to.equal(undefined);
  });

  it('leaves out a labeled element inside a nested object', function () {
    expect(setup().kept[0].ortb2Imp.ext.data.labeled).to.equal(undefined);
  });

  it('leaves out a labeled element core writes later', function () {
    const { core, kept } = setup();
    core.adUnits[0].ortb2Imp.ext.later = { tdl: TERMS, v: 'later' };
    expect(kept[0].ortb2Imp.ext.later).to.equal(undefined);
  });

  it('leaves the labeled elements in core\'s object', function () {
    const { core } = setup();
    expect(core.adUnits[0].ortb2Imp.ext.lab.v).to.equal('direct');
    expect(core.adUnits[0].ortb2Imp.ext.data.labeled.v).to.equal('nested');
  });
});
