import adapterManager from 'src/adapterManager.js';
import { config } from 'src/config.js';
import { deepAccess, deepClone } from 'src/utils.js';
import { TDL_DICTIONARY } from 'src/tdlDictionary.js';
import {
  labelDerived,
  prune,
  share,
  tdlControl,
  tdlControlFactory,
  termsOf,
  view
} from 'src/tdlControl.js';
import { premergeFpd } from 'modules/prebidServerBidAdapter/bidderConfig.js';
import { buildPBSRequest } from 'modules/prebidServerBidAdapter/ortbConverter.js';
import * as redactorModule from 'src/activities/redactor.js';

const TERMS = 'https://m4ow.uk/mtm/2.txt';
const OTHER_TERMS = 'https://terms.example/other/1.txt';

const entry = (id, tdl) => ({ source: '51d.es', uids: [{ id, atype: 1 }], ...(tdl ? { ext: { tdl } } : {}) });
const adUnitsFor = (...bidders) => [{ code: 'slot', mediaTypes: { banner: { sizes: [[300, 250]] } }, bids: bidders.map((bidder) => ({ bidder, params: {} })) }];

describe('tdlControl', function() {
  describe('termsOf', function() {
    it('reads the terms an element names directly and through ext', function() {
      expect(termsOf({ tdl: [TERMS] })).to.deep.equal([TERMS]);
      expect(termsOf({ ext: { tdl: [TERMS, OTHER_TERMS] } })).to.deep.equal([TERMS, OTHER_TERMS]);
      expect(termsOf({ tdl: TERMS, ext: { tdl: [OTHER_TERMS] } })).to.deep.equal([TERMS, OTHER_TERMS]);
    });

    it('names nothing where there is no address', function() {
      [{}, { tdl: [] }, { ext: {} }, { ext: { tdl: [''] } }, { tdl: [5, null, {}] }, { ext: 'tdl' }, 'tdl', null, [TERMS]]
        .forEach((node) => expect(termsOf(node)).to.deep.equal([]));
    });
  });

  describe('prune', function() {
    const only = (...terms) => (named) => named.every((name) => terms.includes(name));

    it('removes an element the receiver may not have, with everything it holds', function() {
      const user = { id: 'u', eids: [entry('open'), { ...entry('closed', [TERMS]), inner: { deep: [1, 2] } }] };
      expect(prune(user, only())).to.equal(true);
      expect(user).to.deep.equal({ id: 'u', eids: [entry('open')] });
    });

    it('removes an element reached through objects only', function() {
      const user = { ext: { data: { segments: ['a'], tdl: [TERMS] }, other: 1 } };
      prune(user, only());
      expect(user).to.deep.equal({ ext: { other: 1 } });
    });

    it('keeps an element the receiver may have, and still checks what it holds', function() {
      const data = { name: 'provider', tdl: [TERMS], segment: [{ id: '1' }, { id: '2', ext: { tdl: [OTHER_TERMS] } }] };
      expect(prune(data, only(TERMS))).to.equal(true);
      expect(data).to.deep.equal({ name: 'provider', tdl: [TERMS], segment: [{ id: '1' }] });
    });

    it('answers false where the part itself may not be had', function() {
      expect(prune(entry('closed', [TERMS]), only())).to.equal(false);
    });

    it('needs every terms document an element names', function() {
      const eids = [entry('both', [TERMS, OTHER_TERMS])];
      prune(eids, only(TERMS));
      expect(eids).to.deep.equal([]);
    });

    it('leaves a part that names no terms as it was', function() {
      const user = { id: 'u', eids: [entry('open')], data: [{ name: 'n', segment: [{ id: '1' }] }] };
      const before = deepClone(user);
      expect(prune(user, only())).to.equal(true);
      expect(user).to.deep.equal(before);
    });
  });

  describe('view', function() {
    const only = (...terms) => (named) => named.every((name) => terms.includes(name));

    it('answers the data itself where nothing names terms', function() {
      const payload = { ortb2: { user: { eids: [entry('open')] } }, bids: [{ bidder: 'a' }] };
      expect(view(payload, only())).to.equal(payload);
    });

    it('answers the data itself where the receiver may have everything', function() {
      const payload = { ortb2: { user: { eids: [entry('open'), entry('closed', [TERMS])] } } };
      expect(view(payload, only(TERMS))).to.equal(payload);
    });

    it('leaves out an element the receiver may not have and does not change the data', function() {
      const closed = { ...entry('closed', [TERMS]), inner: { deep: [1, 2] } };
      const payload = { ortb2: { site: { page: 'p' }, user: { id: 'u', eids: [entry('open'), closed] } }, bids: [{ bidder: 'a' }] };
      const before = deepClone(payload);
      const seen = view(payload, only());
      expect(seen).to.deep.equal({ ortb2: { site: { page: 'p' }, user: { id: 'u', eids: [entry('open')] } }, bids: [{ bidder: 'a' }] });
      expect(payload).to.deep.equal(before);
      expect(payload.ortb2.user.eids[1]).to.equal(closed);
    });

    it('copies only the way to the element left out', function() {
      const payload = { ortb2: { site: { page: 'p' }, user: { eids: [entry('open'), entry('closed', [TERMS])] } }, bids: [{ bidder: 'a' }] };
      const seen = view(payload, only());
      expect(seen).to.not.equal(payload);
      expect(seen.ortb2.user.eids).to.not.equal(payload.ortb2.user.eids);
      expect(seen.ortb2.user.eids[0]).to.equal(payload.ortb2.user.eids[0]);
      expect(seen.ortb2.site).to.equal(payload.ortb2.site);
      expect(seen.bids).to.equal(payload.bids);
    });

    it('leaves out an element reached through objects only', function() {
      const payload = { ortb2Imp: { ext: { data: { segments: ['a'], tdl: [TERMS] }, other: 1 } } };
      expect(view(payload, only())).to.deep.equal({ ortb2Imp: { ext: { other: 1 } } });
    });

    it('keeps an element the receiver may have, and still checks what it holds', function() {
      const data = { name: 'provider', tdl: [TERMS], segment: [{ id: '1' }, { id: '2', ext: { tdl: [OTHER_TERMS] } }] };
      expect(view([data], only(TERMS))).to.deep.equal([{ name: 'provider', tdl: [TERMS], segment: [{ id: '1' }] }]);
    });

    it('answers undefined where the data is itself an element the receiver may not have', function() {
      expect(view(entry('closed', [TERMS]), only())).to.equal(undefined);
    });

    it('gives the same copy for an object the data holds twice', function() {
      const user = { eids: [entry('closed', [TERMS])] };
      const seen = view({ first: { user }, second: { user } }, only());
      expect(seen).to.deep.equal({ first: { user: { eids: [] } }, second: { user: { eids: [] } } });
      expect(seen.first.user).to.equal(seen.second.user);
    });

    it('copies data that refers back to itself with the same shape', function() {
      const auction = { adUnits: [{ code: 'slot', ortb2Imp: { ext: { data: { tdl: [TERMS] } } } }], other: { kept: 1 } };
      auction.adUnits[0].auction = auction;
      auction.other.auction = auction;
      const seen = view(auction, only());
      expect(seen).to.not.equal(auction);
      expect(seen.adUnits[0].ortb2Imp).to.deep.equal({ ext: {} });
      expect(seen.adUnits[0].auction).to.equal(seen);
      expect(seen.other.auction).to.equal(seen);
      expect(seen.other.kept).to.equal(1);
      expect(auction.adUnits[0].auction).to.equal(auction);
      expect(auction.adUnits[0].ortb2Imp.ext.data).to.deep.equal({ tdl: [TERMS] });
      const plain = { adUnits: [{ code: 'slot' }] };
      plain.adUnits[0].auction = plain;
      expect(view(plain, only())).to.equal(plain);
    });

    it('gives a copied object the prototype and the symbol properties of the object', function() {
      class Metrics {
        constructor() {
          this.eids = [entry('closed', [TERMS])];
        }

        count() {
          return this.eids.length;
        }
      }
      const mark = Symbol('mark');
      const metrics = new Metrics();
      metrics[mark] = 'kept';
      const seen = view({ metrics }, only());
      expect(seen.metrics).to.not.equal(metrics);
      expect(seen.metrics).to.be.instanceOf(Metrics);
      expect(seen.metrics.count()).to.equal(0);
      expect(seen.metrics[mark]).to.equal('kept');
      expect(metrics.count()).to.equal(1);
    });

    it('takes a getter that throws to give nothing', function() {
      const broken = { bidder: 'a' };
      Object.defineProperty(broken, 'fails', { get: () => { throw new Error('getter'); } });
      const plain = { bids: [broken] };
      expect(view(plain, only())).to.equal(plain);
      const payload = { bids: [broken], eids: [entry('closed', [TERMS])] };
      const seen = view(payload, only());
      expect(seen.eids).to.deep.equal([]);
      expect(seen.bids).to.equal(payload.bids);
    });

    it('leaves out an object whose terms cannot be read', function() {
      const unreadable = { source: 'x' };
      Object.defineProperty(unreadable, 'ext', { enumerable: true, get: () => { throw new Error('getter'); } });
      const seen = view({ eids: [entry('open'), unreadable] }, only(TERMS));
      expect(seen.eids).to.deep.equal([entry('open')]);
    });

    it('leaves out each element a getter gives, also where it gives a new list each time', function() {
      const bid = { bidder: 'a' };
      Object.defineProperty(bid, 'userIdAsEids', { configurable: true, get: () => [entry('open'), entry('closed', [TERMS])] });
      const seen = view({ bids: [bid] }, only());
      expect(seen.bids[0].userIdAsEids).to.deep.equal([entry('open')]);
    });

    it('reads a property that is not enumerable, and keeps it so in the copy', function() {
      const eids = [entry('open'), entry('closed', [TERMS])];
      const bid = { bidder: 'a' };
      Object.defineProperty(bid, 'userIdAsEids', { configurable: true, get: () => eids });
      const untouched = { bidder: 'b' };
      Object.defineProperty(untouched, 'userIdAsEids', { configurable: true, get: () => [entry('open')] });
      const payload = { bids: [bid, untouched] };
      const seen = view(payload, only());
      expect(seen.bids[0]).to.not.equal(bid);
      expect(seen.bids[0].userIdAsEids).to.deep.equal([entry('open')]);
      expect(Object.keys(seen.bids[0])).to.deep.equal(['bidder']);
      expect(seen.bids[1]).to.equal(untouched);
      expect(bid.userIdAsEids).to.equal(eids);
      expect(view(payload, only(TERMS))).to.equal(payload);
    });

    it('carries over the other properties of a copied object as they are defined', function() {
      let reads = 0;
      const bid = { bidder: 'a', ortb2Imp: { ext: { data: { tdl: [TERMS] } } } };
      Object.defineProperty(bid, 'fixed', { value: 7 });
      Object.defineProperty(bid, 'counted', { get: () => ++reads });
      const seen = view({ bids: [bid] }, only()).bids[0];
      expect(seen).to.deep.equal({ bidder: 'a', ortb2Imp: { ext: {} } });
      expect(Object.getOwnPropertyDescriptor(seen, 'fixed')).to.deep.equal({ value: 7, writable: false, enumerable: false, configurable: false });
      const readsBefore = reads;
      expect(seen.counted).to.equal(readsBefore + 1);
    });

    it('passes on what is not a list or a plain object as it is', function() {
      const render = () => 1;
      const payload = { render, when: 5, none: null, eids: [entry('closed', [TERMS])] };
      const seen = view(payload, only());
      expect(seen).to.deep.equal({ render, when: 5, none: null, eids: [] });
      expect(seen.render).to.equal(render);
    });
  });

  describe('viewFor', function() {
    const DICTIONARY = {
      [TERMS]: { 'publisher.example': ['analytics:paired', 'rtd:paired', 'yes'] },
      [OTHER_TERMS]: { 'publisher.example': ['analytics:paired'] },
    };
    const rule = (deny) => tdlControlFactory({ dictionary: DICTIONARY, pageDomain: () => 'www.publisher.example', deny: () => deny || {} });
    const payload = () => ({ ortb2: { user: { eids: [entry('open'), entry('closed', [TERMS]), entry('both', [TERMS, OTHER_TERMS])] } } });
    const ids = (seen) => seen.ortb2.user.eids.map((eid) => eid.uids[0].id);

    it('gives a module listed under its receiver code the element that names terms', function() {
      const data = payload();
      expect(rule().viewFor('analytics', 'paired', data)).to.equal(data);
      expect(ids(rule().viewFor('rtd', 'paired', data))).to.deep.equal(['open', 'closed']);
    });

    it('leaves the element out for a module that is not listed', function() {
      expect(ids(rule().viewFor('analytics', 'other', payload()))).to.deep.equal(['open']);
      expect(ids(rule().viewFor('rtd', 'other', payload()))).to.deep.equal(['open']);
    });

    it('does not take a bidder code for a module of the same name', function() {
      expect(ids(rule().viewFor('analytics', 'yes', payload()))).to.deep.equal(['open']);
      expect(ids(rule().viewFor('rtd', 'yes', payload()))).to.deep.equal(['open']);
    });

    it('withholds from a listed module named in tdl.deny under its receiver code', function() {
      expect(ids(rule({ [TERMS]: ['analytics:paired'] }).viewFor('analytics', 'paired', payload()))).to.deep.equal(['open']);
    });

    it('is what core calls through tdlControl, with nothing passing under the empty inlined dictionary', function() {
      const data = payload();
      expect(ids(tdlControl.viewFor('analytics', 'paired', data))).to.deep.equal(['open']);
      const plain = { ortb2: { user: { eids: [entry('open')] } } };
      expect(tdlControl.viewFor('analytics', 'paired', plain)).to.equal(plain);
    });
  });

  describe('versionFor', function() {
    const DICTIONARY = {
      [TERMS]: { 'publisher.example': ['analytics:paired', 'rtd:paired'] },
      [OTHER_TERMS]: { 'publisher.example': ['analytics:paired'] },
    };
    const rule = () => tdlControlFactory({ dictionary: DICTIONARY, pageDomain: () => 'publisher.example' });
    const payload = () => ({ ortb2: { user: { eids: [entry('open'), entry('closed', [TERMS]), entry('both', [TERMS, OTHER_TERMS])] } } });
    const ids = (seen) => seen.ortb2.user.eids.map((eid) => eid.uids[0].id);

    it('gives each receiver the same elements a single view would', function() {
      const r = rule();
      expect(ids(r.versionFor('analytics', 'paired', payload()))).to.deep.equal(['open', 'closed', 'both']);
      expect(ids(r.versionFor('rtd', 'paired', payload()))).to.deep.equal(['open', 'closed']);
      expect(ids(r.versionFor('analytics', 'other', payload()))).to.deep.equal(['open']);
    });

    it('shares one version between receivers of a group and builds one per group', function() {
      const r = rule();
      const data = payload();
      const firstUnpaired = r.versionFor('analytics', 'one', data);
      const secondUnpaired = r.versionFor('analytics', 'two', data);
      const paired = r.versionFor('analytics', 'paired', data);
      // the two unpaired receivers get the very same version, built once
      expect(firstUnpaired).to.equal(secondUnpaired);
      expect(ids(firstUnpaired)).to.deep.equal(['open']);
      // the paired receiver is a different group
      expect(paired).to.not.equal(firstUnpaired);
      expect(ids(paired)).to.deep.equal(['open', 'closed', 'both']);
    });

    it('builds the shared version again where the data changed between two reads', function() {
      const r = rule();
      const data = payload();
      expect(ids(r.versionFor('analytics', 'other', data))).to.deep.equal(['open']);
      data.ortb2.user.eids.push(entry('plain'));
      // an unlabeled element added between two reads reaches the later one
      expect(ids(r.versionFor('analytics', 'other', data))).to.deep.equal(['open', 'plain']);
    });

    it('builds the shared version again where a labeled element is linked into a shared part', function() {
      const r = rule();
      const data = { ortb2: { user: { eids: [entry('open'), entry('closed', [TERMS])] } }, ext: { note: 'n' } };
      // ext holds no labeled element, so it is shared with the data
      const first = r.versionFor('analytics', 'other', data);
      expect(first.ext).to.equal(data.ext);
      // a paired receiver links the labeled eid into the shared ext
      data.ext.eid = data.ortb2.user.eids[1];
      const second = r.versionFor('analytics', 'other', data);
      // the later receiver does not get the linked labeled element
      expect(second.ext.eid).to.equal(undefined);
      expect(ids(second)).to.deep.equal(['open']);
    });

    it('leaves out a labeled element held as an object property, not only its label', function() {
      const r = rule();
      const data = { ortb2Imp: { ext: { data: { open: 1, closed: { id: 'closed', ext: { tdl: [TERMS] } } } } } };
      const seen = r.versionFor('analytics', 'other', data);
      // the whole closed element is gone, not kept with its ext removed
      expect(seen.ortb2Imp.ext.data).to.deep.equal({ open: 1 });
      expect(seen.ortb2Imp.ext.data.closed).to.equal(undefined);
    });

    it('answers data that names no terms as the same object for every receiver', function() {
      const r = rule();
      const plain = { ortb2: { user: { eids: [entry('open')] } } };
      expect(r.versionFor('analytics', 'paired', plain)).to.equal(plain);
      expect(r.versionFor('analytics', 'other', plain)).to.equal(plain);
    });

    it('answers undefined where the data is itself an element the receiver may not have', function() {
      const r = rule();
      const data = { source: '51d.es', ext: { tdl: [TERMS] }, ortb2: { user: {} } };
      expect(r.versionFor('analytics', 'other', data)).to.equal(undefined);
    });

    it('withholds an element a receiver adds to shared data before the next call', function() {
      const r = rule();
      const data = payload();
      // analytics:paired may have everything, so it gets the data itself and the
      // eids list it shares with the data.
      const paired = r.versionFor('analytics', 'paired', data);
      expect(paired).to.equal(data);
      paired.ortb2.user.eids.push(entry('late', [OTHER_TERMS]));
      // rtd:paired is listed for TERMS only, so the late element under OTHER_TERMS
      // must not reach it even though the earlier call cached the hand-off.
      const seen = r.versionFor('rtd', 'paired', data);
      expect(ids(seen)).to.deep.equal(['open', 'closed']);
    });

    it('withholds an element a receiver gives terms to before the next call', function() {
      const r = rule();
      const data = { ortb2: { user: { eids: [entry('open'), entry('later')] } } };
      // nothing names terms yet, so the first receiver gets the data itself.
      expect(r.versionFor('analytics', 'paired', data)).to.equal(data);
      data.ortb2.user.eids[1].ext = { tdl: [TERMS] };
      expect(ids(r.versionFor('analytics', 'other', data))).to.deep.equal(['open']);
    });

    it('keeps the prototype and reads properties that are not enumerable when it copies', function() {
      const r = rule();
      const proto = { kind: 'user' };
      const user = Object.create(proto);
      user.eids = [entry('open'), entry('closed', [TERMS])];
      Object.defineProperty(user, 'hidden', { value: 'h', enumerable: false, configurable: true });
      const seen = r.versionFor('analytics', 'other', { ortb2: { user } });
      expect(ids(seen)).to.deep.equal(['open']);
      expect(Object.getPrototypeOf(seen.ortb2.user)).to.equal(proto);
      expect(seen.ortb2.user.hidden).to.equal('h');
    });

    it('copies data that refers back to itself with the same shape', function() {
      const r = rule();
      const user = { eids: [entry('open'), entry('closed', [TERMS])] };
      user.self = user;
      const seen = r.versionFor('analytics', 'other', { ortb2: { user } });
      expect(ids(seen)).to.deep.equal(['open']);
      expect(seen.ortb2.user.self).to.equal(seen.ortb2.user);
    });

    it('is what core calls through tdlControl under the empty inlined dictionary', function() {
      expect(ids(tdlControl.versionFor('analytics', 'paired', payload()))).to.deep.equal(['open']);
    });
  });

  describe('a value derived from a labeled element', function() {
    // rtd:paired may have TERMS. A bid's targeting value made from its labeled
    // meta is recorded as carrying TERMS.
    const DICTIONARY = { [TERMS]: { 'publisher.example': ['rtd:paired'] } };
    const rule = () => tdlControlFactory({ dictionary: DICTIONARY, pageDomain: () => 'publisher.example' });
    const bid = () => {
      const made = { adId: 'a', meta: { advertiserDomains: ['labeled.example'], ext: { tdl: [TERMS] } }, adserverTargeting: { hb_adomain: 'labeled.example', hb_bidder: 'b' } };
      labelDerived(made.adserverTargeting, 'hb_adomain', [TERMS]);
      return made;
    };

    it('is left out of an unpaired receiver\'s version and view, and kept for a paired one', function() {
      const r = rule();
      const data = bid();
      for (const take of [r.versionFor, r.viewFor]) {
        const unpaired = take('rtd', 'unpaired', data);
        expect(unpaired.adserverTargeting).to.deep.equal({ hb_bidder: 'b' });
        expect(unpaired).to.not.have.property('meta');
        expect(take('rtd', 'paired', data).adserverTargeting.hb_adomain).to.equal('labeled.example');
      }
      expect(data.adserverTargeting).to.deep.equal({ hb_adomain: 'labeled.example', hb_bidder: 'b' });
    });

    it('stays in the real data when an unpaired module writes the object that holds it', function() {
      const data = bid();
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      expect(scope.version.adserverTargeting).to.not.have.property('hb_adomain');
      scope.version.adserverTargeting.hb_added = 'x';
      scope.mergeBack();
      expect(data.adserverTargeting).to.deep.equal({ hb_adomain: 'labeled.example', hb_bidder: 'b', hb_added: 'x' });
    });
  });

  describe('writeScopeFor', function() {
    // rtd:paired is listed for both terms documents, so it may have everything
    // and gets the data itself. No other receiver code is listed, so an unpaired
    // module has every labeled element left out of its version.
    const DICTIONARY = {
      [TERMS]: { 'publisher.example': ['rtd:paired'] },
      [OTHER_TERMS]: { 'publisher.example': ['rtd:paired'] },
    };
    const rule = () => tdlControlFactory({ dictionary: DICTIONARY, pageDomain: () => 'publisher.example' });
    const ids = (list) => list.map((eid) => eid.uids[0].id);

    it('returns the value itself with a no-op mergeBack where the data is not an object', function() {
      [null, undefined, 5, 'x'].forEach((value) => {
        const scope = rule().writeScopeFor('rtd', 'unpaired', value);
        expect(scope.version).to.equal(value);
        expect(() => scope.mergeBack()).to.not.throw();
      });
    });

    it('gives the data itself and a mergeBack with no effect where nothing names terms', function() {
      const data = { ortb2: { user: { eids: [entry('open')] } } };
      const before = deepClone(data);
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      expect(scope.version).to.equal(data);
      scope.mergeBack();
      expect(data).to.deep.equal(before);
    });

    it('gives a paired receiver the data itself so its writes reach the real data', function() {
      const data = { ortb2: { user: { eids: [entry('open'), entry('closed', [TERMS])] } } };
      const scope = rule().writeScopeFor('rtd', 'paired', data);
      expect(scope.version).to.equal(data);
      scope.version.ortb2.user.eids.push(entry('mine'));
      scope.mergeBack();
      expect(ids(data.ortb2.user.eids)).to.deep.equal(['open', 'closed', 'mine']);
    });

    it('leaves the hidden element out of an unpaired version and keeps it in the real data after mergeBack', function() {
      const closed = entry('closed', [TERMS]);
      const data = { ortb2: { user: { eids: [entry('open'), closed] } } };
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      expect(scope.version).to.not.equal(data);
      expect(ids(scope.version.ortb2.user.eids)).to.deep.equal(['open']);
      expect(scope.version.ortb2.user.eids).to.not.include(closed);
      scope.mergeBack();
      expect(ids(data.ortb2.user.eids)).to.deep.equal(['open', 'closed']);
      expect(data.ortb2.user.eids).to.include(closed);
    });

    it('gives an empty copy where the data itself names terms the receiver may not have', function() {
      const data = { source: '51d.es', ext: { tdl: [TERMS] }, uids: [{ id: 'closed', atype: 1 }] };
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      expect(scope.version).to.not.equal(data);
      expect(scope.version).to.deep.equal({});
      scope.version.added = 1;
      expect(() => scope.mergeBack()).to.not.throw();
      // the real data keeps its own hidden contents
      expect(data.ext.tdl).to.deep.equal([TERMS]);
    });

    it('fault 1: an object the receiver writes naming terms cannot expose a hidden sibling, which survives', function() {
      const closed = entry('closed', [TERMS]);
      const data = { ortb2: { user: { eids: [entry('open'), closed], name: 'u' } } };
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      // the hidden sibling is nowhere in the receiver's version
      expect(ids(scope.version.ortb2.user.eids)).to.deep.equal(['open']);
      expect(scope.version.ortb2.user.eids).to.not.include(closed);
      // the receiver writes its own object that names terms
      scope.version.ortb2.user.mine = { ext: { tdl: [TERMS] }, secret: 1 };
      // that write gives it no access to the hidden sibling
      expect(scope.version.ortb2.user.eids).to.not.include(closed);
      scope.mergeBack();
      // the hidden element is still in the real data, and the receiver's write is applied
      expect(data.ortb2.user.eids).to.include(closed);
      expect(ids(data.ortb2.user.eids)).to.deep.equal(['open', 'closed']);
      expect(data.ortb2.user.mine).to.deep.equal({ ext: { tdl: [TERMS] }, secret: 1 });
    });

    it('fault 2: a receiver push and reorder keeps the hidden array item exactly once', function() {
      const closed = entry('closed', [TERMS]);
      const data = { ortb2: { user: { eids: [entry('a'), closed, entry('b')] } } };
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      expect(ids(scope.version.ortb2.user.eids)).to.deep.equal(['a', 'b']);
      scope.version.ortb2.user.eids.push(entry('mine'));
      scope.version.ortb2.user.eids.reverse();
      scope.mergeBack();
      const result = ids(data.ortb2.user.eids);
      expect(result.filter((id) => id === 'closed')).to.have.length(1);
      expect(result).to.have.members(['a', 'b', 'mine', 'closed']);
      expect(result).to.have.length(4);
      expect(data.ortb2.user.eids).to.include(closed);
    });

    it('fault 3: replacing a copied container keeps a deeper hidden element', function() {
      const closed = entry('closed', [TERMS]);
      const data = { ortb2: { user: { id: 'u', eids: [entry('open'), closed] } } };
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      // the receiver throws away the whole user object and writes a fresh one
      scope.version.ortb2.user = { id: 'fresh', eids: [entry('mine')] };
      scope.mergeBack();
      // the receiver's replacement is there
      expect(data.ortb2.user.id).to.equal('fresh');
      // but the hidden element deeper inside the replaced container survives, appended once
      expect(data.ortb2.user.eids).to.include(closed);
      expect(ids(data.ortb2.user.eids)).to.have.members(['mine', 'closed']);
      expect(data.ortb2.user.eids.filter((eid) => eid === closed)).to.have.length(1);
    });

    it('fault 4: a copied container keeps its prototype and non-enumerable keys through write and mergeBack', function() {
      const proto = { kind: 'user' };
      const user = Object.create(proto);
      user.eids = [entry('open'), entry('closed', [TERMS])];
      Object.defineProperty(user, 'hidden', { value: 'h', enumerable: false, configurable: true, writable: true });
      const data = { ortb2: { user } };
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      // the version's copy carries the prototype and the non-enumerable key
      expect(scope.version.ortb2.user).to.not.equal(user);
      expect(Object.getPrototypeOf(scope.version.ortb2.user)).to.equal(proto);
      expect(scope.version.ortb2.user.hidden).to.equal('h');
      scope.version.ortb2.user.eids.push(entry('mine'));
      scope.mergeBack();
      // the real object is reconciled in place, keeping its prototype and non-enumerable key
      expect(data.ortb2.user).to.equal(user);
      expect(Object.getPrototypeOf(data.ortb2.user)).to.equal(proto);
      expect(data.ortb2.user.kind).to.equal('user');
      expect(data.ortb2.user.hidden).to.equal('h');
      expect(ids(data.ortb2.user.eids)).to.deep.equal(['open', 'closed', 'mine']);
    });

    it('fault 5: data that refers back to itself keeps its shape through the version and mergeBack', function() {
      const user = { eids: [entry('open'), entry('closed', [TERMS])] };
      user.self = user;
      const data = { ortb2: { user } };
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      expect(scope.version.ortb2.user.self).to.equal(scope.version.ortb2.user);
      expect(ids(scope.version.ortb2.user.eids)).to.deep.equal(['open']);
      scope.version.ortb2.user.eids.push(entry('mine'));
      scope.mergeBack();
      expect(data.ortb2.user.self).to.equal(data.ortb2.user);
      expect(ids(data.ortb2.user.eids)).to.deep.equal(['open', 'closed', 'mine']);
    });

    it('fault 6: a throwing getter does not throw during build or mergeBack', function() {
      const closed = entry('closed', [TERMS]);
      const unreadable = { source: 'x' };
      Object.defineProperty(unreadable, 'ext', { enumerable: true, get: () => { throw new Error('getter'); } });
      const data = { ortb2: { user: { eids: [entry('open'), closed, unreadable] } } };
      let scope;
      expect(() => { scope = rule().writeScopeFor('rtd', 'unpaired', data); }).to.not.throw();
      // both the withheld element and the one whose terms cannot be read are gone from the version
      expect(ids(scope.version.ortb2.user.eids)).to.deep.equal(['open']);
      scope.version.ortb2.user.eids.push(entry('mine'));
      expect(() => scope.mergeBack()).to.not.throw();
      // both hidden ones survive in the real data, with the receiver's write.
      // indexOf is used rather than chai include, which reads every property to
      // build its message and would itself trip the throwing getter.
      expect(data.ortb2.user.eids.indexOf(closed)).to.be.greaterThan(-1);
      expect(data.ortb2.user.eids.indexOf(unreadable)).to.be.greaterThan(-1);
      expect(ids(data.ortb2.user.eids.filter((eid) => eid !== unreadable))).to.have.members(['open', 'closed', 'mine']);
    });

    it('reaches the real data through both a shared part and a copied part', function() {
      const closed = entry('closed', [TERMS]);
      const data = { ortb2: { site: { page: 'p' }, user: { eids: [entry('open'), closed] } } };
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      // site holds no hidden element, so it is shared with the real data
      expect(scope.version.ortb2.site).to.equal(data.ortb2.site);
      // user is on the path to the hidden element, so it is a copy
      expect(scope.version.ortb2.user).to.not.equal(data.ortb2.user);
      // a write through the shared part reaches the real data at once
      scope.version.ortb2.site.keywords = 'k';
      expect(data.ortb2.site.keywords).to.equal('k');
      // a write through the copied part reaches the real data after mergeBack
      scope.version.ortb2.user.eids.push(entry('mine'));
      scope.mergeBack();
      expect(data.ortb2.site.keywords).to.equal('k');
      expect(ids(data.ortb2.user.eids)).to.have.members(['open', 'closed', 'mine']);
    });

    it('keeps a hidden element deeper inside an array item the module rebuilds', function() {
      const hidden = { seg: 1, ext: { tdl: [TERMS] } };
      const adUnits = [{ code: 'slot', ortb2Imp: { ext: { data: hidden, other: 1 } } }];
      const scope = rule().writeScopeFor('rtd', 'unpaired', adUnits);
      expect(scope.version[0].ortb2Imp.ext.data).to.equal(undefined);
      // the module rebuilds the ad unit from what it was handed (a common idiom)
      scope.version[0] = { code: 'slot', ortb2Imp: { ext: { enriched: 1 } } };
      scope.mergeBack();
      // the hidden element is still somewhere in the real ad units
      const found = adUnits.some((adUnit) => adUnit && adUnit.ortb2Imp && adUnit.ortb2Imp.ext && adUnit.ortb2Imp.ext.data === hidden);
      expect(found).to.equal(true);
      // the module's rebuilt ad unit is there too
      expect(adUnits.some((adUnit) => adUnit.ortb2Imp && adUnit.ortb2Imp.ext && adUnit.ortb2Imp.ext.enriched === 1)).to.equal(true);
    });

    it('removes a copied container the module deletes, with the hidden element inside it', function() {
      const hidden = { x: 1, ext: { tdl: [TERMS] } };
      const data = { a: { inner: { data: hidden, other: 2 } }, keep: 1 };
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      // the module deletes the whole container it could see, so all of it goes
      delete scope.version.a;
      scope.mergeBack();
      expect(data).to.not.have.property('a');
      expect(occurrences(data, hidden)).to.equal(0);
      expect(data.keep).to.equal(1);
    });

    it('keeps a hidden element the module was not given where it writes the container that held it', function() {
      const hidden = { x: 1, ext: { tdl: [TERMS] } };
      const data = { a: { data: hidden, other: 2 } };
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      scope.version.a.other = 3;
      scope.mergeBack();
      expect(data.a).to.deep.equal({ data: hidden, other: 3 });
    });

    it('does not undo another module writing the same copied container', function() {
      const r = rule();
      const data = { user: { eids: [entry('open'), entry('closed', [TERMS])], name: 'u' } };
      const first = r.writeScopeFor('rtd', 'unpaired', data);
      const second = r.writeScopeFor('rtd', 'unpaired', data);
      // both modules were handed their own version before either merged back
      first.version.user.fromFirst = 1;
      first.version.user.eids.push(entry('a'));
      second.version.user.fromSecond = 2;
      second.version.user.eids.push(entry('b'));
      first.mergeBack();
      second.mergeBack();
      // both modules' writes land, and the hidden element is kept once
      expect(data.user.fromFirst).to.equal(1);
      expect(data.user.fromSecond).to.equal(2);
      expect(ids(data.user.eids)).to.have.members(['open', 'closed', 'a', 'b']);
      expect(ids(data.user.eids).filter((id) => id === 'closed')).to.have.length(1);
    });

    it('does not loop forever salvaging a copied container that refers back to itself', function() {
      const hidden = { ext: { tdl: [TERMS] } };
      const cycle = { data: hidden };
      cycle.self = cycle;
      const data = { holder: cycle, keep: 1 };
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      delete scope.version.holder;
      expect(() => scope.mergeBack()).to.not.throw();
      expect(data.keep).to.equal(1);
    });

    const occurrences = (root, target) => {
      let count = 0;
      const seen = new Set();
      const visit = (node) => {
        if (node == null || typeof node !== 'object' || seen.has(node)) return;
        seen.add(node);
        if (node === target) count += 1;
        Object.keys(node).forEach((key) => visit(node[key]));
      };
      visit(root);
      return count;
    };

    it('does not duplicate a hidden element when the module moves a copied container to another key', function() {
      const closed = entry('closed', [TERMS]);
      const data = { user: { eids: [entry('open'), closed], name: 'u' }, keep: 1 };
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      scope.version.user2 = scope.version.user;
      delete scope.version.user;
      scope.mergeBack();
      expect(occurrences(data, closed)).to.equal(1);
      expect(data.user).to.equal(undefined);
      expect(data.user2.eids.indexOf(closed)).to.be.greaterThan(-1);
    });

    it('moves no hidden element where the module overwrites a copied slot with another copied one', function() {
      const w = { seg: 'secret', ext: { tdl: [TERMS] } };
      const p = { v: 1, ext: { tdl: [TERMS] } };
      const data = { user: { id: 'u', holder: { data: w } }, site: { id: 's', holder: { priv: p } } };
      const scope = rule().writeScopeFor('rtd', 'unpaired', data);
      scope.version.user = scope.version.site;
      expect(() => scope.mergeBack()).to.not.throw();
      // site's container now stands in both places, and user's hidden element,
      // replaced by an existing container rather than a new value, goes
      expect(data.user).to.equal(data.site);
      expect(occurrences(data, w)).to.equal(0);
      expect(data.site.holder.priv).to.equal(p);
    });

    it('gives a receiver the same copy of a container each time, and another receiver its own', function() {
      const r = rule();
      const data = { user: { eids: [entry('open'), entry('closed', [TERMS])] } };
      const first = r.writeScopeFor('rtd', 'unpaired', data);
      const kept = first.version.user;
      first.mergeBack();
      const second = r.writeScopeFor('rtd', 'unpaired', data);
      expect(second.version.user).to.equal(kept);
      expect(second.version.user.eids.map((eid) => eid.uids[0].id)).to.deep.equal(['open']);
      expect(r.writeScopeFor('rtd', 'another', data).version.user).to.not.equal(kept);
    });
  });

  describe('a bidder receiver and its Prebid Server hosts', function() {
    // appnexus is carried to the server host pbs.example, ix is reached only from
    // the page. A bidder's data can go on to a host that carries it, so the bidder
    // and that host must both be paired, as allowedForBidder requires.
    const ruleWith = (paired) => tdlControlFactory({
      dictionary: { [TERMS]: { 'publisher.example': paired } },
      pageDomain: () => 'publisher.example',
      hostsForBidder: (bidder) => bidder === 'appnexus' ? ['s2s:pbs.example'] : [],
    });
    const payload = () => ({ user: { eids: [entry('open'), entry('closed', [TERMS])] } });
    const eidsOf = (seen) => seen.user.eids.map((eid) => eid.uids[0].id);

    it('leaves the labeled element out for a paired bidder behind an unpaired host', function() {
      // appnexus is paired, but its server host pbs.example is not
      expect(eidsOf(ruleWith(['appnexus']).versionFor('bidder', 'appnexus', payload()))).to.deep.equal(['open']);
      expect(eidsOf(ruleWith(['appnexus']).viewFor('bidder', 'appnexus', payload()))).to.deep.equal(['open']);
      const scope = ruleWith(['appnexus']).writeScopeFor('bidder', 'appnexus', payload());
      expect(eidsOf(scope.version)).to.deep.equal(['open']);
    });

    it('gives the labeled element to a paired bidder behind a paired host', function() {
      const rule = ruleWith(['appnexus', 's2s:pbs.example']);
      expect(eidsOf(rule.versionFor('bidder', 'appnexus', payload()))).to.deep.equal(['open', 'closed']);
      expect(eidsOf(rule.viewFor('bidder', 'appnexus', payload()))).to.deep.equal(['open', 'closed']);
      expect(eidsOf(rule.writeScopeFor('bidder', 'appnexus', payload()).version)).to.deep.equal(['open', 'closed']);
    });

    it('gives the labeled element to a paired bidder reached only from the page', function() {
      // ix has no server host, so its own code paired is enough
      expect(eidsOf(ruleWith(['ix']).versionFor('bidder', 'ix', payload()))).to.deep.equal(['open', 'closed']);
    });

    it('does not take a bidder under the type-prefixed code', function() {
      // bidder:appnexus is never listed, the plain code is
      expect(eidsOf(ruleWith(['appnexus', 's2s:pbs.example']).versionFor('bidder', 'appnexus', payload()))).to.deep.equal(['open', 'closed']);
      expect(eidsOf(ruleWith(['bidder:appnexus', 's2s:pbs.example']).versionFor('bidder', 'appnexus', payload()))).to.deep.equal(['open']);
    });
  });

  describe('share', function() {
    const receiversFor = (trees = {}) => ({
      yes: { allowed: () => true, tree: trees.yes },
      no: { allowed: () => false, tree: trees.no },
    });

    it('moves an item of a list that names terms to the receivers that may have it', function() {
      const shared = { site: { page: 'p' }, user: { eids: [entry('open'), entry('closed', [TERMS])] } };
      const receivers = receiversFor();
      share(shared, Object.values(receivers));
      expect(shared).to.deep.equal({ site: { page: 'p' }, user: { eids: [entry('open')] } });
      expect(receivers.yes.tree).to.deep.equal({ user: { eids: [entry('closed', [TERMS])] } });
      expect(receivers.no.tree).to.equal(undefined);
    });

    it('moves an element reached through objects only to the same place', function() {
      const shared = { user: { ext: { data: { segments: ['a'], tdl: [TERMS] }, other: 1 } } };
      const receivers = receiversFor();
      share(shared, Object.values(receivers));
      expect(shared).to.deep.equal({ user: { ext: { other: 1 } } });
      expect(receivers.yes.tree).to.deep.equal({ user: { ext: { data: { segments: ['a'], tdl: [TERMS] } } } });
      expect(receivers.no.tree).to.equal(undefined);
    });

    it('moves the whole item where something inside it names terms', function() {
      const closed = { id: '2', ext: { tdl: [TERMS] } };
      const shared = { user: { data: [{ name: 'provider', segment: [{ id: '1' }, closed] }, { name: 'open', segment: [{ id: '9' }] }] } };
      const receivers = receiversFor();
      share(shared, Object.values(receivers));
      expect(shared).to.deep.equal({ user: { data: [{ name: 'open', segment: [{ id: '9' }] }] } });
      expect(receivers.yes.tree).to.deep.equal({ user: { data: [{ name: 'provider', segment: [{ id: '1' }, closed] }] } });
      expect(receivers.no.tree).to.deep.equal({ user: { data: [{ name: 'provider', segment: [{ id: '1' }] }] } });
    });

    it('takes a list out of the shared data when nothing is left in it', function() {
      const shared = { user: { id: 'u', eids: [entry('closed', [TERMS])] } };
      share(shared, Object.values(receiversFor()));
      expect(shared).to.deep.equal({ user: { id: 'u' } });
    });

    it('lets the data a receiver already has win over what was shared', function() {
      const shared = { user: { ext: { data: { level: 'shared', kept: true, tdl: [TERMS] } } } };
      const receivers = receiversFor({ yes: { user: { ext: { data: { level: 'own' } } }, site: { page: 'p' } } });
      share(shared, Object.values(receivers));
      expect(receivers.yes.tree).to.deep.equal({
        user: { ext: { data: { level: 'own', kept: true, tdl: [TERMS] } } },
        site: { page: 'p' },
      });
    });

    it('moves everything where the shared data itself names terms', function() {
      const shared = { ext: { tdl: [TERMS] }, user: { id: 'u' } };
      const receivers = receiversFor();
      share(shared, Object.values(receivers));
      expect(shared).to.deep.equal({});
      expect(receivers.yes.tree).to.deep.equal({ ext: { tdl: [TERMS] }, user: { id: 'u' } });
      expect(receivers.no.tree).to.equal(undefined);
    });

    it('leaves shared data that names no terms as it was', function() {
      const shared = { site: { page: 'p' }, user: { eids: [entry('open')], data: [{ name: 'n', segment: [{ id: '1' }] }] } };
      const before = deepClone(shared);
      const eids = shared.user.eids;
      const receivers = receiversFor();
      share(shared, Object.values(receivers));
      expect(shared).to.deep.equal(before);
      expect(shared.user.eids).to.equal(eids);
      expect(receivers.yes.tree).to.equal(undefined);
    });
  });

  describe('the hooks', function() {
    let control;
    // publisher.example lists bidder "yes" and the server host for both terms
    // documents. Bidder "no" is in neither list. Bidder "silent" is absent too.
    const DICTIONARY = {
      [TERMS]: { 'publisher.example': ['yes', 's2s:pbs.example'] },
      [OTHER_TERMS]: { 'publisher.example': ['yes'] },
    };
    const fragmentsWith = (...eids) => ({ global: { site: { page: 'p' }, user: { eids } }, bidder: {} });
    const apply = (adUnits, ortb2Fragments) => control.applyToRequest(() => ortb2Fragments, adUnits, 0, 'auction', 1000, [], ortb2Fragments);

    // An s2s configuration with a single host and the bidders it carries, used
    // to drive the module's own working out of the hosts for a bidder.
    const s2sConfigFor = (host, bidders, extra = {}) => ({
      accountId: 'a',
      enabled: true,
      endpoint: `https://${host}/openrtb2/auction`,
      bidders,
      ...extra,
    });

    beforeEach(function() {
      control = tdlControlFactory({
        dictionary: DICTIONARY,
        pageDomain: () => 'publisher.example',
      });
    });

    afterEach(function() {
      config.resetConfig();
    });

    describe('for the request', function() {
      it('passes an element that names terms only to a listed receiver', function() {
        const adUnits = adUnitsFor('yes', 'no', 'silent');
        const fragments = fragmentsWith(entry('open'), entry('closed', [TERMS]));
        apply(adUnits, fragments);
        expect(fragments.global).to.deep.equal({ site: { page: 'p' }, user: { eids: [entry('open')] } });
        expect(fragments.bidder).to.deep.equal({ yes: { user: { eids: [entry('closed', [TERMS])] } } });
      });

      it('needs the receiver listed for every terms document the element names', function() {
        const adUnits = adUnitsFor('yes');
        const fragments = fragmentsWith(entry('one', [TERMS]), entry('both', [TERMS, OTHER_TERMS]), entry('server', ['https://unlisted.example/t.txt']));
        apply(adUnits, fragments);
        // "yes" is listed for both TERMS and OTHER_TERMS, so it keeps both of
        // those. The element naming an unlisted terms document goes to no one.
        expect(fragments.bidder.yes.user.eids).to.deep.equal([entry('one', [TERMS]), entry('both', [TERMS, OTHER_TERMS])]);
        // Every eid named terms, so none is left in the shared data.
        expect(fragments.global.user).to.deep.equal({});
      });

      it('matches the publisher through a parent domain', function() {
        control = tdlControlFactory({ dictionary: DICTIONARY, pageDomain: () => 'www.publisher.example' });
        const fragments = fragmentsWith(entry('closed', [TERMS]));
        apply(adUnitsFor('yes'), fragments);
        expect(fragments.bidder).to.deep.equal({ yes: { user: { eids: [entry('closed', [TERMS])] } } });
      });

      it('matches the publisher when the page is on a non-default port', function() {
        control = tdlControlFactory({ dictionary: DICTIONARY, pageDomain: () => 'publisher.example:8080' });
        const fragments = fragmentsWith(entry('closed', [TERMS]));
        apply(adUnitsFor('yes'), fragments);
        expect(fragments.bidder).to.deep.equal({ yes: { user: { eids: [entry('closed', [TERMS])] } } });
      });

      it('passes it to no one where the publisher is not in the dictionary', function() {
        control = tdlControlFactory({ dictionary: DICTIONARY, pageDomain: () => 'unknown.example' });
        const fragments = fragmentsWith(entry('closed', [TERMS]));
        apply(adUnitsFor('yes'), fragments);
        expect(fragments.bidder).to.deep.equal({});
        expect(fragments.global.user).to.deep.equal({});
      });

      it('withholds a listed receiver named in tdl.deny', function() {
        config.setConfig({ tdl: { deny: { [TERMS]: ['yes'] } } });
        const fragments = fragmentsWith(entry('closed', [TERMS]));
        apply(adUnitsFor('yes'), fragments);
        expect(fragments.bidder).to.deep.equal({});
      });

      it('leaves a request in which nothing names terms as it was', function() {
        const adUnits = adUnitsFor('yes', 'no');
        const fragments = { global: { site: { page: 'p' }, user: { eids: [entry('open')] } }, bidder: { no: { user: { id: 'u' } } } };
        const before = deepClone(fragments);
        const own = fragments.bidder.no;
        apply(adUnits, fragments);
        expect(fragments).to.deep.equal(before);
        expect(fragments.bidder.no).to.equal(own);
      });

      it('hands core the arguments it was given and answers with what core answers', function() {
        const seen = [];
        const result = control.applyToRequest((...args) => { seen.push(args); return 'requests'; }, [], 1, 'a', 2, ['l'], undefined, 'metrics');
        expect(result).to.equal('requests');
        expect(seen).to.deep.equal([[[], 1, 'a', 2, ['l'], undefined, 'metrics']]);
      });
    });

    describe('for Prebid Server', function() {
      const impData = () => ({ ext: { data: { open: 1, closed: { v: 2, tdl: [TERMS] } } } });
      const s2sRequest = () => [{
        bidderCode: 'pbs',
        bids: [],
        adUnitsS2SCopy: [{
          code: 'slot',
          ortb2Imp: impData(),
          bids: [{ bidder: 'yes' }, { bidder: 'no', ortb2Imp: { ext: { own: 1 } } }],
        }],
      }];

      it('gives a server bidder its copy where its code and the host are listed', function() {
        config.setConfig({ s2sConfig: s2sConfigFor('pbs.example', ['yes', 'no']) });
        const requests = s2sRequest();
        control.applyToImps((result) => result, requests);
        const adUnit = requests[0].adUnitsS2SCopy[0];
        expect(adUnit.ortb2Imp).to.deep.equal({ ext: { data: { open: 1 } } });
        // "yes" is listed and the host is listed, so the labeled element reaches
        // it. Prebid Server's eidpermissions then limits it to the listed bidders.
        expect(adUnit.bids[0].ortb2Imp).to.deep.equal({ ext: { data: { closed: { v: 2, tdl: [TERMS] } } } });
        expect(adUnit.bids[1].ortb2Imp).to.deep.equal({ ext: { own: 1 } });
      });

      it('sends nothing that names terms where the host is not listed', function() {
        config.setConfig({ s2sConfig: s2sConfigFor('other.example', ['yes', 'no']) });
        const requests = s2sRequest();
        control.applyToImps((result) => result, requests);
        const adUnit = requests[0].adUnitsS2SCopy[0];
        expect(adUnit.ortb2Imp).to.deep.equal({ ext: { data: { open: 1 } } });
        // The server bidder had no impression data of its own and is given none,
        // so nothing that names terms reaches it.
        expect(adUnit.bids[0].ortb2Imp).to.equal(undefined);
      });

      // Request-level data a listed server bidder may have still reaches the host
      // only where the host is listed too, because Prebid Server's premerge turns
      // per-bidder eids into a global eid with eidpermissions.
      const serverSetup = (dictionary) => {
        config.setConfig({ s2sConfig: s2sConfigFor('pbs.example', ['yes']) });
        return tdlControlFactory({ dictionary, pageDomain: () => 'publisher.example' });
      };

      it('sends a listed host the request eid with eidpermissions naming only the listed bidders', function() {
        control = serverSetup({ [TERMS]: { 'publisher.example': ['yes', 's2s:pbs.example'] } });
        const fragments = fragmentsWith(entry('labeled', [TERMS]));
        apply(adUnitsFor('yes'), fragments);
        const premerged = premergeFpd(fragments, ['yes']);
        expect(deepAccess(premerged.global, 'user.ext.eids')).to.deep.equal([entry('labeled', [TERMS])]);
        expect(deepAccess(premerged.global, 'ext.prebid.data.eidpermissions')).to.deep.equal([{ source: '51d.es', bidders: ['yes'] }]);
      });

      it('keeps the request eid out of a host that is not listed, even for a listed bidder', function() {
        control = serverSetup({ [TERMS]: { 'publisher.example': ['yes'] } });
        const fragments = fragmentsWith(entry('labeled', [TERMS]));
        apply(adUnitsFor('yes'), fragments);
        const premerged = premergeFpd(fragments, ['yes']);
        expect(deepAccess(premerged.global, 'user.ext.eids')).to.equal(undefined);
        expect(deepAccess(premerged.global, 'ext.prebid.data.eidpermissions')).to.equal(undefined);
      });

      it('removes from a client bidder copy what that bidder may not have', function() {
        const requests = [
          { bidderCode: 'yes', bids: [{ bidder: 'yes', ortb2Imp: impData() }] },
          { bidderCode: 'no', bids: [{ bidder: 'no', ortb2Imp: impData() }] },
        ];
        control.applyToImps((result) => result, requests);
        expect(requests[0].bids[0].ortb2Imp).to.deep.equal(impData());
        expect(requests[1].bids[0].ortb2Imp).to.deep.equal({ ext: { data: { open: 1 } } });
      });
    });

    // These read the configured Prebid Server hosts and bidders from the real
    // s2s configuration, not an injected function, so each works out the hosts
    // for a bidder the way the module does in a page.
    describe('with more than one host, reaching each host', function() {
      let sandbox;

      beforeEach(function() {
        sandbox = sinon.createSandbox();
        config.setConfig({ floors: { enabled: false } });
        sandbox.stub(redactorModule, 'redactor').callsFake(() => ({
          ortb2: (o) => o,
          bidRequest: (o) => o,
        }));
      });

      afterEach(function() {
        sandbox.restore();
      });

      it('keeps a labeled request eid out of an unlisted host that carries one of two server bidders', function() {
        // Host H1 (unlisted.example) carries bidder "x". Host H2 (pbs.example) is
        // listed and carries bidder "y". Both bidders are listed. The eid may go
        // to H2 for "y", but must not reach H1 for "x".
        config.setConfig({
          s2sConfig: [
            { accountId: 'a', enabled: true, endpoint: 'https://unlisted.example/openrtb2/auction', bidders: ['x'] },
            { accountId: 'a', enabled: true, endpoint: 'https://pbs.example/openrtb2/auction', bidders: ['y'] },
          ],
        });
        control = tdlControlFactory({
          dictionary: { [TERMS]: { 'publisher.example': ['x', 'y', 's2s:pbs.example'] } },
          pageDomain: () => 'publisher.example',
        });
        const fragments = fragmentsWith(entry('labeled', [TERMS]));
        apply(adUnitsFor('x', 'y'), fragments);

        const toH1 = premergeFpd(deepClone(fragments), ['x']);
        expect(deepAccess(toH1.global, 'user.ext.eids')).to.equal(undefined);
        expect(deepAccess(toH1.global, 'ext.prebid.data.eidpermissions')).to.equal(undefined);

        const toH2 = premergeFpd(deepClone(fragments), ['y']);
        expect(deepAccess(toH2.global, 'user.ext.eids')).to.deep.equal([entry('labeled', [TERMS])]);
        expect(deepAccess(toH2.global, 'ext.prebid.data.eidpermissions')).to.deep.equal([{ source: '51d.es', bidders: ['y'] }]);
      });

      it('keeps a listed bidder labeled data out of an unlisted host that allows unknown bidder codes', function() {
        // The host is unlisted but sets allowUnknownBidderCodes, so it forwards
        // every bidder's own fragment in ext.prebid.bidderconfig. A listed client
        // bidder "yes" with a labeled element of its own must not reach it.
        const s2sConfig = {
          accountId: 'a',
          enabled: true,
          endpoint: 'https://unlisted.example/openrtb2/auction',
          bidders: [],
          allowUnknownBidderCodes: true,
        };
        config.setConfig({ s2sConfig });
        control = tdlControlFactory({
          dictionary: { [TERMS]: { 'publisher.example': ['yes'] } },
          pageDomain: () => 'publisher.example',
        });
        const fragments = {
          global: { site: { page: 'p' } },
          bidder: { yes: { user: { ext: { data: { closed: { v: 1, tdl: [TERMS] } } } } } },
        };
        apply(adUnitsFor('yes'), fragments);

        const s2sBidRequest = { s2sConfig: config.getConfig('s2sConfig'), ortb2Fragments: fragments };
        const bidderRequest = {
          bidderCode: 'yes',
          auctionId: 'a1',
          bidderRequestId: 'br1',
          timeout: 1000,
          ortb2: {},
          bids: [{ bidId: 'b1', bid_id: 'b1', bidder: 'yes', adUnitCode: 'slot', params: {}, mediaTypes: { banner: { sizes: [[300, 250]] } } }],
        };
        const adUnit = { code: 'slot', adUnitId: 'au1', mediaTypes: { banner: { sizes: [[300, 250]] } }, bids: [{ bid_id: 'b1', bidder: 'yes', params: {} }] };
        const request = buildPBSRequest(s2sBidRequest, [deepClone(bidderRequest)], [deepClone(adUnit)], ['yes']);

        const bidderConfigs = deepAccess(request, 'ext.prebid.bidderconfig') || [];
        const yesConfig = bidderConfigs.find((cfg) => (cfg.bidders || []).includes('yes'));
        expect(deepAccess(yesConfig, 'config.ortb2.user.ext.data.closed')).to.equal(undefined);
      });
    });
  });

  describe('the rule in core', function() {
    it('has its hooks in force at load with no call to make, and nothing passes under the empty inlined dictionary', function() {
      // Importing src/tdlControl.js puts the before and after hooks in at load.
      expect(adapterManager.makeBidRequests.getHooks().length).to.be.greaterThan(1);
      // The committed dictionary names no receiver, so the rule fails closed.
      expect(Object.values(TDL_DICTIONARY).every((byPublisher) => Object.keys(byPublisher).length === 0)).to.equal(true);
    });
  });
});
