import { devtoolsMcpLoader, shouldLoadDevtoolsMcp, initDevtoolsMcp } from '../../src/devtoolsMcp.js';
import { getGlobal } from '../../src/prebidGlobal.js';
import { config } from '../../src/config.js';
import { auctionManager } from '../../src/auctionManager.js';
import { labeled, withUnpairedRule } from '../helpers/tdlReads.js';

describe('devtoolsMcp loader', () => {
  describe('module loader', () => {
    let script, scriptResult, alreadyInstalled, deps, loader;

    beforeEach(() => {
      deps = { marker: 'deps' };
      script = sinon.stub().callsFake(() => {
        getGlobal()._installDevtoolsMcp = sinon.stub();
        return scriptResult;
      });
      alreadyInstalled = sinon.stub();
      loader = devtoolsMcpLoader({ alreadyInstalled, script, deps });
    });

    afterEach(() => {
      delete getGlobal()._installDevtoolsMcp;
    });

    it('does not load if the module is already installed', () => {
      alreadyInstalled.returns(true);
      return loader().then(() => {
        expect(script.called).to.equal(false);
      });
    });

    it('does not load twice', () => {
      alreadyInstalled.returns(false);
      scriptResult = Promise.resolve();
      return Promise.all([loader(), loader()]).then(() => {
        expect(script.callCount).to.equal(1);
      });
    });

    it('installs with the injected deps after loading, planting a sentinel first', () => {
      alreadyInstalled.returns(false);
      scriptResult = Promise.resolve();
      return loader().then(() => {
        expect(getGlobal()._installDevtoolsMcp.calledOnceWith(deps)).to.equal(true);
      });
    });

    it('does not install if the load fails', () => {
      const error = new Error('boom');
      alreadyInstalled.returns(false);
      scriptResult = Promise.reject(error);
      scriptResult.catch(() => null);
      return loader().then(() => {
        throw new Error('loader should not resolve');
      }, (err) => {
        expect(err).to.equal(error);
        expect(getGlobal()._installDevtoolsMcp.called).to.equal(false);
      });
    });
  });

  describe('the dependencies core installs with', () => {
    let sandbox, installed;

    beforeEach(() => {
      sandbox = sinon.createSandbox();
      withUnpairedRule(sandbox);
      const script = sinon.stub().callsFake(() => {
        getGlobal()._installDevtoolsMcp = (deps) => { installed = deps; };
        return Promise.resolve();
      });
      return devtoolsMcpLoader({ alreadyInstalled: () => false, script })();
    });

    afterEach(() => {
      sandbox.restore();
      delete getGlobal()._installDevtoolsMcp;
    });

    it('give the auctions in the module\'s version', () => {
      const properties = labeled({ auctionId: 'a' });
      sandbox.stub(auctionManager, 'getAuctions').returns([{ getProperties: () => properties }]);
      expect(installed.auctionManager).to.not.equal(auctionManager);
      expect(installed.auctionManager.getAuctions()[0].getProperties()).to.equal(undefined);
    });

    it('give the scoped global, not the page\'s', () => {
      expect(installed.getGlobal()).to.not.equal(getGlobal());
      expect(Object.getPrototypeOf(installed.getGlobal())).to.equal(null);
    });
  });

  describe('shouldLoadDevtoolsMcp', () => {
    afterEach(() => {
      config.setConfig({ debug: false });
    });

    it('is true when debug is on, regardless of automation', () => {
      config.setConfig({ debug: true });
      expect(shouldLoadDevtoolsMcp()).to.equal(true);

      config.setConfig({ debug: false });
      expect(shouldLoadDevtoolsMcp()).to.equal(false);
    });
  });

  describe('initDevtoolsMcp', () => {
    it('loads immediately when the condition already holds', () => {
      const load = sinon.stub().returns(Promise.resolve());
      const unsubscribe = initDevtoolsMcp({ load, shouldLoad: () => true });
      expect(load.calledOnce).to.equal(true);
      unsubscribe();
    });

    it('does not load when the condition does not hold', () => {
      const load = sinon.stub().returns(Promise.resolve());
      const unsubscribe = initDevtoolsMcp({ load, shouldLoad: () => false });
      expect(load.called).to.equal(false);
      unsubscribe();
    });

    it('loads (once) when debug is enabled later via config', () => {
      const load = sinon.stub().returns(Promise.resolve());
      let ready = false;
      const unsubscribe = initDevtoolsMcp({ load, shouldLoad: () => ready });
      expect(load.called).to.equal(false);

      ready = true;
      config.setConfig({ debug: true });
      expect(load.calledOnce).to.equal(true);
      // a further change does not load again
      config.setConfig({ debug: false });
      expect(load.calledOnce).to.equal(true);

      unsubscribe();
      config.setConfig({ debug: false });
    });
  });
});
