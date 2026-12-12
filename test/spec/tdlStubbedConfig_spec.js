import { expect } from 'chai';
import { config } from 'src/config.js';
import { bindReads } from 'src/tdlBinding.js';
import { tdlScope } from 'src/tdlScope.js';
import { tdlControl, tdlControlFactory } from 'src/tdlControl.js';
import { MODULE_TYPE_BIDDER, MODULE_TYPE_PREBID } from 'src/activities/modules.js';

// A module's configuration reads, as the build binds them, are live reads
// through the module's scope. A test that stubs `config.getConfig` for one
// dotted path must see the stubbed answer through those reads, where nothing
// under the path's first part is withheld from the module.
describe('TDL scoped configuration reads with a stubbed getConfig', function () {
  let sandbox;

  beforeEach(function () {
    sandbox = sinon.createSandbox();
    config.setConfig({ userSync: { syncEnabled: true, filterSettings: {} } });
  });

  afterEach(function () {
    sandbox.restore();
    config.resetConfig();
  });

  const stubPath = () => sandbox.stub(config, 'getConfig').callThrough()
    .withArgs('userSync.syncEnabled').returns(false);

  it('a bound module reading a dotted path gets the stubbed answer', function () {
    const reads = bindReads({ components: [['bidder', 'stubbedConfigReader']] });
    stubPath();
    expect(reads.config.getConfig('userSync.syncEnabled')).to.equal(false);
  });

  it('a live scope reading a dotted path gets the stubbed answer', function () {
    const scope = tdlScope(MODULE_TYPE_PREBID, 'stubbedConfigReader', { live: true });
    stubPath();
    expect(scope.config.getConfig('userSync.syncEnabled')).to.equal(false);
  });

  it('a live bidder scope still reads the unstubbed path as configured', function () {
    const scope = tdlScope(MODULE_TYPE_BIDDER, 'stubbedConfigReader', { live: true });
    expect(scope.config.getConfig('userSync.syncEnabled')).to.equal(true);
  });

  it('a live scope still withholds a value whose parent names terms the module may not have', function () {
    const rule = tdlControlFactory({
      dictionary: {},
      pageDomain: () => 'www.publisher.example',
      deny: () => ({}),
      hostsForBidder: () => [],
    });
    sandbox.stub(tdlControl, 'versionFor').callsFake(rule.versionFor);
    sandbox.stub(tdlControl, 'liveScopeFor').callsFake(rule.liveScopeFor);
    config.setConfig({ user: { id: 'u1', ext: { tdl: ['https://terms.example/unpaired/1.txt'] } } });
    const scope = tdlScope(MODULE_TYPE_BIDDER, 'stubbedConfigReader', { live: true });
    expect(scope.config.getConfig('user.id')).to.equal(undefined);
    expect(config.getConfig('user.id')).to.equal('u1');
  });
});
