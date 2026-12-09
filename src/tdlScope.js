import { auctionManager } from './auctionManager.js';
import { config } from './config.js';
import * as events from './events.js';
import { getGlobal } from './prebidGlobal.js';
import { targeting } from './targeting.js';
import { tdlControl } from './tdlControl.js';
import { isPlainObject } from './utils.js';

/**
 * Scoped reads of the request data Prebid.js shares between modules, for a
 * module that reads it with no hand-off from core: the auctions, the
 * configuration, the targeting, the events and the page's global, with the
 * user IDs and ad units it holds. Each read gives the module its own group's
 * version of the data, under the TDL rule, with every element that names
 * terms the module and the publisher have not agreed left out.
 *
 * A module is a receiver under its module type and name, one of the
 * `MODULE_TYPE_*` constants with a bidder code, an analytics adapter's code,
 * an RTD submodule's name or a user ID submodule's name. Every read asks
 * `versionFor` of `tdlControl` for the module's version, which answers data
 * that names no terms as it is, with nothing copied. The page's own calls,
 * such as `pbjs.getUserIds()`, are not changed, because the page is the
 * publisher's own code.
 */

// A receiver's version of each item of a list that a read builds afresh, such
// as every bid received across auctions. The items are shared data that last
// longer than the list, so each is asked for on its own. The list is given as
// it is where every item is, and an item the receiver may not have is left
// out.
function versionOfItems(moduleType, moduleName, list) {
  if (!Array.isArray(list)) {
    return tdlControl.versionFor(moduleType, moduleName, list);
  }
  let changed = false;
  const versions = list.map((item) => {
    const version = tdlControl.versionFor(moduleType, moduleName, item);
    changed = changed || version !== item;
    return version;
  });
  return changed ? versions.filter((version) => version !== undefined) : list;
}

// A receiver's version of each value of an object a read builds afresh, such
// as the whole configuration. The object is given as it is where every value
// is.
function versionOfValues(moduleType, moduleName, data) {
  if (!isPlainObject(data)) {
    return tdlControl.versionFor(moduleType, moduleName, data);
  }
  let changed = false;
  const versions = {};
  Object.keys(data).forEach((key) => {
    const version = tdlControl.versionFor(moduleType, moduleName, data[key]);
    changed = changed || version !== data[key];
    if (version !== undefined) {
      versions[key] = version;
    }
  });
  return changed ? versions : data;
}

// Auction methods whose answer is request data, each given in the receiver's
// version. Every other method is the auction's own.
const AUCTION_READS = [
  'getWinningBids',
  'getAdUnits',
  'getBidRequests',
  'getBidsReceived',
  'getNoBids',
  'getNonBids',
  'getFPD',
  'getProperties',
];

const AUCTION_INDEX_READS = ['getAdUnit', 'getMediaTypes', 'getBidderRequest', 'getBidRequest', 'getOrtb2'];

// The page's own reads that a module may use, each given in the receiver's
// version where the module reads it through its scope.
const GLOBAL_READS = [
  'getUserIds',
  'getUserIdsAsEids',
  'getUserIdsAsEidBySource',
  'getBidResponses',
  'getBidResponsesForAdUnitCode',
  'getNoBids',
  'getNoBidsForAdUnitCode',
  'getAllWinningBids',
  'getAllPrebidWinningBids',
  'getHighestCpmBids',
  'getHighestUnusedBidResponseForAdUnitCode',
  'getAdserverTargeting',
  'getAdserverTargetingForAdUnitCode',
  'getAdserverTargetingForAdUnitCodeStr',
  'getBidResponseByAdId',
  'getConsentMetadata',
];

// The page's own calls that answer a promise of request data.
const GLOBAL_PROMISED_READS = ['getUserIdsAsync', 'refreshUserIds'];

/**
 * The scoped reads for one module.
 *
 * @param {string} moduleType one of the `MODULE_TYPE_*` constants
 * @param {string|function(): string} moduleName the module's code or name, or
 *        a function that gives it when a read is made, for a module whose code
 *        is known only once the page enables it
 * @returns {Object} the module's reads of the auctions, the configuration, the
 *          targeting, the events and the page's global
 */
export function tdlScope(moduleType, moduleName) {
  const name = typeof moduleName === 'function' ? moduleName : () => moduleName;
  const own = (data) => tdlControl.versionFor(moduleType, name(), data);
  const ownItems = (list) => versionOfItems(moduleType, name(), list);
  const ownValues = (data) => versionOfValues(moduleType, name(), data);

  const scopedAuction = (auction) => {
    if (auction == null) {
      return auction;
    }
    const scoped = Object.create(auction);
    AUCTION_READS.forEach((method) => {
      if (typeof auction[method] === 'function') {
        scoped[method] = (...args) => ownItems(auction[method](...args));
      }
    });
    return scoped;
  };

  const index = {
    getAuction: (query) => scopedAuction(auctionManager.index.getAuction(query)),
  };
  AUCTION_INDEX_READS.forEach((method) => {
    index[method] = (query) => own(auctionManager.index[method](query));
  });

  // A subscriber is called with its version of what it is given, and not at
  // all where that is itself an element it may not have.
  const handlers = new WeakMap();
  const wrapped = (handler) => {
    if (!handlers.has(handler)) {
      handlers.set(handler, (payload, ...rest) => {
        const version = own(payload);
        if (version !== undefined || payload === undefined) {
          handler(version, ...rest);
        }
      });
    }
    return handlers.get(handler);
  };

  const scopedEvents = {
    on: (event, handler, id) => events.on(event, wrapped(handler), id),
    off: (event, handler, id) => events.off(event, handlers.get(handler) || handler, id),
    // Each record `events.getEvents` gives is a copy of its own, so the
    // module's version of the payload can be put on it.
    getEvents: () => events.getEvents()
      .map((record) => {
        const args = own(record.args);
        return args === record.args ? record : (args === undefined ? undefined : Object.assign(record, { args }));
      })
      .filter((record) => record !== undefined),
  };

  // Configuration reads. A read of one topic is the receiver's version of it,
  // a read of the whole configuration has each topic in the receiver's
  // version, and a subscriber gets its version of each update.
  // A subscriber can be followed by options, such as `{ init: true }`, so
  // the subscriber is found wherever it is among the arguments. Each call
  // looks the configuration's own function up by name when it is made, so a
  // test that stubs `config.getConfig` reaches the scoped read too.
  const configRead = (method) => (...args) => {
    const read = (...given) => config[method](...given);
    const at = args.findIndex((arg) => typeof arg === 'function');
    if (at >= 0) {
      const listener = args[at];
      const scoped = args.slice();
      scoped[at] = (update) => {
        const version = ownValues(update);
        if (version !== undefined) {
          listener(version);
        }
      };
      return read(...scoped);
    }
    return args.length === 0 ? ownValues(read()) : own(read(...args));
  };
  const scopedConfig = {
    getConfig: configRead('getConfig'),
    getAnyConfig: configRead('getAnyConfig'),
    readConfig: (...args) => own(config.readConfig(...args)),
    readAnyConfig: (...args) => own(config.readAnyConfig(...args)),
    getBidderConfig: () => own(config.getBidderConfig()),
  };

  const scopedTargeting = {
    getWinningBids: (...args) => ownItems(targeting.getWinningBids(...args)),
    getAllTargeting: (...args) => ownValues(targeting.getAllTargeting(...args)),
  };

  // The page's global as the module may see it. Every call and property the
  // global has is the global's own, except the reads of request data, which
  // give the receiver's version, and `adUnits`, which reads as the receiver's
  // version and writes through to the global. So the object can be handed to
  // code the module loads, in place of the global itself.
  const pbjs = Object.create(getGlobal());
  const defineRead = (method, wrap) => {
    const call = (...args) => wrap(getGlobal()[method].apply(getGlobal(), args));
    Object.defineProperty(pbjs, method, {
      get: () => typeof getGlobal()[method] === 'function' ? call : getGlobal()[method],
      set: (value) => { getGlobal()[method] = value; },
      enumerable: true,
      configurable: true,
    });
  };
  GLOBAL_READS.forEach((method) => defineRead(method, ownItems));
  GLOBAL_PROMISED_READS.forEach((method) => defineRead(method, (promise) => promise.then(own)));
  // The bids requestBids hands to its handler and resolves with.
  const requestBids = (options = {}, ...rest) => {
    const scoped = Object.assign({}, options);
    if (typeof options.bidsBackHandler === 'function') {
      scoped.bidsBackHandler = (bids, ...more) => options.bidsBackHandler(ownValues(bids), ...more);
    }
    const done = getGlobal().requestBids(scoped, ...rest);
    return done && typeof done.then === 'function'
      ? done.then((result) => isPlainObject(result) ? Object.assign({}, result, { bids: ownValues(result.bids) }) : result)
      : done;
  };

  // Calls of the global that the scope answers with its own read.
  Object.entries({
    getEvents: scopedEvents.getEvents,
    // The page's getConfig and readConfig read every topic, `ortb2`
    // included, as `getAnyConfig` and `readAnyConfig` do.
    getConfig: scopedConfig.getAnyConfig,
    readConfig: scopedConfig.readAnyConfig,
    onEvent: scopedEvents.on,
    offEvent: scopedEvents.off,
    requestBids,
  }).forEach(([method, read]) => {
    Object.defineProperty(pbjs, method, {
      get: () => typeof getGlobal()[method] === 'function' ? read : getGlobal()[method],
      set: (value) => { getGlobal()[method] = value; },
      enumerable: true,
      configurable: true,
    });
  });
  Object.defineProperty(pbjs, 'adUnits', {
    get: () => ownItems(getGlobal().adUnits),
    set: (value) => { getGlobal().adUnits = value; },
    enumerable: true,
    configurable: true,
  });

  return {
    auctionManager: {
      getBidsRequested: () => ownItems(auctionManager.getBidsRequested()),
      getBidsReceived: () => ownItems(auctionManager.getBidsReceived()),
      getAllWinningBids: () => ownItems(auctionManager.getAllWinningBids()),
      getNoBids: () => ownItems(auctionManager.getNoBids()),
      getAdUnits: () => ownItems(auctionManager.getAdUnits()),
      getAdUnitCodes: () => auctionManager.getAdUnitCodes(),
      getAllBidsForAdUnitCode: (code) => ownItems(auctionManager.getAllBidsForAdUnitCode(code)),
      findBidByAdId: (adId) => own(auctionManager.findBidByAdId(adId)),
      getLastAuctionId: () => auctionManager.getLastAuctionId(),
      getAuctions: () => auctionManager.getAuctions().map(scopedAuction),
      onExpiry: (handler) => auctionManager.onExpiry((auction) => handler(scopedAuction(auction))),
      index,
    },
    config: scopedConfig,
    events: scopedEvents,
    targeting: scopedTargeting,
    pbjs,
  };
}
