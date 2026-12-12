import { describe, it, beforeEach, afterEach } from 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import path from 'path';
import { createRequire } from 'module';
import { transformSync } from '@babel/core';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const plugin = require('../../plugins/tdlBinding.js');

function transform(file, code) {
  return transformSync(code, {
    filename: path.join(ROOT, file),
    configFile: false,
    babelrc: false,
    plugins: [plugin],
  }).code;
}

// The argument passed to bindReads, read back from the output.
function receiversIn(output) {
  const match = /__bindReads\d+\((\{.*?\})\);/s.exec(output);
  return match && JSON.parse(match[1]);
}

describe('tdlBinding', () => {
  let warn;
  beforeEach(() => {
    warn = sinon.stub(console, 'warn');
  });
  afterEach(() => {
    warn.restore();
  });

  describe('receivers', () => {
    it('binds a bidder whose aliases declare no domain of their own to its first component', () => {
      expect(require('../../metadata/modules/appnexusBidAdapter.json').components.length).to.be.greaterThan(1);
      const out = transform('modules/appnexusBidAdapter.js', `import { config } from '../src/config.js';\nconfig.getConfig('ortb2');`);
      expect(receiversIn(out)).to.eql({ components: [['bidder', 'appnexus']] });
    });

    it('binds a bidder with one component to that component', () => {
      const out = transform('modules/ixBidAdapter.js', `import { config } from '../src/config.js';`);
      expect(receiversIn(out)).to.eql({ components: [['bidder', 'ix']] });
    });

    it('binds an analytics adapter, an RTD module and a user ID module by their metadata', () => {
      expect(receiversIn(transform('modules/genericAnalyticsAdapter.ts', `import * as events from '../src/events.js';`)))
        .to.eql({ components: [['analytics', 'generic']] });
      expect(receiversIn(transform('modules/51DegreesRtdProvider.js', `import { getGlobal } from '../src/prebidGlobal.js';`)))
        .to.eql({ components: [['rtd', '51Degrees']] });
      expect(receiversIn(transform('modules/sharedIdSystem.ts', `import { config } from '../src/config.js';`)))
        .to.eql({ components: [['userId', 'sharedId']] });
    });

    it('binds a module with no metadata that is not one of Prebid.js\'s own as prebid:<module>', () => {
      const out = transform('modules/gptPreAuction.ts', `import { config } from '../src/config.js';`);
      expect(receiversIn(out)).to.eql({ components: [['prebid', 'gptPreAuction']] });
    });

    it('leaves the reads of Prebid.js\'s own modules and libraries as they are, like core\'s', () => {
      for (const file of ['modules/priceFloors.ts', 'modules/schain.ts', 'modules/rules/index.ts', 'libraries/consentManagement/cmUtils.ts']) {
        expect(transform(file, `import { config } from '../src/config.js';`)).to.not.include('bindReads');
      }
    });

    it('binds a file inside a module folder by the folder', () => {
      const out = transform('modules/prebidServerBidAdapter/ortbConverter.js', `import { config } from '../../src/config.js';`);
      expect(receiversIn(out)).to.eql({ components: [['bidder', 'prebidServer']] });
    });

    it('binds a shared library to the bidder core is running', () => {
      const out = transform('libraries/vidazooUtils/bidderUtils.js', `import { config } from '../../src/config.js';`);
      expect(receiversIn(out)).to.eql({ library: true });
    });
  });

  describe('components', () => {
    const { receiversOfComponents } = plugin;
    const component = (componentType, componentName, domain) => ({ componentType, componentName, ...(domain ? { domain } : {}) });

    it('reads as the first of components of one type that declare no domain', () => {
      expect(receiversOfComponents([component('userId', 'sharedId'), component('userId', 'pubCommonId')]))
        .to.eql({ components: [['userId', 'sharedId']] });
    });

    it('reads as the first of components of one type that declare the same domain', () => {
      expect(receiversOfComponents([component('bidder', 'a', 'a.example'), component('bidder', 'b', 'a.example')]))
        .to.eql({ components: [['bidder', 'a']] });
    });

    it('keeps every component where their domains differ', () => {
      expect(receiversOfComponents([component('bidder', 'a', 'a.example'), component('bidder', 'b', 'b.example')]))
        .to.eql({ components: [['bidder', 'a'], ['bidder', 'b']] });
      expect(receiversOfComponents([component('bidder', 'a', 'a.example'), component('bidder', 'b')]))
        .to.eql({ components: [['bidder', 'a'], ['bidder', 'b']] });
    });

    it('keeps every component where their types differ', () => {
      expect(receiversOfComponents([component('bidder', 'a'), component('analytics', 'a')]))
        .to.eql({ components: [['bidder', 'a'], ['analytics', 'a']] });
    });

    it('keeps a single component', () => {
      expect(receiversOfComponents([component('rtd', 'x')])).to.eql({ components: [['rtd', 'x']] });
    });
  });

  describe('what is rewritten', () => {
    it('puts the view in place of the import, keeping the import', () => {
      const out = transform('modules/ixBidAdapter.js', `import { config } from '../src/config.js';\nexport const read = () => config.getConfig('ortb2');`);
      expect(out).to.include(`import { config as __config0 } from '../src/config.js';`);
      expect(out).to.include(`import { bindReads as __bindReads0 } from '../src/tdlBinding.js';`);
      expect(out).to.include('const config = __tdlReads0.config;');
      expect(out).to.include(`config.getConfig('ortb2')`);
    });

    it('binds every shared object a file imports with one call', () => {
      const out = transform('modules/ixBidAdapter.js', [
        `import { config } from '../src/config.js';`,
        `import * as events from '../src/events.js';`,
        `import { on, off, getEvents, emit } from '../src/events.js';`,
        `import { auctionManager } from '../src/auctionManager.js';`,
        `import { targeting, getHighestCpmBidsFromBidPool } from '../src/targeting.js';`,
        `import { getGlobal } from '../src/prebidGlobal.js';`,
      ].join('\n'));
      expect(out.match(/__bindReads\d+\(/g).length).to.equal(1);
      [
        'const config = __tdlReads0.config;',
        'const events = __tdlReads0.events;',
        'const on = __tdlReads0.events.on;',
        'const off = __tdlReads0.events.off;',
        'const getEvents = __tdlReads0.events.getEvents;',
        'const auctionManager = __tdlReads0.auctionManager;',
        'const targeting = __tdlReads0.targeting;',
        'const getGlobal = __tdlReads0.getGlobal;',
      ].forEach((line) => expect(out).to.include(line));
      // emit and the targeting helper give back no request data of their own
      expect(out).to.match(/import \{[^}]*\bemit\b[^}]*\} from '\.\.\/src\/events\.js'/);
      expect(out).to.not.include('const emit');
      expect(out).to.include('getHighestCpmBidsFromBidPool }');
    });

    it('keeps a renamed import under its local name', () => {
      const out = transform('modules/ixBidAdapter.js', `import { config as cfg } from '../src/config.js';`);
      expect(out).to.include('const cfg = __tdlReads0.config;');
    });

    it('leaves a type-only import alone', () => {
      const code = `import type { Config } from '../src/config.js';`;
      const out = transformSync(code, {
        filename: path.join(ROOT, 'modules/ixBidAdapter.ts'),
        configFile: false,
        babelrc: false,
        presets: [[require.resolve('@babel/preset-typescript'), { onlyRemoveTypeImports: true }]],
        plugins: [plugin],
      }).code;
      expect(out).to.not.include('bindReads');
    });
  });

  describe('what is left as it is', () => {
    const code = `import { config } from '../src/config.js';\nconfig.getConfig('ortb2');`;

    it('core', () => {
      expect(transform('src/auction.js', `import { config } from './config.js';`)).to.not.include('bindReads');
    });

    it('the tests', () => {
      expect(transform('test/spec/modules/ixBidAdapter_spec.js', `import { config } from '../../../src/config.js';`)).to.not.include('bindReads');
    });

    it('a file that hands data on with tdlScope or tdlControl itself', () => {
      expect(transform('modules/userId/index.ts', `import { config } from '../../src/config.js';\nimport { tdlScope } from '../../src/tdlScope.js';`)).to.not.include('bindReads');
      expect(transform('modules/rtdModule/index.ts', `import { config } from '../../src/config.js';\nimport { tdlControl } from '../../src/tdlControl.js';`)).to.not.include('bindReads');
    });

    it('a file that imports nothing shared', () => {
      expect(transform('modules/ixBidAdapter.js', `import { deepAccess } from '../src/utils.js';`)).to.not.include('bindReads');
    });

    it('a file outside modules and libraries', () => {
      expect(transform('plugins/example.js', code)).to.not.include('bindReads');
    });
  });

  describe("a module's own spec", () => {
    it("binds the spec's getGlobal as its module and nothing else", () => {
      const out = transform('test/spec/modules/geoedgeRtdProvider_spec.js', [
        `import { getGlobal } from 'src/prebidGlobal.js';`,
        `import { config } from 'src/config.js';`,
      ].join('\n'));
      expect(receiversIn(out)).to.eql({ components: [['rtd', 'geoedge']] });
      expect(out).to.include('const getGlobal = __tdlReads0.getGlobal;');
      expect(out).to.not.include('const config =');
    });

    it('takes the relative import of the global as well as the bare one', () => {
      const out = transform('test/spec/modules/adagioRtdProvider_spec.js', `import { getGlobal } from '../../../src/prebidGlobal.js';`);
      expect(receiversIn(out)).to.eql({ components: [['rtd', 'adagio']] });
    });

    it('leaves the spec of a module that only reads through the global as it is', () => {
      expect(transform('test/spec/modules/eplanningBidAdapter_spec.js', `import { getGlobal } from 'src/prebidGlobal.js';`)).to.not.include('bindReads');
    });

    it('leaves the spec of a module that hands data on itself as it is', () => {
      expect(transform('test/spec/modules/userId_spec.js', `import { getGlobal } from 'src/prebidGlobal.js';`)).to.not.include('bindReads');
    });

    it('leaves a spec that is not a module\'s own as it is', () => {
      expect(transform('test/spec/tdlRoutes_spec.js', `import { getGlobal } from 'src/prebidGlobal.js';`)).to.not.include('bindReads');
      expect(transform('test/spec/modules/noSuchModule_spec.js', `import { getGlobal } from 'src/prebidGlobal.js';`)).to.not.include('bindReads');
    });
  });

  describe('hooks on core functions', () => {
    const HOOKING = `import { getHook } from '../src/hook.js';\nconst startAuction = getHook('startAuction');\nstartAuction.before(fn, 19);\nadapterManager.makeBidRequests.after(other);\nstartAuction.getHooks({ hook: fn }).remove();`;

    it('binds every before, after and getHooks call of a module that is a party, as its receivers', () => {
      const out = transform('modules/transfonSecurityRtdProvider.js', HOOKING);
      expect(out).to.include(`__tdlHooks0(startAuction, "before", fn, 19)`);
      expect(out).to.include(`__tdlHooks0(adapterManager.makeBidRequests, "after", other)`);
      expect(out).to.include(`__tdlHooks0(startAuction, "getHooks", {`);
      expect(out).to.include(`import { bindHooks as __bindHooks0 } from '../src/tdlBinding.js'`);
      expect(/__bindHooks0\((\{.*?\})\);/s.exec(out)[1].replace(/\s/g, '')).to.equal(JSON.stringify({ components: [['rtd', 'transfonSecurity']] }));
      expect(out).to.not.include('bindReads');
    });

    it('binds the hooks and the reads of a module that has both', () => {
      const out = transform('modules/magniteAnalyticsAdapter.js', `import { config } from '../src/config.js';\nimport { getHook } from '../src/hook.js';\ngetHook('callPrebidCache').before(fn);`);
      expect(out).to.include('__bindReads');
      expect(out).to.include(`__tdlHooks0(getHook('callPrebidCache'), "before", fn)`);
    });

    it('binds a file with no imports', () => {
      const out = transform('modules/stackupRtdProvider.ts', `element.after(node);`);
      expect(out).to.include(`__tdlHooks0(element, "after", node)`);
      expect(out.indexOf('import { bindHooks')).to.equal(0);
    });

    it('leaves the hooks of Prebid.js\'s own modules that send no request data out as they are', () => {
      expect(transform('modules/currency.ts', HOOKING)).to.not.include('__tdlHooks');
      expect(transform('modules/dataControllerModule/index.js', HOOKING)).to.not.include('__tdlHooks');
      expect(transform('libraries/consentManagement/cmUtils.ts', HOOKING)).to.not.include('__tdlHooks');
    });

    it('binds the hooks of a Prebid.js module that sends request data out, as prebid:<module>', () => {
      const out = transform('modules/gptPreAuction.ts', HOOKING);
      expect(out).to.include(`__tdlHooks0(startAuction, "before", fn, 19)`);
      expect(/__bindHooks0\((\{.*?\})\);/s.exec(out)[1].replace(/\s/g, '')).to.equal(JSON.stringify({ components: [['prebid', 'gptPreAuction']] }));
    });

    it('binds the hooks of a shared library vendor modules use, as a library', () => {
      const out = transform('libraries/percentInView/percentInView.js', HOOKING);
      expect(/__bindHooks0\((\{.*?\})\);/s.exec(out)[1].replace(/\s/g, '')).to.equal(JSON.stringify({ library: true }));
    });

    it('binds the hooks of a Prebid.js module or library it has not classified, failing closed', () => {
      expect(transform('modules/noSuchModule.js', HOOKING)).to.include('__tdlHooks0(startAuction, "before", fn, 19)');
      expect(transform('libraries/noSuchLibrary/index.js', HOOKING)).to.include('__tdlHooks0(startAuction, "before", fn, 19)');
    });

    it('leaves a computed member and an optional call as they are', () => {
      const out = transform('modules/transfonSecurityRtdProvider.js', `x['before'](fn);\nx?.before(fn);`);
      expect(out).to.not.include('__tdlHooks');
    });

    it("binds the getHooks, before and after calls of a hooking module's own spec", () => {
      const out = transform('test/spec/modules/transfonSecurityRtdProvider_spec.js', `import { getHook } from 'src/hook.js';\ngetHook('startAuction').getHooks({ hook: markStarted });\ngetHook('startAuction').before(spy);\ngetHook('startAuction').after(spy, 5);`);
      expect(out).to.include(`__tdlHooks0(getHook('startAuction'), "getHooks", {`);
      expect(out).to.include(`__tdlHooks0(getHook('startAuction'), "before", spy)`);
      expect(out).to.include(`__tdlHooks0(getHook('startAuction'), "after", spy, 5)`);
      expect(out).to.not.include('bindReads');
    });

    it('leaves the spec of a module that does not hook core functions as it is', () => {
      expect(transform('test/spec/modules/appnexusBidAdapter_spec.js', `getHook('startAuction').getHooks({ hook: fn });`)).to.not.include('__tdlHooks');
      expect(transform('test/spec/modules/currency_spec.js', `getHook('startAuction').getHooks({ hook: fn });`)).to.not.include('__tdlHooks');
    });
  });

  describe('imports it cannot bind', () => {
    it('warns for a namespace import of an object other than the events', () => {
      const out = transform('modules/ixBidAdapter.js', `import * as cfg from '../src/config.js';`);
      expect(out).to.not.include('bindReads');
      expect(warn.calledOnce).to.equal(true);
      expect(warn.firstCall.args[0]).to.include(`'modules/ixBidAdapter.js' imports * from 'src/config.js'`);
    });

    it('warns for a default import', () => {
      transform('modules/ixBidAdapter.js', `import cfg from '../src/config.js';`);
      expect(warn.calledOnce).to.equal(true);
      expect(warn.firstCall.args[0]).to.include('imports the default export');
    });

    it('does not warn for what it binds', () => {
      transform('modules/ixBidAdapter.js', `import { config } from '../src/config.js';\nimport * as events from '../src/events.js';`);
      expect(warn.called).to.equal(false);
    });
  });
});
