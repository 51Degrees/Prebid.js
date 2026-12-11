import { expect } from 'chai';
import * as events from 'src/events.js';
import * as globalUtils from 'src/prebidGlobal.js';
import { config } from 'src/config.js';
import { spec as livewrapped } from 'modules/livewrappedBidAdapter.js';
import yandexAnalytics, { EVENTS_TO_TRACK } from 'modules/yandexAnalyticsAdapter.js';
import { getUserSyncs as mgidUserSyncs } from 'libraries/mgidUtils/mgidUtils.js';
import { medianetRtdModule } from 'modules/medianetRtdProvider.js';
import { labeled, withRule, withUnpairedRule } from '../helpers/tdlReads.js';
import { labeledSeen } from 'src/tdlDerived.js';
import { coreObjectOf, isLiveView } from 'src/tdlLiveView.js';

// Reads that modules and libraries make of shared data themselves, with their
// source as Prebid.js has it. The build binds each read to the module, so a
// module gets its own version under the TDL rule.

describe('reads bound to a module at build time', function () {
  let sandbox;

  beforeEach(function () {
    sandbox = sinon.createSandbox();
  });

  afterEach(function () {
    sandbox.restore();
    config.resetConfig();
  });

  describe('a bidder', function () {
    const bidderRequest = () => ({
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
    });
    const requestedIfa = () => {
      const request = bidderRequest();
      return JSON.parse(livewrapped.buildRequests(request.bids, request).data).ifa;
    };

    beforeEach(function () {
      config.setConfig({ device: labeled({ ifa: 'ifa', w: 300, h: 250 }) });
    });

    it('sends no labeled configuration it is not paired for', function () {
      withUnpairedRule(sandbox);
      expect(requestedIfa()).to.equal(undefined);
    });

    it('sends the labeled configuration where it is paired', function () {
      withRule(sandbox, ['livewrapped']);
      expect(requestedIfa()).to.equal('ifa');
    });
  });

  describe('an analytics adapter', function () {
    const record = (args) => ({ eventType: EVENTS_TO_TRACK[0], args });
    const replayed = () => {
      yandexAnalytics.enableAnalytics({ options: { counters: [123] } });
      return yandexAnalytics.bufferedEvents.filter(({ event }) => event === EVENTS_TO_TRACK[0]);
    };

    beforeEach(function () {
      yandexAnalytics.counters = {};
      yandexAnalytics.counterInitTimeouts = {};
      yandexAnalytics.bufferedEvents = [];
      yandexAnalytics.oneCounterInited = false;
      sandbox.useFakeTimers();
      sandbox.stub(events, 'on');
      sandbox.stub(events, 'getEvents').returns([
        record(labeled({ id: 'labeled' })),
        record({ id: 'open' }),
      ]);
    });

    afterEach(function () {
      yandexAnalytics.bufferedEvents = [];
    });

    it('replays past events with none it is not paired for', function () {
      withUnpairedRule(sandbox);
      expect(replayed().map(({ data }) => data.args.id)).to.deep.equal(['open']);
    });

    it('replays the labeled events where it is paired', function () {
      withRule(sandbox, ['analytics:yandex']);
      expect(replayed().map(({ data }) => data.args.id)).to.deep.equal(['labeled', 'open']);
    });
  });

  describe('a shared library', function () {
    // The number of syncs the library asks for is the userSync setting it reads.
    const syncs = () => mgidUserSyncs({ pixelEnabled: true }, [], {}, {}, {}).length;

    beforeEach(function () {
      config.setConfig({ userSync: labeled({ syncsPerBidder: 2 }) });
    });

    it('reads as the bidder core is running', function () {
      withRule(sandbox, ['mgid']);
      expect(config.runWithBidder('mgid', syncs)).to.equal(2);
      expect(config.runWithBidder('otherBidder', syncs)).to.equal(5);
    });

    it('gets nothing labeled outside any bidder', function () {
      withRule(sandbox, ['mgid']);
      expect(syncs()).to.equal(5);
    });

    it('leaves core\'s own read of the same setting as it is', function () {
      withUnpairedRule(sandbox);
      expect(syncs()).to.equal(5);
      expect(config.getConfig('userSync').syncsPerBidder).to.equal(2);
    });
  });

  describe('with nothing labeled', function () {
    let adUnits;
    let savedAdUnits;

    beforeEach(function () {
      savedAdUnits = globalUtils.getGlobal().adUnits;
      adUnits = [{ code: 'slot', ortb2Imp: { ext: { data: { segment: 's' } } } }];
      globalUtils.getGlobal().adUnits = adUnits;
      window.mnjs = { que: [], loaded: true, setData: sandbox.spy(), getTargetingData: sandbox.spy() };
    });

    afterEach(function () {
      globalUtils.getGlobal().adUnits = savedAdUnits;
      window.mnjs = {};
    });

    it('copies nothing and hands a module its live views of the shared objects themselves, once a label has been seen', function () {
      withUnpairedRule(sandbox);
      medianetRtdModule.init({ params: { cid: 'customer_id' } });
      window.mnjs.que.pop()();
      const handed = window.mnjs.setData.args[0][0].data.prebidGlobal;
      expect(labeledSeen()).to.equal(true);
      expect(isLiveView(handed.adUnits[0])).to.equal(true);
      expect(coreObjectOf(handed.adUnits[0])).to.equal(adUnits[0]);
      expect(handed.adUnits).to.eql(adUnits);
    });
  });
});
