import { expect } from 'chai';
import * as events from 'src/events.js';
import * as hook from 'src/hook.js';
import * as adloader from 'src/adloader.js';
import { EVENTS } from 'src/constants.js';
import { auctionManager } from 'src/auctionManager.js';
import { getGlobal } from 'src/prebidGlobal.js';
import { tdlControl, tdlControlFactory } from 'src/tdlControl.js';
import { medianetRtdModule } from 'modules/medianetRtdProvider.js';
import { createRtdSubmodule } from 'modules/humansecurityMalvDefenseRtdProvider.js';
import { onBidResponseEvent as mileOnBidResponse } from 'modules/mileRtdProvider.js';

// RTD submodules that read shared request data themselves get their own
// version of it, with every element that names terms the submodule and the
// publisher have not agreed left out.

const TERMS = 'https://m4ow.uk/mtm/2.txt';

// An ad unit whose first party data names terms.
const labeledAdUnit = () => ({
  code: 'slot',
  ortb2Imp: { ext: { data: { tdl: [TERMS], segment: 's' } } },
});

describe('RTD submodule reads of shared request data', function () {
  let sandbox;
  let paired;

  beforeEach(function () {
    sandbox = sinon.createSandbox();
    paired = [];
    // The rule is made at each read, so a test can pair a receiver first.
    const rule = () => tdlControlFactory({
      dictionary: { [TERMS]: { 'publisher.example': paired } },
      pageDomain: () => 'www.publisher.example',
      deny: () => ({}),
      hostsForBidder: () => [],
    });
    sandbox.stub(tdlControl, 'versionFor').callsFake((...args) => rule().versionFor(...args));
    // A read is a live view once a label has been seen on the page.
    sandbox.stub(tdlControl, 'liveScopeFor').callsFake((...args) => rule().liveScopeFor(...args));
  });

  afterEach(function () {
    sandbox.restore();
  });

  describe('medianet', function () {
    let savedAdUnits;

    beforeEach(function () {
      savedAdUnits = getGlobal().adUnits;
      getGlobal().adUnits = [labeledAdUnit()];
      window.mnjs = { que: [], loaded: true };
      window.mnjs.setData = sandbox.spy();
      window.mnjs.getTargetingData = sandbox.spy();
    });

    afterEach(function () {
      getGlobal().adUnits = savedAdUnits;
      window.mnjs = {};
    });

    const handedGlobal = () => {
      medianetRtdModule.init({ params: { cid: 'customer_id' } });
      window.mnjs.que.pop()();
      return window.mnjs.setData.args[0][0].data.prebidGlobal;
    };

    it('hands its script a global whose ad units leave out unpaired data', function () {
      expect(handedGlobal().adUnits[0].ortb2Imp.ext).to.deep.equal({});
      expect(getGlobal().adUnits[0].ortb2Imp.ext.data.segment).to.equal('s');
    });

    it('hands its script the labeled data where it is paired', function () {
      paired.push('rtd:medianet');
      expect(handedGlobal().adUnits[0].ortb2Imp.ext.data.segment).to.equal('s');
    });

    it('reads the page ad units in its version for targeting', function () {
      medianetRtdModule.getTargetingData(['slot'], {}, {}, {});
      expect(window.mnjs.getTargetingData.args[0][1][0].ortb2Imp.ext).to.deep.equal({});
    });
  });

  describe('humansecurityMalvDefense', function () {
    const VENDOR = 'humansecurityMalvDefenseTdl';
    let billable;
    let onBillable;

    beforeEach(function () {
      sandbox.stub(hook, 'submodule');
      sandbox.stub(adloader, 'preloadExternalScript').callsFake(() => new Promise(() => {}));
      // A name of its own, so billable events from other instances are told apart.
      const internals = createRtdSubmodule(VENDOR);
      internals.beforeInit();
      const definition = hook.submodule.getCall(0).args[1];
      definition.init({ params: { cdnUrl: 'https://cadmus.script.ac/abc1234567890/script.js', protectionMode: 'full' } }, {});
      billable = [];
      onBillable = (event) => {
        if (event.vendor === VENDOR) {
          billable.push(event);
        }
      };
      events.on(EVENTS.BILLABLE_EVENT, onBillable);
    });

    afterEach(function () {
      events.off(EVENTS.BILLABLE_EVENT, onBillable);
    });

    it('bills a winning bid that holds unpaired data under the bid\'s own ids', function () {
      events.emit(EVENTS.BID_WON, {
        auctionId: 'a1',
        transactionId: 't1',
        requestId: 'r1',
        meta: { tdl: [TERMS], segment: 's' },
      });
      expect(billable.map(({ auctionId, transactionId, bidId }) => ({ auctionId, transactionId, bidId })))
        .to.deep.equal([{ auctionId: 'a1', transactionId: 't1', bidId: 'r1' }]);
    });
  });

  describe('mile', function () {
    let snapshotOf;

    beforeEach(function () {
      snapshotOf = sandbox.stub().returns({ adUnitCodes: ['slot'] });
      window.mileRtdRuntimeUtils = { extractAuctionSnapshot: snapshotOf };
      sandbox.stub(auctionManager.index, 'getAuction').returns({
        getAdUnitCodes: () => ['slot'],
        getAdUnits: () => [labeledAdUnit()],
        getBidRequests: () => [],
        getBidsReceived: () => [],
      });
    });

    afterEach(function () {
      delete window.mileRtdRuntimeUtils;
      delete window.mileRtdRuntime;
    });

    it('reads the auction ad units in its version', function () {
      mileOnBidResponse({ adUnitCode: 'slot', auctionId: 'a1' }, {}, {});
      expect(snapshotOf.args[0][0].adUnits[0].ortb2Imp.ext).to.deep.equal({});
    });

    it('writes its targeting onto the auction\'s own ad unit when nothing is labeled', async function () {
      const adUnit = { code: 'slot' };
      auctionManager.index.getAuction.returns({
        getAdUnitCodes: () => ['slot'],
        getAdUnits: () => [adUnit],
        getBidRequests: () => [],
        getBidsReceived: () => [],
      });
      window.mileRtdRuntime = { getMileTargetingByAdUnit: () => ({ slot: 'segA' }) };
      mileOnBidResponse({ adUnitCode: 'slot', auctionId: 'a1' }, {}, {});
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(adUnit.adserverTargeting).to.deep.equal({ mile_rtd: 'segA' });
    });

    it('reads the labeled data where it is paired', function () {
      paired.push('rtd:mile');
      mileOnBidResponse({ adUnitCode: 'slot', auctionId: 'a1' }, {}, {});
      expect(snapshotOf.args[0][0].adUnits[0].ortb2Imp.ext.data.segment).to.equal('s');
    });
  });
});
