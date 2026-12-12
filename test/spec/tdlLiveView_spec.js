// A receiver's live view of core's data: what it leaves out at each read,
// and how a write through it reaches core's data under the write rule.
import { expect } from 'chai';
import { tdlControlFactory } from 'src/tdlControl.js';
import { termsOf, labelDerived } from 'src/tdlDerived.js';
import { coreObjectOf, isLiveView, liveViews } from 'src/tdlLiveView.js';
import { mergeDeep } from 'src/utils.js';

const T = 'https://terms.example/view.txt';
const rule = () => tdlControlFactory({ dictionary: { [T]: { 'publisher.example': ['paired'] } }, pageDomain: () => 'publisher.example' });
const lab = (id) => ({ source: 'l.example', id, ext: { tdl: [T] } });
const plain = (id) => ({ source: 'p.example', id });

describe('TDL, a receiver\'s live view', function () {
  before(() => termsOf({ tdl: [T] }));
  it('hides, follows later writes, passes writes through', function () {
    const r = rule();
    const data = { user: { ext: { eids: [plain(1), lab(2), plain(3)] } }, x: 1 };
    const v = r.liveScopeFor('bidder', 'other', data).version;
    expect(isLiveView(v)).to.equal(true);
    expect(JSON.parse(JSON.stringify(v))).to.eql({ user: { ext: { eids: [plain(1), plain(3)] } }, x: 1 });
    expect(v.user.ext.eids.length).to.equal(2);
    expect(v.user.ext.eids[1].id).to.equal(3);
    expect(v.user).to.equal(v.user);
    expect(coreObjectOf(v.user)).to.equal(data.user);
    data.user.ext.eids.push(lab(4));
    data.later = lab(5);
    expect(JSON.stringify(v)).to.not.include('l.example');
    expect('later' in v).to.equal(false);
    expect(Object.keys(v)).to.eql(['user', 'x']);
    v.user.ext.eids.push(plain(6));
    expect(data.user.ext.eids.map((e) => e.id)).to.eql([1, 2, 3, 4, 6]);
    v.later = 'overwrite';
    expect(data.later.id).to.equal(5);
    delete v.later;
    expect(data.later.id).to.equal(5);
    v.user.ext.eids = v.user.ext.eids.filter((e) => e.id !== 1);
    expect(data.user.ext.eids.map((e) => e.id)).to.eql([3, 6, 2, 4]);
    expect(data.user.ext.eids.some(isLiveView)).to.equal(false);
    v.user.ext.eids.splice(0, 1);
    expect(data.user.ext.eids.map((e) => e.id)).to.eql([6, 2, 4]);
    v.user.ext.eids.unshift(plain(7));
    expect(v.user.ext.eids.map((e) => e.id)).to.eql([7, 6]);
    expect(data.user.ext.eids.filter((e) => !e.ext).map((e) => e.id)).to.eql([7, 6]);
    v.user = { ...v.user, more: true };
    expect(data.user.more).to.equal(true);
    expect(isLiveView(data.user.ext)).to.equal(false);
    const paired = r.liveScopeFor('bidder', 'paired', data).version;
    expect(JSON.stringify(paired)).to.include('l.example');
  });
  it('hides a derived value', function () {
    const r = rule();
    const data = { a: 'derived', b: 'plain' };
    labelDerived(data, 'a', [T]);
    const v = r.liveScopeFor('bidder', 'other', data).version;
    expect(v.a).to.equal(undefined);
    expect(Object.keys(v)).to.eql(['b']);
    expect(r.liveScopeFor('bidder', 'paired', data).version.a).to.equal('derived');
  });

  describe('an element labeled in place after the view was made', function () {
    const OTHER = 'https://terms.example/view-other.txt';
    const allowed = (terms) => terms.every((t) => t === T);
    const has = (value, text) => JSON.stringify(value).includes(text);

    it('hides what a view kept of the element reads', function () {
      const data = { device: { ua: 'ua', ext: {} } };
      const v = liveViews(allowed).viewOf(data);
      const kept = v.device;
      mergeDeep(data, { device: { tdl: [OTHER], ext: { vendorDeviceId: 'secret' } } });
      expect(v.device).to.equal(undefined);
      expect(has(kept, 'secret')).to.equal(false);
      expect(Object.keys(kept)).to.eql([]);
      expect(kept.ua).to.equal(undefined);
    });

    it('hides what a view kept below the element reads', function () {
      const data = { user: { data: [{ name: 'p', segment: [{ id: 's1' }] }] } };
      const v = liveViews(allowed).viewOf(data);
      const segments = v.user.data[0].segment;
      mergeDeep(data.user.data[0], { tdl: [OTHER] });
      data.user.data[0].segment.push({ id: 'later' });
      expect(v.user.data.length).to.equal(0);
      expect(segments.length).to.equal(0);
      expect(has(segments, 'later')).to.equal(false);
    });

    it('takes no write through such a view', function () {
      const data = { device: { ua: 'ua' } };
      const v = liveViews(allowed).viewOf(data);
      const kept = v.device;
      data.device.tdl = [OTHER];
      kept.ua = 'mine';
      delete kept.tdl;
      expect(data.device).to.eql({ ua: 'ua', tdl: [OTHER] });
    });

    it('still reads an element paired for the receiver', function () {
      const data = { device: { ua: 'ua' } };
      const v = liveViews(allowed).viewOf(data);
      const kept = v.device;
      data.device.tdl = [T];
      expect(kept.ua).to.equal('ua');
      expect(coreObjectOf(kept)).to.equal(data.device);
    });
  });

  describe('a list the receiver replaces with a deep copy', function () {
    const OTHER = 'https://terms.example/view-other.txt';
    const allowed = (terms) => terms.every((t) => t === T);

    it('keeps an element left out of an item where another item is left out', function () {
      const L = { id: 'L', tdl: [OTHER] };
      const M = { id: 'M', tdl: [OTHER] };
      const data = { list: [L, { id: 'X', m: M }] };
      const v = liveViews(allowed).viewOf(data);
      v.list = JSON.parse(JSON.stringify(v.list));
      expect(data.list).to.include(L);
      expect(data.list.find((item) => item.id === 'X').m).to.equal(M);
    });
  });

  describe('an object the receiver puts in place of one holding a left out element', function () {
    const OTHER = 'https://terms.example/view-other.txt';
    const allowed = (terms) => terms.every((t) => t === T);

    it('keeps the left out element at its key over the receiver\'s value', function () {
      const D = { tdl: [OTHER], ua: 'theirs' };
      const data = { ortb2: { device: D, site: { page: 'p' } } };
      const v = liveViews(allowed).viewOf(data);
      v.ortb2 = { site: { page: 'q' }, device: { ua: 'mine' } };
      expect(data.ortb2.device).to.equal(D);
      expect(data.ortb2.site.page).to.equal('q');
    });
  });

  describe('an item the receiver puts in a list in front of others', function () {
    const OTHER = 'https://terms.example/view-other.txt';
    const allowed = (terms) => terms.every((t) => t === T);

    it('gets no left out element of the item it moves up', function () {
      const M = { id: 'M', tdl: [OTHER] };
      const L = { id: 'L', tdl: [OTHER] };
      const X = { id: 'X', m: M };
      const data = { list: [L, X] };
      const v = liveViews(allowed).viewOf(data);
      v.list.unshift({ id: 'Z' });
      expect(data.list.filter((item) => item.id === 'X').length).to.equal(1);
      expect(data.list.find((item) => item.id === 'Z').m).to.equal(undefined);
      expect(X.m).to.equal(M);
    });

    it('gets none from splice with items either', function () {
      const M = { id: 'M', tdl: [OTHER] };
      const X = { id: 'X', m: M };
      const data = { list: [{ id: 'A' }, X] };
      const v = liveViews(allowed).viewOf(data);
      v.list.splice(1, 0, { id: 'Z' });
      expect(data.list.find((item) => item.id === 'Z').m).to.equal(undefined);
      expect(data.list.map((item) => item.id)).to.eql(['A', 'Z', 'X']);
    });

    it('still keeps the left out element of an item it replaces', function () {
      const M = { id: 'M', tdl: [OTHER] };
      const data = { list: [{ id: 'X', m: M }] };
      const v = liveViews(allowed).viewOf(data);
      v.list[0] = { id: 'Y' };
      expect(data.list[0].m).to.equal(M);
    });
  });
});
