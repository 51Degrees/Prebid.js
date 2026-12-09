import path from 'path';
import { fileURLToPath } from 'url';
import { RuleTester } from 'eslint';
import rule from '../../plugins/eslint/noUnscopedReads.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BIDDER = path.join(ROOT, 'modules/exampleBidAdapter.js');
const ANALYTICS = path.join(ROOT, 'modules/exampleAnalyticsAdapter.js');
const LIBRARY = path.join(ROOT, 'libraries/exampleUtils/index.js');

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module'
  }
});

ruleTester.run('no-unscoped-reads', rule, {
  valid: [
    {
      // the scoped accessors, whatever they are named
      filename: ANALYTICS,
      code: `
        import { auctionFor, eventsFor, userIdsFor } from '../src/tdlScope.js';
        auctionFor('analytics', 'example', 'a1').getBidRequests();
        eventsFor('analytics', 'example').forEach(() => {});
        userIdsFor('analytics', 'example');
        const auction = auctionFor('analytics', 'example', 'a1');
        auction.getFPD();
      `
    },
    {
      // an exception: the analytics library is the hand-off itself
      filename: path.join(ROOT, 'libraries/analyticsAdapter/AnalyticsAdapter.ts'),
      code: `
        import * as events from '../../src/events.js';
        events.getEvents();
        events.listen('auctionEnd', () => {});
      `
    },
    {
      // an exception: the user ID module makes the IDs
      filename: path.join(ROOT, 'modules/userId/index.ts'),
      code: `
        import { auctionManager } from '../../src/auctionManager.js';
        auctionManager.index.getAuction({ auctionId: 'a1' });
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
