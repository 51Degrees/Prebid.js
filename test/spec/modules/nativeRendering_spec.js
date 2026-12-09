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
  }
});
