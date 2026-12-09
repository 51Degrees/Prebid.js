import { expect } from 'chai';
import { config } from 'src/config.js';
import { tdlControl } from 'src/tdlControl.js';
import { MODULE_TYPE_ANALYTICS } from 'src/activities/modules.js';
import { KeysMap } from 'libraries/medianetUtils/logKeys.js';
import { withUnpairedRule } from '../../../helpers/tdlReads.js';

describe('medianet log keys', function () {
  let sandbox;

  beforeEach(function () {
    sandbox = sinon.createSandbox();
    withUnpairedRule(sandbox);
    config.setConfig({ auctionOptions: { secondaryBidders: ['second'] } });
  });

  afterEach(function () {
    sandbox.restore();
    config.resetConfig();
  });

  // The function the bid log keys give to turn a bidder code into issec.
  const issec = (bidder) => {
    const keys = KeysMap.Log.Bid;
    return keys[keys.indexOf('bidder as issec') + 1](bidder);
  };

  it('marks a secondary bidder from the auction options', function () {
    expect(issec('second')).to.equal(1);
    expect(issec('first')).to.equal(0);
  });

  it('reads the auction options as the medianet analytics adapter', function () {
    issec('second');
    sinon.assert.calledWith(tdlControl.versionFor, MODULE_TYPE_ANALYTICS, 'medianetAnalytics');
  });
});
