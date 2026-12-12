import { expect } from 'chai';
import * as events from 'src/events.js';
import { clearEvents } from 'src/events.js';
import { EVENTS } from 'src/constants.js';
import { auctionManager } from 'src/auctionManager.js';
import { config } from 'src/config.js';
import { targeting } from 'src/targeting.js';
import { getGlobal } from 'src/prebidGlobal.js';
import { tdlControl, tdlControlFactory } from 'src/tdlControl.js';
import { tdlScope } from 'src/tdlScope.js';
import adapterManager from 'src/adapterManager.js';
import { registerBidder } from 'src/adapters/bidderFactory.js';
import {
  MODULE_TYPE_ANALYTICS,
  MODULE_TYPE_BIDDER,
  MODULE_TYPE_PREBID,
  MODULE_TYPE_RTD,
  MODULE_TYPE_UID,
} from 'src/activities/modules.js';

const TERMS = 'https://m4ow.uk/mtm/2.txt';
const OTHER_TERMS = 'https://terms.example/other/1.txt';

const DICTIONARY = {
  [TERMS]: {
    'publisher.example': ['analytics:paired', 'rtd:paired', 'userId:paired', 'pairedBidder', 'tdlAlias'],
  },
  [OTHER_TERMS]: { 'publisher.example': ['analytics:paired'] },
};

const entry = (id, tdl) => ({ source: '51d.es', uids: [{ id, atype: 1 }], ...(tdl ? { ext: { tdl } } : {}) });
const ids = (eids) => eids.map((eid) => eid.uids[0].id);

// Shared request data as a bidder request holds it, with one eid that names
// terms where `labeled` is set.
function bidderRequest(bidder, labeled = true) {
  return {
    bidderCode: bidder,
    auctionId: 'auction',
    ortb2: {
      site: { page: 'https://publisher.example/' },
      user: { eids: [entry('open')].concat(labeled ? [entry('closed', [TERMS])] : []) },
    },
    bids: [{ bidder, bidId: `${bidder}-1`, adUnitCode: 'slot', params: { id: 1 } }],
  };
}

const eidsOf = (request) => ids(request.ortb2.user.eids);

// Counts the lists and objects of a version that are not the data's own.
function copiesIn(version, data, seen = new Set()) {
  if (version == null || typeof version !== 'object' || seen.has(version)) {
    return 0;
  }
  seen.add(version);
  if (version === data) {
    return 0;
  }
  let count = 1;
  Object.keys(version).forEach((key) => {
    count += copiesIn(version[key], data == null ? undefined : data[key], seen);
  });
  return count;
}

describe('tdlScope', function() {
  let sandbox;

  beforeEach(function() {
    sandbox = sinon.createSandbox();
    const rule = tdlControlFactory({
      dictionary: DICTIONARY,
      pageDomain: () => 'www.publisher.example',
      deny: () => ({}),
      hostsForBidder: () => [],
    });
    sandbox.stub(tdlControl, 'versionFor').callsFake(rule.versionFor);
    clearEvents();
  });

  afterEach(function() {
    sandbox.restore();
    clearEvents();
  });

  describe('versionFor', function() {
    it('is what versionOf of a scope asks, for a hand-off', function() {
      const data = bidderRequest('any');
      expect(eidsOf(tdlScope(MODULE_TYPE_ANALYTICS, 'other').versionOf(data))).to.deep.equal(['open']);
      sinon.assert.calledOnceWithExactly(tdlControl.versionFor, MODULE_TYPE_ANALYTICS, 'other', data);
    });

    it('is what every scoped read asks', function() {
      const data = bidderRequest('any');
      sandbox.stub(auctionManager, 'findBidByAdId').returns(data);
      tdlScope(MODULE_TYPE_ANALYTICS, 'other').auctionManager.findBidByAdId('1');
      sinon.assert.calledOnceWithExactly(tdlControl.versionFor, MODULE_TYPE_ANALYTICS, 'other', data);
    });
  });

  describe('receiver keys', function() {
    const S2S = 's2s';
    let data;
    const read = (type, name) => tdlScope(type, name).auctionManager.findBidByAdId('1');

    beforeEach(function() {
      data = bidderRequest('any');
      sandbox.stub(auctionManager, 'findBidByAdId').callsFake(() => data);
      const rule = tdlControlFactory({
        dictionary: {
          [TERMS]: {
            'publisher.example': [
              'keyBidder',
              's2s:pbs.example',
              'analytics:keyAnalytics',
              'rtd:keyRtd',
              'userId:keyId',
              'prebid:keyModule',
            ],
          },
        },
        pageDomain: () => 'www.publisher.example',
        deny: () => ({}),
        hostsForBidder: () => [],
      });
      tdlControl.versionFor.callsFake(rule.versionFor);
    });

    it('asks for each receiver under its type and name', function() {
      [
        [MODULE_TYPE_BIDDER, 'keyBidder'],
        [S2S, 'pbs.example'],
        [MODULE_TYPE_ANALYTICS, 'keyAnalytics'],
        [MODULE_TYPE_RTD, 'keyRtd'],
        [MODULE_TYPE_UID, 'keyId'],
        [MODULE_TYPE_PREBID, 'keyModule'],
      ].forEach(([type, name]) => {
        tdlControl.versionFor.resetHistory();
        read(type, name);
        sinon.assert.calledOnceWithExactly(tdlControl.versionFor, type, name, data);
      });
    });

    it('pairs a Prebid Server host under s2s and its host', function() {
      expect(read(S2S, 'pbs.example')).to.equal(data);
      expect(eidsOf(read(S2S, 'other.example'))).to.deep.equal(['open']);
    });

    it('pairs analytics, RTD, user ID and Prebid.js modules under their type and name', function() {
      expect(read(MODULE_TYPE_ANALYTICS, 'keyAnalytics')).to.equal(data);
      expect(read(MODULE_TYPE_RTD, 'keyRtd')).to.equal(data);
      expect(read(MODULE_TYPE_UID, 'keyId')).to.equal(data);
      expect(read(MODULE_TYPE_PREBID, 'keyModule')).to.equal(data);
    });

    it('keeps a name apart under each type', function() {
      expect(eidsOf(read(MODULE_TYPE_RTD, 'keyAnalytics'))).to.deep.equal(['open']);
      expect(eidsOf(read(MODULE_TYPE_ANALYTICS, 'keyRtd'))).to.deep.equal(['open']);
      expect(eidsOf(read(MODULE_TYPE_PREBID, 'keyId'))).to.deep.equal(['open']);
      expect(eidsOf(read(MODULE_TYPE_UID, 'keyModule'))).to.deep.equal(['open']);
      expect(eidsOf(read(MODULE_TYPE_ANALYTICS, 'keyBidder'))).to.deep.equal(['open']);
    });
  });

  describe('a read', function() {
    let data;
    const read = (type, name) => tdlScope(type, name).auctionManager.findBidByAdId('1');

    beforeEach(function() {
      data = bidderRequest('any');
      sandbox.stub(auctionManager, 'findBidByAdId').callsFake(() => data);
    });

    it('gives data with no terms as it is, with no copy', function() {
      data = bidderRequest('any', false);
      const before = JSON.stringify(data);
      expect(read(MODULE_TYPE_ANALYTICS, 'other')).to.equal(data);
      expect(read(MODULE_TYPE_RTD, 'paired')).to.equal(data);
      expect(read(MODULE_TYPE_BIDDER, 'any')).to.equal(data);
      expect(JSON.stringify(data)).to.equal(before);
    });

    it('gives a paired receiver the data itself and an unpaired one its own version', function() {
      const before = JSON.stringify(data);
      expect(read(MODULE_TYPE_RTD, 'paired')).to.equal(data);
      const version = read(MODULE_TYPE_RTD, 'other');
      expect(eidsOf(version)).to.deep.equal(['open']);
      expect(version.ortb2.site).to.equal(data.ortb2.site);
      expect(version.bids).to.equal(data.bids);
      expect(copiesIn(version, data)).to.equal(4);
      expect(JSON.stringify(data)).to.equal(before);
    });

    it('keeps receivers apart where they may have different terms', function() {
      data = { eids: [entry('open'), entry('one', [TERMS]), entry('both', [TERMS, OTHER_TERMS])] };
      expect(ids(read(MODULE_TYPE_ANALYTICS, 'paired').eids)).to.deep.equal(['open', 'one', 'both']);
      expect(ids(read(MODULE_TYPE_RTD, 'paired').eids)).to.deep.equal(['open', 'one']);
      expect(ids(read(MODULE_TYPE_UID, 'paired').eids)).to.deep.equal(['open', 'one']);
      expect(ids(read(MODULE_TYPE_RTD, 'other').eids)).to.deep.equal(['open']);
    });

    it('takes a bidder under its bidder code', function() {
      expect(read(MODULE_TYPE_BIDDER, 'pairedBidder')).to.equal(data);
      expect(eidsOf(read(MODULE_TYPE_BIDDER, 'paired'))).to.deep.equal(['open']);
    });

    it('gives nothing where the data is itself an element the receiver may not have', function() {
      data = entry('closed', [TERMS]);
      expect(read(MODULE_TYPE_RTD, 'other')).to.equal(undefined);
      expect(read(MODULE_TYPE_RTD, 'paired')).to.equal(data);
    });

    describe('of data another module changes while it is handed out', function() {
      it('withholds an element added where nothing named terms before', function() {
        data = bidderRequest('any', false);
        expect(read(MODULE_TYPE_RTD, 'other')).to.equal(data);
        read(MODULE_TYPE_RTD, 'paired').ortb2.user.eids.push(entry('added', [TERMS]));
        expect(eidsOf(read(MODULE_TYPE_RTD, 'other'))).to.deep.equal(['open']);
      });

      it('withholds an element added beside one already withheld', function() {
        read(MODULE_TYPE_RTD, 'other');
        read(MODULE_TYPE_RTD, 'paired').ortb2.user.eids.push(entry('added', [TERMS]));
        expect(eidsOf(read(MODULE_TYPE_ANALYTICS, 'other'))).to.deep.equal(['open']);
      });

      it('withholds an element added under other terms', function() {
        read(MODULE_TYPE_RTD, 'paired');
        read(MODULE_TYPE_ANALYTICS, 'paired').ortb2.user.eids.push(entry('other terms', [OTHER_TERMS]));
        expect(eidsOf(read(MODULE_TYPE_RTD, 'paired'))).to.deep.equal(['open', 'closed']);
      });

      it('withholds an element moved into a part every version shares', function() {
        const first = read(MODULE_TYPE_RTD, 'other');
        expect(first.bids).to.equal(data.bids);
        const paired = read(MODULE_TYPE_RTD, 'paired');
        paired.bids[0].params.eid = paired.ortb2.user.eids[1];
        const second = read(MODULE_TYPE_RTD, 'other');
        expect(second.bids[0].params).to.deep.equal({ id: 1 });
        expect(eidsOf(second)).to.deep.equal(['open']);
      });

      it('withholds a part holding an element linked where a read had already been', function() {
        data.ortb2.site.ext = {};
        read(MODULE_TYPE_RTD, 'other');
        const paired = read(MODULE_TYPE_RTD, 'paired');
        paired.ortb2.site.ext.user = paired.ortb2.user;
        const second = read(MODULE_TYPE_RTD, 'other');
        expect(ids(second.ortb2.site.ext.user.eids)).to.deep.equal(['open']);
      });

      it('withholds an element named terms after a version was given', function() {
        read(MODULE_TYPE_RTD, 'other');
        read(MODULE_TYPE_RTD, 'paired').ortb2.user.eids[0].ext = { tdl: [TERMS] };
        expect(eidsOf(read(MODULE_TYPE_RTD, 'other'))).to.deep.equal([]);
      });

      it('gives what a module adds that names no terms', function() {
        read(MODULE_TYPE_RTD, 'other');
        read(MODULE_TYPE_RTD, 'paired').ortb2.user.eids.push(entry('plain'));
        expect(eidsOf(read(MODULE_TYPE_RTD, 'other'))).to.deep.equal(['open', 'plain']);
      });
    });
  });

  describe('auctionManager reads', function() {
    let requests, auction;

    beforeEach(function() {
      requests = [bidderRequest('a'), bidderRequest('b')];
      auction = {
        getAuctionId: () => 'auction',
        getBidRequests: () => requests,
        getAdUnits: () => [{ code: 'slot', ortb2Imp: { ext: { data: { segment: 's', tdl: [TERMS] } } } }],
        getBidsReceived: () => [{ adId: '1', userIdAsEids: [entry('closed', [TERMS])] }],
      };
      sandbox.stub(auctionManager, 'getBidsRequested').callsFake(() => requests.slice());
      sandbox.stub(auctionManager, 'getBidsReceived').callsFake(() => auction.getBidsReceived());
      sandbox.stub(auctionManager, 'getAdUnits').callsFake(() => auction.getAdUnits());
      sandbox.stub(auctionManager, 'getAuctions').callsFake(() => [auction]);
      sandbox.stub(auctionManager.index, 'getAuction').callsFake(() => auction);
      sandbox.stub(auctionManager.index, 'getBidderRequest').callsFake(() => requests[0]);
    });

    it('gives an auction with no way to core\'s auction', function() {
      const scoped = tdlScope(MODULE_TYPE_ANALYTICS, 'other').auctionManager.getAuctions()[0];
      expect(eidsOf(scoped.getBidRequests()[0])).to.deep.equal(['open']);
      expect(Object.getPrototypeOf(scoped)).to.equal(null);
      expect(scoped.getAuctionId()).to.equal('auction');
      expect(scoped.getBidsReceived).to.be.a('function');
      expect(scoped.callBids).to.equal(undefined);
    });

    it('gives a paired module the shared data, with no copy', function() {
      const reads = tdlScope(MODULE_TYPE_ANALYTICS, 'paired');
      const got = reads.auctionManager.getBidsRequested();
      got.forEach((request, i) => expect(request).to.equal(requests[i]));
      expect(reads.auctionManager.index.getBidderRequest({})).to.equal(requests[0]);
      expect(reads.auctionManager.getAuctions()[0].getBidRequests()).to.equal(requests);
    });

    it('gives an unpaired module its version of every read', function() {
      const reads = tdlScope(MODULE_TYPE_ANALYTICS, 'other');
      expect(reads.auctionManager.getBidsRequested().map(eidsOf)).to.deep.equal([['open'], ['open']]);
      expect(eidsOf(reads.auctionManager.index.getBidderRequest({}))).to.deep.equal(['open']);
      expect(reads.auctionManager.getAdUnits()[0].ortb2Imp.ext).to.deep.equal({});
      expect(reads.auctionManager.getBidsReceived()[0].userIdAsEids).to.deep.equal([]);
      const scoped = reads.auctionManager.index.getAuction({ auctionId: 'auction' });
      expect(scoped.getAuctionId()).to.equal('auction');
      expect(scoped.getBidRequests().map(eidsOf)).to.deep.equal([['open'], ['open']]);
      expect(reads.auctionManager.getAuctions()[0].getBidRequests().map(eidsOf)).to.deep.equal([['open'], ['open']]);
      expect(eidsOf(requests[0])).to.deep.equal(['open', 'closed']);
    });

    it('gives the first party data of the index in the module\'s version', function() {
      sandbox.stub(auctionManager.index, 'getOrtb2').callsFake(() => requests[0].ortb2);
      expect(ids(tdlScope(MODULE_TYPE_BIDDER, 'other').auctionManager.index.getOrtb2({}).user.eids)).to.deep.equal(['open']);
      expect(tdlScope(MODULE_TYPE_BIDDER, 'pairedBidder').auctionManager.index.getOrtb2({})).to.equal(requests[0].ortb2);
    });

    it('gives a list with no terms as it is', function() {
      requests = [bidderRequest('a', false)];
      const list = tdlScope(MODULE_TYPE_RTD, 'other').auctionManager.getAuctions()[0].getBidRequests();
      expect(list).to.equal(requests);
    });

    it('takes the module name when the read is made', function() {
      let code = 'other';
      const reads = tdlScope(MODULE_TYPE_ANALYTICS, () => code);
      expect(eidsOf(reads.auctionManager.getBidsRequested()[0])).to.deep.equal(['open']);
      code = 'paired';
      expect(reads.auctionManager.getBidsRequested()[0]).to.equal(requests[0]);
    });
  });

  describe('user ID reads', function() {
    const methods = ['getUserIds', 'getUserIdsAsEids', 'getUserIdsAsEidBySource', 'getUserIdsAsync'];
    let saved, eids;

    beforeEach(function() {
      saved = {};
      methods.forEach((method) => { saved[method] = getGlobal()[method]; });
      eids = [entry('open'), entry('closed', [TERMS])];
      getGlobal().getUserIds = () => ({ open: 'open', labeled: { id: 'closed', tdl: [TERMS] } });
      getGlobal().getUserIdsAsEids = () => eids;
      getGlobal().getUserIdsAsEidBySource = () => eids[1];
      getGlobal().getUserIdsAsync = () => Promise.resolve(getGlobal().getUserIds());
    });

    afterEach(function() {
      methods.forEach((method) => {
        if (saved[method] === undefined) {
          delete getGlobal()[method];
        } else {
          getGlobal()[method] = saved[method];
        }
      });
    });

    it('gives an unpaired module its version', function() {
      const reads = tdlScope(MODULE_TYPE_RTD, 'other');
      expect(ids(reads.pbjs.getUserIdsAsEids())).to.deep.equal(['open']);
      expect(reads.pbjs.getUserIds()).to.deep.equal({ open: 'open' });
      expect(reads.pbjs.getUserIdsAsEidBySource('51d.es')).to.equal(undefined);
      return reads.pbjs.getUserIdsAsync().then((userIds) => expect(userIds).to.deep.equal({ open: 'open' }));
    });

    it('gives a paired module the data itself', function() {
      const reads = tdlScope(MODULE_TYPE_UID, 'paired');
      expect(reads.pbjs.getUserIdsAsEids()).to.equal(eids);
      expect(reads.pbjs.getUserIdsAsEidBySource('51d.es')).to.equal(eids[1]);
    });

    it('leaves the page\'s own calls as they are', function() {
      const own = getGlobal().getUserIdsAsEids;
      const reads = tdlScope(MODULE_TYPE_RTD, 'other');
      reads.pbjs.getUserIdsAsEids();
      expect(getGlobal().getUserIdsAsEids).to.equal(own);
      expect(getGlobal().getUserIdsAsEids()).to.equal(eids);
      expect(ids(getGlobal().getUserIdsAsEids())).to.deep.equal(['open', 'closed']);
      expect(getGlobal().getUserIds().labeled).to.deep.equal({ id: 'closed', tdl: [TERMS] });
    });

    it('has no call where the page does not have it', function() {
      delete getGlobal().getUserIds;
      expect(tdlScope(MODULE_TYPE_RTD, 'other').pbjs.getUserIds).to.equal(undefined);
    });

    it('resolves a refresh to the module\'s version', function() {
      const saved = getGlobal().refreshUserIds;
      getGlobal().refreshUserIds = () => Promise.resolve({ labeled: { id: 'closed', tdl: [TERMS] } });
      return tdlScope(MODULE_TYPE_UID, 'other').pbjs.refreshUserIds().then((userIds) => {
        if (saved === undefined) {
          delete getGlobal().refreshUserIds;
        } else {
          getGlobal().refreshUserIds = saved;
        }
        expect(userIds).to.deep.equal({});
      });
    });
  });

  describe('events', function() {
    const subscribed = [];
    const subscribe = (reads, event, handler) => {
      reads.events.on(event, handler);
      subscribed.push([reads, event, handler]);
    };

    afterEach(function() {
      subscribed.splice(0).forEach(([reads, event, handler]) => reads.events.off(event, handler));
    });

    it('gives each subscriber its version of the payload', function() {
      const paired = sinon.stub();
      const other = sinon.stub();
      const another = sinon.stub();
      subscribe(tdlScope(MODULE_TYPE_ANALYTICS, 'paired'), EVENTS.BID_REQUESTED, paired);
      subscribe(tdlScope(MODULE_TYPE_ANALYTICS, 'other'), EVENTS.BID_REQUESTED, other);
      subscribe(tdlScope(MODULE_TYPE_RTD, 'another'), EVENTS.BID_REQUESTED, another);
      const payload = bidderRequest('a');
      events.emit(EVENTS.BID_REQUESTED, payload);
      expect(paired.firstCall.args[0]).to.equal(payload);
      expect(eidsOf(other.firstCall.args[0])).to.deep.equal(['open']);
      expect(eidsOf(another.firstCall.args[0])).to.deep.equal(['open']);
    });

    describe('with more than one argument', function() {
      // The bidder request and the outgoing request core gives before a
      // bidder's call, each with a labeled eid.
      const httpRequest = () => ({
        method: 'POST',
        url: 'https://bidder.example/bid',
        data: { user: { eids: [entry('open'), entry('closed', [TERMS])] } },
      });

      it('gives a subscriber its version of every argument', function() {
        const got = [];
        subscribe(tdlScope(MODULE_TYPE_RTD, 'other'), EVENTS.BEFORE_BIDDER_HTTP, (...args) => got.push(...args));
        events.emit(EVENTS.BEFORE_BIDDER_HTTP, bidderRequest('a'), httpRequest());
        expect(eidsOf(got[0])).to.deep.equal(['open']);
        expect(ids(got[1].data.user.eids)).to.deep.equal(['open']);
      });

      it('gives a subscriber of the scoped global its version of every argument', function() {
        const got = [];
        const reads = tdlScope(MODULE_TYPE_RTD, 'other');
        const handler = (...args) => got.push(...args);
        reads.pbjs.onEvent(EVENTS.BEFORE_BIDDER_HTTP, handler);
        try {
          events.emit(EVENTS.BEFORE_BIDDER_HTTP, bidderRequest('a'), httpRequest());
        } finally {
          reads.pbjs.offEvent(EVENTS.BEFORE_BIDDER_HTTP, handler);
        }
        expect(ids(got[1].data.user.eids)).to.deep.equal(['open']);
      });

      it('gives a listener its version of every argument', function() {
        const got = [];
        const reads = tdlScope(MODULE_TYPE_ANALYTICS, 'other');
        const listener = (...args) => got.push(...args);
        reads.events.listen(EVENTS.BEFORE_BIDDER_HTTP, listener);
        try {
          events.emit(EVENTS.BEFORE_BIDDER_HTTP, bidderRequest('a'), httpRequest());
        } finally {
          reads.events.off(EVENTS.BEFORE_BIDDER_HTTP, listener);
        }
        expect(eidsOf(got[0].args)).to.deep.equal(['open']);
        expect(eidsOf(got[1])).to.deep.equal(['open']);
        expect(ids(got[2].data.user.eids)).to.deep.equal(['open']);
      });

      it('does not call a subscriber where a later argument is itself withheld', function() {
        const other = sinon.stub();
        subscribe(tdlScope(MODULE_TYPE_RTD, 'other'), EVENTS.BEFORE_BIDDER_HTTP, other);
        events.emit(EVENTS.BEFORE_BIDDER_HTTP, bidderRequest('a', false), entry('closed', [TERMS]));
        sinon.assert.notCalled(other);
      });
    });

    it('gives a payload with no terms as it is', function() {
      const other = sinon.stub();
      subscribe(tdlScope(MODULE_TYPE_ANALYTICS, 'other'), EVENTS.BID_REQUESTED, other);
      const payload = bidderRequest('a', false);
      events.emit(EVENTS.BID_REQUESTED, payload);
      expect(other.firstCall.args[0]).to.equal(payload);
    });

    it('withholds an element a subscriber adds before the next one is called', function() {
      const first = (payload) => payload.ortb2.user.eids.push(entry('added', [TERMS]));
      const other = sinon.stub();
      subscribe(tdlScope(MODULE_TYPE_RTD, 'paired'), EVENTS.BID_REQUESTED, first);
      subscribe(tdlScope(MODULE_TYPE_ANALYTICS, 'other'), EVENTS.BID_REQUESTED, other);
      events.emit(EVENTS.BID_REQUESTED, bidderRequest('a', false));
      expect(eidsOf(other.firstCall.args[0])).to.deep.equal(['open']);
    });

    it('does not call a subscriber with a payload it may not have', function() {
      const other = sinon.stub();
      subscribe(tdlScope(MODULE_TYPE_ANALYTICS, 'other'), EVENTS.BID_REQUESTED, other);
      events.emit(EVENTS.BID_REQUESTED, entry('closed', [TERMS]));
      sinon.assert.notCalled(other);
    });

    it('stops calling a subscriber that is taken off', function() {
      const other = sinon.stub();
      const reads = tdlScope(MODULE_TYPE_ANALYTICS, 'other');
      reads.events.on(EVENTS.BID_REQUESTED, other);
      reads.events.off(EVENTS.BID_REQUESTED, other);
      events.emit(EVENTS.BID_REQUESTED, bidderRequest('a'));
      sinon.assert.notCalled(other);
    });

    it('gives a listener each event\'s own version with the sequence number core keeps', function() {
      const other = sinon.stub();
      const paired = sinon.stub();
      const otherReads = tdlScope(MODULE_TYPE_ANALYTICS, 'other');
      const pairedReads = tdlScope(MODULE_TYPE_ANALYTICS, 'paired');
      otherReads.events.listen(EVENTS.BID_REQUESTED, other);
      pairedReads.events.listen(EVENTS.BID_REQUESTED, paired);
      try {
        const first = bidderRequest('a');
        const second = bidderRequest('b');
        events.emit(EVENTS.BID_REQUESTED, first);
        events.emit(EVENTS.BID_REQUESTED, second);
        const sequences = events.getEvents().map((record) => record.sequence);
        expect(other.getCalls().map((call) => call.args[0].sequence)).to.deep.equal(sequences);
        expect(other.getCalls().map((call) => call.args[0].eventType)).to.deep.equal([EVENTS.BID_REQUESTED, EVENTS.BID_REQUESTED]);
        expect(other.getCalls().map((call) => eidsOf(call.args[0].args))).to.deep.equal([['open'], ['open']]);
        expect(eidsOf(other.firstCall.args[1])).to.deep.equal(['open']);
        expect(other.secondCall.args[0].args.bidderCode).to.equal('b');
        expect(paired.firstCall.args[0].args).to.equal(first);
        expect(paired.firstCall.args[1]).to.equal(first);
        expect(paired.getCalls().map((call) => call.args[0].sequence)).to.deep.equal(sequences);
        expect(eidsOf(first)).to.deep.equal(['open', 'closed']);
      } finally {
        otherReads.events.off(EVENTS.BID_REQUESTED, other);
        pairedReads.events.off(EVENTS.BID_REQUESTED, paired);
      }
      events.emit(EVENTS.BID_REQUESTED, bidderRequest('c'));
      sinon.assert.calledTwice(other);
    });

    it('does not call a listener with a payload it may not have', function() {
      const other = sinon.stub();
      const reads = tdlScope(MODULE_TYPE_ANALYTICS, 'other');
      reads.events.listen(EVENTS.BID_REQUESTED, other);
      events.emit(EVENTS.BID_REQUESTED, entry('closed', [TERMS]));
      reads.events.off(EVENTS.BID_REQUESTED, other);
      sinon.assert.notCalled(other);
    });

    it('gives each event of getEvents in the module\'s version', function() {
      const labeled = bidderRequest('a');
      const plain = bidderRequest('b', false);
      events.emit(EVENTS.BID_REQUESTED, labeled);
      events.emit(EVENTS.BID_REQUESTED, plain);
      events.emit(EVENTS.BID_REQUESTED, entry('closed', [TERMS]));
      const other = tdlScope(MODULE_TYPE_ANALYTICS, 'other').events.getEvents();
      expect(other.length).to.equal(2);
      expect(eidsOf(other[0].args)).to.deep.equal(['open']);
      expect(other[1].args).to.equal(plain);
      const paired = tdlScope(MODULE_TYPE_ANALYTICS, 'paired').events.getEvents();
      expect(paired.length).to.equal(3);
      expect(paired[0].args).to.equal(labeled);
      expect(eidsOf(labeled)).to.deep.equal(['open', 'closed']);
    });

    it('leaves the page\'s getEvents as it is', function() {
      const labeled = bidderRequest('a');
      events.emit(EVENTS.BID_REQUESTED, labeled);
      tdlScope(MODULE_TYPE_ANALYTICS, 'other').events.getEvents();
      expect(events.getEvents()[0].args).to.equal(labeled);
    });
  });
  describe('configuration reads', function() {
    const ORTB2 = { user: { eids: [entry('open'), entry('closed', [TERMS])] } };

    afterEach(function() {
      config.resetConfig();
      config.setBidderConfig({ bidders: ['a'], config: { ortb2: {} } });
    });

    it('gives a topic, the whole configuration and a bidder\'s configuration in the module\'s version', function() {
      config.setConfig({ device: { ext: { data: { tdl: [TERMS], model: 'x' } }, w: 1 }, ortb2: ORTB2 });
      config.setBidderConfig({ bidders: ['a'], config: { ortb2: ORTB2 } });
      const other = tdlScope(MODULE_TYPE_BIDDER, 'other').config;
      expect(other.getConfig('device')).to.deep.equal({ ext: {}, w: 1 });
      expect(ids(other.getConfig().ortb2.user.eids)).to.deep.equal(['open']);
      expect(ids(other.getConfig('ortb2').user.eids)).to.deep.equal(['open']);
      expect(ids(other.getBidderConfig().a.ortb2.user.eids)).to.deep.equal(['open']);
      expect(other.readConfig('device')).to.deep.equal({ ext: {}, w: 1 });
      const paired = tdlScope(MODULE_TYPE_BIDDER, 'pairedBidder').config;
      expect(paired.getBidderConfig()).to.equal(config.getBidderConfig());
      expect(ids(paired.getConfig().ortb2.user.eids)).to.deep.equal(['open', 'closed']);
    });

    it('gives the whole configuration as it is where nothing names terms', function() {
      config.setConfig({ device: { w: 1 } });
      sandbox.spy(config, 'getConfig');
      const whole = tdlScope(MODULE_TYPE_ANALYTICS, 'other').config.getConfig();
      expect(whole).to.equal(config.getConfig.firstCall.returnValue);
    });

    it('reaches a stub of config.getConfig made after the scope', function() {
      const reads = tdlScope(MODULE_TYPE_ANALYTICS, 'other');
      sandbox.stub(config, 'getConfig').returns({ w: 9, ext: { data: { tdl: [TERMS] } } });
      expect(reads.config.getConfig('device')).to.deep.equal({ w: 9, ext: {} });
    });

    it('gives a subscriber its version of each update', function() {
      const other = sinon.stub();
      tdlScope(MODULE_TYPE_ANALYTICS, 'other').config.getConfig('device', other);
      config.setConfig({ device: { ext: { data: { tdl: [TERMS] } }, w: 2 } });
      sinon.assert.calledWith(other, { device: { ext: {}, w: 2 } });
    });
  });

  describe('configuration subscriptions with options', function() {
    afterEach(function() {
      config.resetConfig();
    });

    it('gives a subscriber of a topic its version where options follow the subscriber', function() {
      const other = sinon.stub();
      tdlScope(MODULE_TYPE_ANALYTICS, 'other').config.getConfig('device', other, { init: false });
      config.setConfig({ device: { ext: { data: { tdl: [TERMS] } }, w: 2 } });
      sinon.assert.calledWith(other, { device: { ext: {}, w: 2 } });
    });

    it('gives a subscriber of every topic its version where options follow the subscriber', function() {
      const other = sinon.stub();
      tdlScope(MODULE_TYPE_ANALYTICS, 'other').config.getConfig(other, { init: false });
      config.setConfig({ device: { ext: { data: { tdl: [TERMS] } }, w: 3 } });
      expect(other.lastCall.args[0].device).to.deep.equal({ ext: {}, w: 3 });
    });

    it('gives the current value at once, in the module\'s version, with init', function() {
      config.setConfig({ device: { ext: { data: { tdl: [TERMS] } }, w: 4 } });
      const other = sinon.stub();
      tdlScope(MODULE_TYPE_ANALYTICS, 'other').config.getConfig('device', other, { init: true });
      sinon.assert.calledWith(other, { device: { ext: {}, w: 4 } });
    });
  });

  describe('targeting reads', function() {
    it('gives the winning bids in the module\'s version', function() {
      const bid = { adId: '1', tdl: [TERMS] };
      sandbox.stub(targeting, 'getWinningBids').returns([bid, { adId: '2' }]);
      expect(tdlScope(MODULE_TYPE_ANALYTICS, 'other').targeting.getWinningBids('slot')).to.deep.equal([{ adId: '2' }]);
      expect(tdlScope(MODULE_TYPE_ANALYTICS, 'paired').targeting.getWinningBids('slot')[0]).to.equal(bid);
    });
  });

  describe('the global as a module sees it', function() {
    let savedAdUnits, savedHighest;

    beforeEach(function() {
      savedAdUnits = getGlobal().adUnits;
      savedHighest = getGlobal().getHighestCpmBids;
      getGlobal().adUnits = [{ code: 'slot', ortb2Imp: { ext: { data: { tdl: [TERMS], segment: 's' } } } }, { code: 'plain' }];
      getGlobal().getHighestCpmBids = () => [{ adId: '1', tdl: [TERMS] }];
    });

    afterEach(function() {
      getGlobal().adUnits = savedAdUnits;
      getGlobal().getHighestCpmBids = savedHighest;
    });

    it('reads ortb2 through getConfig and readConfig, as the page\'s calls do, in the module\'s version', function() {
      config.setConfig({ ortb2: { user: { eids: [entry('open'), entry('closed', [TERMS])] } } });
      try {
        const other = tdlScope(MODULE_TYPE_ANALYTICS, 'other').pbjs;
        expect(ids(other.getConfig('ortb2').user.eids)).to.deep.equal(['open']);
        expect(ids(other.getConfig('ortb2.user.eids'))).to.deep.equal(['open']);
        expect(ids(other.readConfig('ortb2').user.eids)).to.deep.equal(['open']);
        expect(ids(other.getConfig().ortb2.user.eids)).to.deep.equal(['open']);
        const paired = tdlScope(MODULE_TYPE_ANALYTICS, 'paired').pbjs;
        expect(ids(paired.getConfig('ortb2').user.eids)).to.deep.equal(['open', 'closed']);
        expect(ids(getGlobal().getConfig('ortb2').user.eids)).to.deep.equal(['open', 'closed']);
      } finally {
        config.resetConfig();
      }
    });

    it('answers a bid by its ad id in the module\'s version', function() {
      const saved = getGlobal().getBidResponseByAdId;
      const bid = { adId: '1', meta: { dsa: { tdl: [TERMS] } } };
      getGlobal().getBidResponseByAdId = () => bid;
      try {
        expect(tdlScope(MODULE_TYPE_ANALYTICS, 'other').pbjs.getBidResponseByAdId('1')).to.deep.equal({ adId: '1', meta: {} });
        expect(tdlScope(MODULE_TYPE_ANALYTICS, 'paired').pbjs.getBidResponseByAdId('1')).to.equal(bid);
      } finally {
        getGlobal().getBidResponseByAdId = saved;
      }
    });

    it('gives the bids of requestBids in the module\'s version, to the handler and the promise', function() {
      const saved = getGlobal().requestBids;
      const bids = { slot: { bids: [{ adId: '1', tdl: [TERMS] }, { adId: '2' }] } };
      getGlobal().requestBids = ({ bidsBackHandler }) => {
        bidsBackHandler(bids, false, 'auction');
        return Promise.resolve({ bids, timedOut: false, auctionId: 'auction' });
      };
      const handler = sinon.stub();
      const done = tdlScope(MODULE_TYPE_ANALYTICS, 'other').pbjs.requestBids({ bidsBackHandler: handler, timeout: 100 });
      getGlobal().requestBids = saved;
      sinon.assert.calledWith(handler, { slot: { bids: [{ adId: '2' }] } }, false, 'auction');
      return done.then((result) => {
        expect(result).to.deep.equal({ bids: { slot: { bids: [{ adId: '2' }] } }, timedOut: false, auctionId: 'auction' });
        expect(bids.slot.bids.length).to.equal(2);
      });
    });

    it('reads the ad units in the module\'s version', function() {
      const other = tdlScope(MODULE_TYPE_RTD, 'other').pbjs;
      expect(other.adUnits[0].ortb2Imp.ext).to.deep.equal({});
      expect(other.adUnits[1]).to.equal(getGlobal().adUnits[1]);
      expect(tdlScope(MODULE_TYPE_RTD, 'paired').pbjs.adUnits).to.equal(getGlobal().adUnits);
      expect(getGlobal().adUnits[0].ortb2Imp.ext.data.segment).to.equal('s');
    });

    it('writes ad units through to the global', function() {
      const units = [{ code: 'new' }];
      tdlScope(MODULE_TYPE_RTD, 'other').pbjs.adUnits = units;
      expect(getGlobal().adUnits).to.equal(units);
    });

    it('answers the highest bids in the module\'s version', function() {
      expect(tdlScope(MODULE_TYPE_ANALYTICS, 'other').pbjs.getHighestCpmBids()).to.deep.equal([]);
      expect(tdlScope(MODULE_TYPE_ANALYTICS, 'paired').pbjs.getHighestCpmBids().length).to.equal(1);
    });

    it('keeps the calls that set up the page, giving back nothing of core\'s', function() {
      const pbjs = tdlScope(MODULE_TYPE_RTD, 'other').pbjs;
      expect(pbjs.version).to.equal(getGlobal().version);
      expect(pbjs.setConfig({ debug: false })).to.equal(undefined);
      expect(pbjs.requestBids).to.not.equal(getGlobal().requestBids);
      expect(pbjs.que.push(() => {})).to.not.be.an('object');
    });

    it('gives code it is handed no way to the global or to unscoped data', function() {
      const saved = getGlobal().getEncryptedEidsForSource;
      getGlobal().getEncryptedEidsForSource = () => Promise.resolve('secret');
      try {
        const pbjs = tdlScope(MODULE_TYPE_RTD, 'other').pbjs;
        expect(Object.getPrototypeOf(pbjs)).to.equal(null);
        expect(pbjs.constructor).to.equal(undefined);
        expect('__proto__' in pbjs).to.equal(false);
        expect(pbjs.getEncryptedEidsForSource).to.equal(undefined);
        expect(pbjs.bidderSettings).to.equal(undefined);
        expect(pbjs.aliasBidder).to.equal(undefined);
        expect(pbjs.registerBidAdapter).to.equal(undefined);
        expect(pbjs.que).to.not.equal(getGlobal().que);
        expect(pbjs.installedModules).to.not.equal(getGlobal().installedModules);
        Object.getOwnPropertyNames(pbjs).filter((key) => key !== 'adUnits').forEach((key) => {
          const value = pbjs[key];
          expect(value, key).to.not.equal(getGlobal());
          if (value !== null && typeof value === 'object') {
            expect(value, key).to.not.equal(getGlobal()[key]);
          }
          if (typeof value === 'function') {
            expect(value, key).to.not.equal(getGlobal()[key]);
          }
        });
      } finally {
        getGlobal().getEncryptedEidsForSource = saved;
      }
    });

    it('answers getEvents and onEvent with the module\'s own reads', function() {
      events.emit(EVENTS.BID_REQUESTED, bidderRequest('a'));
      const pbjs = tdlScope(MODULE_TYPE_ANALYTICS, 'other').pbjs;
      expect(eidsOf(pbjs.getEvents()[0].args)).to.deep.equal(['open']);
      const handler = sinon.stub();
      pbjs.onEvent(EVENTS.BID_REQUESTED, handler);
      events.emit(EVENTS.BID_REQUESTED, bidderRequest('b'));
      pbjs.offEvent(EVENTS.BID_REQUESTED, handler);
      expect(eidsOf(handler.firstCall.args[0])).to.deep.equal(['open']);
    });

    it('leaves the global itself as it is', function() {
      const own = getGlobal().getHighestCpmBids;
      tdlScope(MODULE_TYPE_ANALYTICS, 'other').pbjs.getHighestCpmBids();
      expect(getGlobal().getHighestCpmBids).to.equal(own);
      expect(getGlobal().getHighestCpmBids()[0].tdl).to.deep.equal([TERMS]);
    });
  });
  describe('reads of a path', function() {
    afterEach(function() {
      config.resetConfig();
    });

    it('withholds a value whose parent names terms the module may not have', function() {
      config.setConfig({ user: { id: 'u1', ext: { tdl: [TERMS] } } });
      const other = tdlScope(MODULE_TYPE_BIDDER, 'other');
      expect(other.config.getConfig('user.id')).to.equal(undefined);
      expect(other.config.getConfig(['user', 'id'])).to.equal(undefined);
      expect(other.config.readConfig('user.id')).to.equal(undefined);
      expect(other.config.readConfig(['user', 'id'])).to.equal(undefined);
      expect(other.pbjs.getConfig('user.id')).to.equal(undefined);
      expect(other.pbjs.readConfig('user.id')).to.equal(undefined);
      const paired = tdlScope(MODULE_TYPE_BIDDER, 'pairedBidder');
      expect(paired.config.getConfig('user.id')).to.equal('u1');
      expect(paired.pbjs.readConfig('user.id')).to.equal('u1');
      expect(config.getConfig('user.id')).to.equal('u1');
    });

    it('withholds a value under a labeled object deeper in the path', function() {
      config.setConfig({ ortb2: { user: { data: [{ name: 'segment' }], ext: { tdl: [TERMS] } }, site: { page: 'p' } } });
      const other = tdlScope(MODULE_TYPE_BIDDER, 'other');
      expect(other.config.getConfig('ortb2.user.data')).to.equal(undefined);
      expect(other.config.getConfig(['ortb2', 'user', 'data'])).to.equal(undefined);
      expect(other.config.getConfig('ortb2.site.page')).to.equal('p');
      expect(tdlScope(MODULE_TYPE_BIDDER, 'pairedBidder').config.getConfig('ortb2.user.data')).to.deep.equal([{ name: 'segment' }]);
    });

    it('gives a path in data with no terms as the configuration holds it', function() {
      config.setConfig({ user: { ids: ['a'] } });
      expect(tdlScope(MODULE_TYPE_BIDDER, 'other').config.getConfig('user.ids')).to.equal(config.getConfig('user.ids'));
    });
  });

  describe('index reads of what a bidder request holds', function() {
    let request;

    beforeEach(function() {
      request = Object.assign(bidderRequest('a', false), { tdl: [TERMS] });
      request.bids[0].mediaTypes = { banner: {} };
      sandbox.stub(auctionManager.index, 'getBidderRequest').callsFake(() => request);
      sandbox.stub(auctionManager.index, 'getBidRequest').callsFake(() => request.bids[0]);
    });

    it('withholds a bid request, its media types and its first party data where the bidder request names terms', function() {
      const index = tdlScope(MODULE_TYPE_ANALYTICS, 'other').auctionManager.index;
      expect(index.getBidRequest({ requestId: 'a-1' })).to.equal(undefined);
      expect(index.getMediaTypes({ requestId: 'a-1' })).to.equal(undefined);
      expect(index.getOrtb2({ requestId: 'a-1' })).to.equal(undefined);
    });

    it('gives them to a paired module as they are', function() {
      const index = tdlScope(MODULE_TYPE_ANALYTICS, 'paired').auctionManager.index;
      expect(index.getBidRequest({ requestId: 'a-1' })).to.equal(request.bids[0]);
      expect(index.getMediaTypes({ requestId: 'a-1' })).to.equal(request.bids[0].mediaTypes);
      expect(index.getOrtb2({ requestId: 'a-1' })).to.equal(request.ortb2);
    });
  });

  describe('a bidder alias', function() {
    afterEach(function() {
      ['tdlMain', 'tdlAlias'].forEach((code) => {
        delete adapterManager.bidderRegistry[code];
        delete adapterManager.aliasRegistry[code];
      });
    });

    it('reads under the alias code, which core runs the alias under', function() {
      config.setConfig({ user: { id: 'u1', ext: { tdl: [TERMS] } } });
      const reads = tdlScope(MODULE_TYPE_BIDDER, 'tdlMain');
      const seen = [];
      registerBidder({
        code: 'tdlMain',
        isBidRequestValid: () => true,
        buildRequests: (requests, request) => {
          seen.push([request.bidderCode, config.getCurrentBidder(), reads.config.getConfig('user.id')]);
          return [];
        },
        interpretResponse: () => [],
      });
      adapterManager.aliasBidAdapter('tdlMain', 'tdlAlias');
      const adUnits = [{ code: 'slot', mediaTypes: { banner: { sizes: [[300, 250]] } }, bids: [{ bidder: 'tdlMain' }, { bidder: 'tdlAlias' }] }];
      try {
        const requests = adapterManager.makeBidRequests(adUnits, 1, 'auction', 1000, [], {});
        adapterManager.callBids(adUnits, requests, () => {}, () => {});
        // Core calls bidders in an order of its own, so the calls are sorted.
        expect(seen.sort()).to.deep.equal([['tdlAlias', 'tdlAlias', 'u1'], ['tdlMain', 'tdlMain', undefined]]);
        expect(reads.config.getConfig('user.id')).to.equal(undefined);
      } finally {
        config.resetConfig();
      }
    });

    it('withholds from an unpaired alias of a paired bidder', function() {
      config.setConfig({ user: { id: 'u1', ext: { tdl: [TERMS] } } });
      adapterManager.aliasRegistry.unpairedAlias = 'pairedBidder';
      try {
        const reads = tdlScope(MODULE_TYPE_BIDDER, 'pairedBidder');
        expect(reads.config.getConfig('user')).to.not.equal(undefined);
        expect(config.runWithBidder('unpairedAlias', () => reads.config.getConfig('user'))).to.equal(undefined);
        expect(config.runWithBidder('unpairedAlias', () => reads.config.getConfig('user.id'))).to.equal(undefined);
      } finally {
        delete adapterManager.aliasRegistry.unpairedAlias;
        config.resetConfig();
      }
    });

    it('does not read under the code of another bidder core is running', function() {
      config.setConfig({ user: { id: 'u1', ext: { tdl: [TERMS] } } });
      try {
        const value = config.runWithBidder('pairedBidder', () => tdlScope(MODULE_TYPE_BIDDER, 'other').config.getConfig('user.id'));
        expect(value).to.equal(undefined);
      } finally {
        config.resetConfig();
      }
    });
  });
});
