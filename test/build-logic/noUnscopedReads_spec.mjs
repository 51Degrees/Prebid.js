import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { expect } from 'chai';
import { RuleTester } from 'eslint';
import rule from '../../plugins/eslint/noUnscopedReads.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BIDDER = path.join(ROOT, 'modules/exampleBidAdapter.js');
const ANALYTICS = path.join(ROOT, 'modules/exampleAnalyticsAdapter.js');
const LIBRARY = path.join(ROOT, 'libraries/exampleUtils/index.js');
const RTD = path.join(ROOT, 'modules/exampleRtdProvider.js');
const FIXTURES = path.join(ROOT, 'test/build-logic/fixtures/noUnscopedReads');
// A module that reads only through src/tdlScope.js, as the moved modules do.
// The fixture is linted as if it were modules/scopedBidAdapter.js, so its
// import names the real src/tdlScope.js.
const SCOPED_MODULE = fs.readFileSync(
  path.join(FIXTURES, 'scopedBidAdapter.js'), 'utf8');

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module'
  }
});

ruleTester.run('no-unscoped-reads', rule, {
  valid: [
    {
      // the scoped accessors of src/tdlScope.js
      filename: path.join(ROOT, 'modules/scopedBidAdapter.js'),
      code: SCOPED_MODULE
    },
    {
      // an exception: the RTD module is the hand-off itself
      filename: path.join(ROOT, 'modules/rtdModule/index.ts'),
      code: `
        import * as events from '../../src/events.js';
        events.getEvents();
        events.listen('auctionEnd', () => {});
      `
    },
    {
      // currency reads to convert prices and sends nothing out, so it is an
      // exception
      filename: path.join(ROOT, 'modules/currency.ts'),
      code: `
        import * as events from '../src/events.js';
        import { getHook } from '../src/hook.js';
        events.on('auctionInit', () => {});
        getHook('addBidResponse').before(() => {});
      `
    },
    {
      // reads that are not request data
      filename: BIDDER,
      code: `
        import { config } from '../src/config.js';
        import { getGlobal } from '../src/prebidGlobal.js';
        import * as events from '../src/events.js';
        config.getConfig('userSync');
        config.getConfig('example.endpoint');
        config.getBidderConfig('example');
        getGlobal().bidderSettings;
        getGlobal().version;
        if (typeof getGlobal().getUserIds === 'function') {}
        events.emit('bidWon', {});
        events.off('bidWon', () => {});
      `
    },
    {
      // code outside modules/ and libraries/ is core's own
      filename: path.join(ROOT, 'src/example.js'),
      code: `
        import { auctionManager } from './auctionManager.js';
        auctionManager.getBidsReceived();
      `
    },
    {
      // a type import reads nothing
      filename: path.join(ROOT, 'modules/exampleRtdProvider.ts'),
      languageOptions: {
        parser: (await import('typescript-eslint')).parser
      },
      code: `
        import type { AuctionManager } from '../src/auctionManager.js';
        export const x: AuctionManager | null = null;
      `
    }
  ],
  invalid: [
    {
      filename: ANALYTICS,
      code: `
        import { auctionManager } from '../src/auctionManager.js';
        auctionManager.index.getAuction({ auctionId: 'a1' });
        const am = auctionManager;
      `,
      errors: [{ messageId: 'auctionManager' }, { messageId: 'auctionManager' }]
    },
    {
      filename: ANALYTICS,
      code: `
        import * as events from '../src/events.js';
        import { on as onEvent, getEvents } from '../src/events.js';
        events.getEvents();
        events.on('auctionEnd', () => {});
        onEvent('bidWon', () => {});
        getEvents();
      `,
      errors: [
        { messageId: 'event', data: { name: 'getEvents' } },
        { messageId: 'event', data: { name: 'on' } },
        { messageId: 'event', data: { name: 'on' } },
        { messageId: 'event', data: { name: 'getEvents' } }
      ]
    },
    {
      filename: BIDDER,
      code: `
        import { config } from '../src/config.js';
        import { config as pbjsConfig } from '../src/config.js';
        config.getConfig();
        config.getConfig('device');
        config.getConfig('ortb2.user.data');
        config.getBidderConfig();
        pbjsConfig.getConfig();
      `,
      errors: [
        { messageId: 'config' },
        { messageId: 'config' },
        { messageId: 'config' },
        { messageId: 'bidderConfig' },
        { messageId: 'config' }
      ]
    },
    {
      filename: path.join(ROOT, 'modules/exampleRtdProvider.js'),
      code: `
        import { getGlobal } from '../src/prebidGlobal.js';
        getGlobal().adUnits;
        getGlobal().getUserIds();
        getGlobal()?.getUserIdsAsEids?.();
        const pbjs = getGlobal();
        pbjs.getHighestCpmBids('div');
        pbjs.getConfig();
        loadScript({ pbjs: getGlobal() });
        window._pbjsGlobals.forEach(() => {});
        function read({ g = getGlobal() } = {}) {
          return g.refreshUserIds();
        }
      `,
      errors: [
        { messageId: 'globalRead', data: { name: 'adUnits' } },
        { messageId: 'globalRead', data: { name: 'getUserIds' } },
        { messageId: 'globalRead', data: { name: 'getUserIdsAsEids' } },
        { messageId: 'globalRead', data: { name: 'getHighestCpmBids' } },
        { messageId: 'globalRead', data: { name: 'getConfig()' } },
        { messageId: 'globalWhole' },
        { messageId: 'globalsByName' },
        { messageId: 'globalRead', data: { name: 'refreshUserIds' } }
      ]
    },
    {
      filename: path.join(ROOT, 'modules/exampleRtdProvider.js'),
      code: `
        import { getHook } from '../src/hook.js';
        import { startAuction } from '../src/prebid.js';
        import { targeting } from '../src/targeting.js';
        import adapterManager from '../src/adapterManager.js';
        getHook('startAuction').before(() => {});
        const hook = getHook('requestBids');
        hook.after(() => {});
        startAuction.before(() => {});
        targeting.getAllTargeting('div');
        adapterManager.getBidAdapter('other');
        auction.getFPD();
      `,
      errors: [
        { messageId: 'hook' },
        { messageId: 'hook' },
        { messageId: 'hook' },
        { messageId: 'targeting' },
        { messageId: 'adapterManager' },
        { messageId: 'auction' }
      ]
    },
    {
      // only src/tdlScope.js may ask for a receiver's version
      filename: LIBRARY,
      code: `
        import { tdlControl, versionFor } from '../../src/tdlControl.js';
        tdlControl.viewFor('bidder', 'other', {});
        versionFor('bidder', 'other', {});
      `,
      errors: [{ messageId: 'version' }, { messageId: 'version' }]
    }
  ]
});

// Cases from the review of the first version. Each failed before its fix.
ruleTester.run('no-unscoped-reads, aliases and exceptions', rule, {
  valid: [
    {
      // the two hand-offs ask tdlControl for each receiver's view
      filename: path.join(ROOT, 'modules/rtdModule/index.ts'),
      code: `
        import { tdlControl } from '../../src/tdlControl.js';
        tdlControl.viewFor('rtd', 'example', {});
      `
    },
    {
      // the name of tdlControl's module, and its types, read no data
      filename: BIDDER,
      languageOptions: {
        parser: (await import('typescript-eslint')).parser
      },
      code: `
        import { MODULE_NAME } from '../src/tdlControl.js';
        import type { Dictionary } from '../src/tdlControl.js';
        export const name: string = MODULE_NAME;
        export type D = Dictionary;
      `
    },
    {
      // keys held in a constant, or written in a template from constants
      filename: BIDDER,
      code: `
        import { config } from '../src/config.js';
        const BIDDER_CODE = 'example';
        const KEY = 'example.endpoint';
        config.getConfig(KEY);
        config.getConfig(BIDDER_CODE);
        config.getConfig(\`\${BIDDER_CODE}.endpoint\`);
        config.getConfig('example', () => {});
      `
    },
    {
      // the name of the global, sent as a name, reads nothing on it
      filename: BIDDER,
      code: `
        import { getGlobalVarName } from '../src/buildOptions.js';
        send({ vg: getGlobalVarName() });
      `
    }
  ],
  invalid: [
    ...[
      'modules/devtoolsMcp/index.ts',
      'modules/gptPreAuction.ts',
      'modules/userId/index.ts',
      'modules/fpdModule/index.js',
      'modules/nativeRendering.js'
    ].map(file => ({
      // each sends request data out of Prebid.js, so it is a receiver
      filename: path.join(ROOT, file),
      code: `
        import { auctionManager } from '${path.relative(path.dirname(path.join(ROOT, file)), path.join(ROOT, 'src/auctionManager.js'))}';
        auctionManager.index.getAdUnit({});
      `,
      errors: [{ messageId: 'auctionManager' }]
    })),
    {
      // a library re-exports what modules may not import
      filename: LIBRARY,
      code: `
        export { auctionManager } from '../../src/auctionManager.js';
        export * from '../../src/events.js';
        export { tdlControl as control } from '../../src/tdlControl.js';
      `,
      errors: [
        { messageId: 'reexport' },
        { messageId: 'reexport' },
        { messageId: 'reexport' }
      ]
    },
    {
      // a library re-exports an import of its own
      filename: LIBRARY,
      code: `
        import { config } from '../../src/config.js';
        import { getGlobal } from '../../src/prebidGlobal.js';
        export { config, getGlobal };
      `,
      errors: [{ messageId: 'reexport' }, { messageId: 'reexport' }]
    },
    {
      // destructuring and variable aliases
      filename: BIDDER,
      code: `
        import { config } from '../src/config.js';
        import * as events from '../src/events.js';
        import { targeting } from '../src/targeting.js';
        import adapterManager from '../src/adapterManager.js';
        import * as am from '../src/auctionManager.js';
        const { getConfig } = config;
        getConfig();
        const c = config;
        c.getBidderConfig();
        const { on } = events;
        on('bidWon', () => {});
        const e = events;
        e.getEvents();
        const { getAllTargeting } = targeting;
        getAllTargeting();
        const { bidderRegistry } = adapterManager;
        am.auctionManager.getBidsReceived();
      `,
      errors: [
        { messageId: 'config' },
        { messageId: 'bidderConfig' },
        { messageId: 'event' },
        { messageId: 'event' },
        { messageId: 'targeting' },
        { messageId: 'adapterManager' },
        { messageId: 'auctionManager' }
      ]
    },
    {
      // the global through destructuring, aliases, spreads and functions
      filename: RTD,
      code: `
        import { getGlobal } from '../src/prebidGlobal.js';
        const { getUserIds } = getGlobal();
        getUserIds();
        const g = () => getGlobal();
        g().getUserIdsAsEids();
        const p = window.x || getGlobal();
        p.refreshUserIds();
        send({ ...getGlobal() });
        const k = 'getUserIds';
        getGlobal()[k]();
        connect({ getGlobal });
      `,
      errors: [
        { messageId: 'globalRead' },
        { messageId: 'globalRead' },
        { messageId: 'globalRead' },
        { messageId: 'globalWhole' },
        { messageId: 'globalRead' },
        { messageId: 'globalWhole' }
      ]
    },
    {
      // the global found by its name
      filename: RTD,
      code: `
        import { getGlobalVarName } from '../src/buildOptions.js';
        window[getGlobalVarName()].getUserIds();
        const name = getGlobalVarName();
        window[name].adUnits;
      `,
      errors: [{ messageId: 'globalsByName' }, { messageId: 'globalsByName' }]
    },
    {
      // a config reader kept in a variable is checked at each call
      filename: BIDDER,
      code: `
        import { config } from '../src/config.js';
        const getConfig = config.getConfig;
        getConfig('example.endpoint');
        getConfig('device');
      `,
      errors: [{ messageId: 'config' }]
    },
    {
      // the whole config, by subscription and by a key not known here
      filename: BIDDER,
      code: `
        import { config } from '../src/config.js';
        config.getConfig(cfg => cfg);
        config.getConfig(key);
        config.getConfig(\`\${key}.x\`);
        config.getConfig('ortb2', () => {});
        send(config.getConfig);
      `,
      errors: [
        { messageId: 'configSubscribe' },
        { messageId: 'configDynamic' },
        { messageId: 'configDynamic' },
        { messageId: 'config' },
        { messageId: 'configHanded' }
      ]
    },
    {
      // core hooks through the helpers and an alias of getHook
      filename: RTD,
      code: `
        import { getHook, setupBeforeHookFnOnce, wrapHook } from '../src/hook.js';
        setupBeforeHookFnOnce(getHook('requestBids'), () => {});
        wrapHook(getHook('startAuction'), () => {});
        const h = getHook;
        h('requestBids').before(() => {});
      `,
      errors: [{ messageId: 'hook' }, { messageId: 'hook' }, { messageId: 'hook' }]
    },
    {
      // every export of src/tdlControl.js answers any receiver's version
      filename: LIBRARY,
      code: `
        import { tdlControlFactory, view, share, prune } from '../../src/tdlControl.js';
        import * as tdl from '../../src/tdlControl.js';
        tdlControlFactory({}).viewFor('bidder', 'other', {});
        view({}, null);
        share({}, []);
        prune({}, null);
        tdl.versionFor('bidder', 'other', {});
      `,
      errors: [
        { messageId: 'version' },
        { messageId: 'version' },
        { messageId: 'version' },
        { messageId: 'version' },
        { messageId: 'version' }
      ]
    },
    {
      // the ban on src/tdlControl.js holds in an excepted file
      filename: path.join(ROOT, 'modules/priceFloors.ts'),
      code: `
        import { versionFor } from '../src/tdlControl.js';
        versionFor('bidder', 'other', {});
      `,
      errors: [{ messageId: 'version' }]
    },
    {
      // only the scoped accessor itself comes from src/tdlScope.js
      filename: BIDDER,
      code: `
        import { tdlScope, auctionManager } from '../src/tdlScope.js';
        tdlScope('bidder', 'example');
        auctionManager.getBidsReceived();
      `,
      errors: [{ messageId: 'scopedName' }]
    }
  ]
});

describe('no-unscoped-reads, src/tdlScope.js', function () {
  it('allows exactly the exports of src/tdlScope.js', function () {
    const file = path.join(ROOT, 'src/tdlScope.js');
    if (!fs.existsSync(file)) {
      this.skip();
    }
    const exported = [...fs.readFileSync(file, 'utf8')
      .matchAll(/^export (?:function|const|let|class) (\w+)/gm)]
      .map(match => match[1]);
    expect([...rule.SCOPED_EXPORTS].sort()).to.eql(exported.sort());
  });
});
