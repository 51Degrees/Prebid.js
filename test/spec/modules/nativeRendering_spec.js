import { expect } from 'chai';
import { getRenderingData } from 'src/adRendering.js';
import { auctionManager } from 'src/auctionManager.js';
import { tdlControl } from 'src/tdlControl.js';
import { MODULE_TYPE_BIDDER } from 'src/activities/modules.js';
import 'modules/nativeRendering.js';

describe('nativeRendering', function () {
  let sandbox;

  beforeEach(function () {
    sandbox = sinon.createSandbox();
  });

  afterEach(function () {
    sandbox.restore();
  });

  if (FEATURES.NATIVE) {
    it('reads the ad unit in the version of the bidder that made the winning bid', function () {
      const adUnit = { code: 'slot', nativeOrtbRequest: { assets: [] } };
      const version = { code: 'slot', nativeOrtbRequest: { assets: [] } };
      sandbox.stub(auctionManager.index, 'getAdUnit').returns(adUnit);
      const versionFor = sandbox.stub(tdlControl, 'versionFor').callsFake((type, name, data) => data === adUnit ? version : data);
      const bidResponse = { bidderCode: 'winner', adUnitId: 'au', native: { ortb: { assets: [] } } };
      getRenderingData(bidResponse);
      sinon.assert.calledWith(versionFor, MODULE_TYPE_BIDDER, 'winner', adUnit);
      expect(versionFor.returned(version)).to.equal(true);
    });

    it('renders the winning bid in the version of the bidder that made it', function () {
      sandbox.stub(auctionManager.index, 'getAdUnit').returns({ code: 'slot' });
      const bidResponse = { bidderCode: 'winner', adUnitId: 'au', native: { ortb: { assets: [{ id: 1 }] } } };
      const version = { bidderCode: 'winner', adUnitId: 'au', native: { ortb: { assets: [] } } };
      const versionFor = sandbox.stub(tdlControl, 'versionFor').callsFake((type, name, data) => data === bidResponse ? version : data);
      const data = getRenderingData(bidResponse);
      sinon.assert.calledWith(versionFor, MODULE_TYPE_BIDDER, 'winner', bidResponse);
      expect(data.native.ortb).to.equal(version.native.ortb);
    });

    it('leaves to core a bid that is itself withheld from the bidder', function () {
      sandbox.stub(auctionManager.index, 'getAdUnit').returns({ code: 'slot' });
      const bidResponse = { bidderCode: 'winner', adUnitId: 'au', ad: 'markup', native: { ortb: { assets: [] } } };
      sandbox.stub(tdlControl, 'versionFor').callsFake((type, name, data) => data === bidResponse ? undefined : data);
      const data = getRenderingData(bidResponse);
      expect(data.native).to.equal(undefined);
    });
  }
});
