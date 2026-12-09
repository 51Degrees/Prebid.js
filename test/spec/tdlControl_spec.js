import adapterManager from 'src/adapterManager.js';
import { config } from 'src/config.js';
import { deepAccess, deepClone } from 'src/utils.js';
import { TDL_DICTIONARY } from 'src/tdlDictionary.js';
import { premergeFpd } from 'modules/prebidServerBidAdapter/bidderConfig.js';
import { buildPBSRequest } from 'modules/prebidServerBidAdapter/ortbConverter.js';
import * as redactorModule from 'src/activities/redactor.js';
import {
  prune,
  share,
  tdlControl,
  tdlControlFactory,
  termsOf,
  view,
} from 'src/tdlControl.js';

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

    it('shares one version between receivers of a group and builds one version per group', function() {
      const r = rule();
      const data = payload();
      const firstUnpaired = r.versionFor('analytics', 'one', data);
      const secondUnpaired = r.versionFor('analytics', 'two', data);
      const paired = r.versionFor('analytics', 'paired', data);
      expect(firstUnpaired).to.equal(secondUnpaired);
      expect(ids(firstUnpaired)).to.deep.equal(['open']);
      expect(paired).to.not.equal(firstUnpaired);
      expect(ids(paired)).to.deep.equal(['open', 'closed', 'both']);
    });

    it('builds a group version once and keeps it for the hand-off', function() {
      const r = rule();
      const data = payload();
      expect(r.versionFor('analytics', 'other', data)).to.equal(r.versionFor('analytics', 'other', data));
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
