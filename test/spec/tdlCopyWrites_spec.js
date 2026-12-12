// A copy core built for a module (versionFor, or an analytics adapter's copy
// taken at hand-off) that the module changes and writes back into its live
// view, or passes on, as it would write core's own object without the rule.
// Under the write rule its changes to what it could see reach core's object,
// and the elements withheld from it stay.
import { expect } from 'chai';
import * as events from 'src/events.js';
import { clearEvents } from 'src/events.js';
import { EVENTS } from 'src/constants.js';
import adapterManager from 'src/adapterManager.js';
import { tdlControl, tdlControlFactory } from 'src/tdlControl.js';
import { coreObjectOf, isLiveView } from 'src/tdlLiveView.js';
import AnalyticsAdapter, { setDebounceDelay } from '../../libraries/analyticsAdapter/AnalyticsAdapter.js';

const T = 'https://terms.example/copy-writes.txt';
const rule = () => tdlControlFactory({ dictionary: { [T]: { 'publisher.example': ['paired', 'analytics:copypaired'] } }, pageDomain: () => 'publisher.example' });
const lab = (id) => ({ source: 'l.example', id, ext: { tdl: [T] } });
const plain = (id) => ({ source: 'p.example', id });
const coreBid = () => ({ adId: 'a1', cpm: 1, gone: 'x', meta: { m: 1 }, ext: { eids: [plain(1), lab(2)] } });
const ids = (list) => list.map((e) => e.id);
const after = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('TDL, a copy core built for a module, written back by the module', function () {
  // The module's changes: a key it adds, a key it changes, a key it takes
  // out, and an item it adds to a list it could see part of.
  function change(copy) {
    copy.note = 'mine';
    copy.cpm = 2;
    delete copy.gone;
    copy.ext.eids.push(plain(3));
  }

  function expectMerged(holder, real) {
    expect(holder.bid).to.equal(real, 'core keeps its own object at the key');
    expect(isLiveView(holder.bid)).to.equal(false);
    expect(real.note).to.equal('mine', 'a key the module added reaches core');
    expect(real.cpm).to.equal(2, 'a key the module changed reaches core');
    expect('gone' in real).to.equal(false, 'a key the module took out goes');
    expect(ids(real.ext.eids)).to.have.members([1, 2, 3]);
    expect(real.ext.eids.find((e) => e.id === 2).ext.tdl).to.eql([T], 'the withheld eid stays');
    expect(real.ext.eids.some(isLiveView)).to.equal(false);
  }

  it('a versionFor copy written into the module\'s live view takes the module\'s changes into core\'s object', function () {
    const r = rule();
    const real = coreBid();
    const holder = { bid: real };
    const copy = r.versionFor('bidder', 'other', real);
    expect(copy).to.not.equal(real);
    expect(JSON.stringify(copy)).to.not.include('l.example');
    change(copy);
    r.liveViewFor('bidder', 'other', holder).bid = copy;
    expectMerged(holder, real);
  });

  it('a versionFor copy passed on as the module\'s value (liveResolveFor) takes the module\'s changes into core\'s object', function () {
    const r = rule();
    const real = coreBid();
    const copy = r.versionFor('bidder', 'other', real);
    change(copy);
    const holder = { bid: r.liveResolveFor('bidder', 'other', copy, real) };
    expectMerged(holder, real);
  });

  it('a versionFor copy written back keeps what core wrote after the copy was built, where the module left it', function () {
    const r = rule();
    const real = coreBid();
    const holder = { bid: real };
    const copy = r.versionFor('bidder', 'other', real);
    real.cpm = 5;
    real.meta = { m: 2 };
    copy.note = 'mine';
    r.liveViewFor('bidder', 'other', holder).bid = copy;
    expect(holder.bid).to.equal(real);
    expect(real.note).to.equal('mine');
    expect(real.cpm).to.equal(5);
    expect(real.meta).to.eql({ m: 2 });
    expect(ids(real.ext.eids)).to.eql([1, 2]);
  });

  describe('an analytics adapter\'s copy, taken at hand-off', function () {
    let sandbox, adapter;
    beforeEach(() => {
      sandbox = sinon.createSandbox();
      clearEvents();
      setDebounceDelay(0);
    });
    afterEach(() => {
      adapter?.disableAnalytics();
      delete adapterManager.analyticsRegistry.copyunpaired;
      sandbox.restore();
      clearEvents();
    });

    it('changed and written into the adapter\'s live view, takes the adapter\'s changes into core\'s object', async function () {
      const r = rule();
      sandbox.stub(tdlControl, 'versionFor').callsFake(r.versionFor);
      let copy;
      adapter = new AnalyticsAdapter({ url: 'https://analytics.example/endpoint', analyticsType: 'endpoint' });
      adapter.track = (tracked) => {
        if (tracked.eventType === EVENTS.BID_WON) {
          copy = tracked.args;
        }
      };
      adapterManager.registerAnalyticsAdapter({ adapter, code: 'copyunpaired' });
      adapterManager.enableAnalytics({ provider: 'copyunpaired' });
      const real = coreBid();
      const holder = { bid: real };
      events.emit(EVENTS.BID_WON, real);
      await after(50);
      expect(copy).to.not.equal(undefined);
      expect(copy).to.not.equal(real);
      expect(JSON.stringify(copy)).to.not.include('l.example');
      expect(coreObjectOf(copy)).to.equal(real, 'the copy is still core\'s bid for identity');
      change(copy);
      r.liveViewFor('analytics', 'copyunpaired', holder).bid = copy;
      expectMerged(holder, real);
      expect(coreObjectOf(copy)).to.equal(real);
    });
  });
});
