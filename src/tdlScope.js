import adapterManager from './adapterManager.js';
import { MODULE_TYPE_BIDDER } from './activities/modules.js';
import { auctionManager } from './auctionManager.js';
import { config } from './config.js';
import * as events from './events.js';
import { getGlobal } from './prebidGlobal.js';
import { targeting } from './targeting.js';
import { tdlControl } from './tdlControl.js';
import { deepAccess, isPlainObject, transformAdServerTargetingObj } from './utils.js';

/**
 * Scoped reads of the request data Prebid.js shares between modules, for a
 * module that reads it with no hand-off from core: the auctions, the
 * configuration, the targeting, the events and the page's global, with the
 * user IDs and ad units it holds. Each read gives the module its own group's
 * version of the data, under the TDL rule, with every element that names
 * terms the module and the publisher have not agreed left out.
 *
 * A module is a receiver under its type and name, which `versionFor` of
 * `tdlControl` turns into the receiver's key: a bidder's plain code for
 * `MODULE_TYPE_BIDDER`, and `<type>:<name>` for every other type, as in
 * `analytics:<code>`, `rtd:<name>`, `userId:<name>`, `prebid:<module>` and,
 * for a Prebid Server host, `s2s:<host>`. Every read asks `versionFor` for
 * the module's version, which answers data that names no terms as it is,
 * with nothing copied. The page's own calls, such as `pbjs.getUserIds()`,
 * are not changed, because the page is the publisher's own code.
 */

// What a module's read gives it: its live view of core's data once a labeled
// element has been seen on the page, so what it keeps leaves out whenever it is
// read what it may not have, one written there later too, and a write it may
// make reaches core's data, whenever it makes it. Until then it is its group's
// version, which is the data itself where it may have everything.
const versionScope = (moduleType, moduleName, data) => ({ version: tdlControl.versionFor(moduleType, moduleName, data), mergeBack() {} });
function readFor(moduleType, moduleName, data) {
  return tdlControl.liveScopeFor(moduleType, moduleName, data, versionScope).version;
}

// A receiver's version of each item of a list that a read builds afresh, such
// as every bid received across auctions. The items are shared data that last
// longer than the list, so each is asked for on its own. The list is given as
// it is where every item is, and an item the receiver may not have is left
// out.
function versionOfItems(read, list) {
  if (!Array.isArray(list)) {
    return read(list);
  }
  let changed = false;
  const versions = list.map((item) => {
    const version = read(item);
    changed = changed || version !== item;
    return version;
  });
  return changed ? versions.filter((version) => version !== undefined) : list;
}

// A receiver's version of each value of an object a read builds afresh, such
// as the whole configuration. The object is given as it is where every value
// is.
function versionOfValues(read, data) {
  if (!isPlainObject(data)) {
    return read(data);
  }
  let changed = false;
  const versions = {};
  Object.keys(data).forEach((key) => {
    const version = read(data[key]);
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

// Auction methods that give only an id, a time or a status.
const AUCTION_FACTS = [
  'getAuctionId',
  'getAuctionStart',
  'getAuctionEnd',
  'getTimeout',
  'getAuctionStatus',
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
  'getBidResponseByAdId',
  'getConsentMetadata',
];

// The page's own calls that change what is set up or ask core to act, and
// give back no request data.
const GLOBAL_ACTIONS = [
  'setConfig',
  'mergeConfig',
  'setBidderConfig',
  'mergeBidderConfig',
  'addAdUnits',
  'removeAdUnit',
  'setTargetingForGPTAsync',
  'setTargetingForAst',
  'renderAd',
  'markWinningBidAsUsed',
  'triggerBilling',
  'triggerUserSyncs',
  'removeUserSyncs',
  'refreshPageViewId',
  'convertCurrency',
];

// The page's own calls that answer a promise of request data.
const GLOBAL_PROMISED_READS = ['getUserIdsAsync', 'refreshUserIds'];

// A value that is not an object, or undefined in its place, so that nothing
// of core's own is given back.
const primitive = (value) => value !== null && (typeof value === 'object' || typeof value === 'function') ? undefined : value;

// The value at a dotted path, such as `user.id`, read from the version of
// the path's first part, so that a value inside an element the receiver may
// not have is withheld with it.
function atPath(version, rest) {
  return rest.length === 0 || version == null ? version : deepAccess(version, rest.join('.'));
}

// The code a bidder reads under. Core runs a bidder's code under the code its
// request goes out under, which for an alias is the alias's own code, and
// the rule judges that request under the same code. So where the bidder
// running now is the named bidder or an alias of it, its code is used.
function bidderCode(name) {
  const current = config.getCurrentBidder();
  return current != null && current !== name &&
    adapterManager.resolveAlias(current) === adapterManager.resolveAlias(name)
    ? current
    : name;
}

/**
 * The scoped reads for one module.
 *
 * @param {string} moduleType one of the `MODULE_TYPE_*` constants, or `'s2s'`
 *        for a Prebid Server host
 * @param {string|function(): string} moduleName the module's code or name, or
 *        a function that gives it when a read is made, for a module whose code
 *        is known only once the page enables it. A bidder named by its own
 *        code reads under an alias's code while core runs it as that alias
 * @param {{live: boolean}} [options] `live` where the reads are a module's
 *        own, as the build binds them, so each read gives the module its live
 *        view of core's data once a labeled element has been seen on the page.
 *        A library that hands each receiver its version itself, as the
 *        analytics library does, reads without it
 * @returns {Object} the module's reads of the auctions, the configuration, the
 *          targeting, the events and the page's global
 */
export function tdlScope(moduleType, moduleName, { live = false } = {}) {
  const named = typeof moduleName === 'function' ? moduleName : () => moduleName;
  const name = moduleType === MODULE_TYPE_BIDDER ? () => bidderCode(named()) : named;
  // The module's version of data core hands it, which is never a live view.
  const versionOf = (data) => tdlControl.versionFor(moduleType, name(), data);
  // What the module reads: its live view where the scope is the module's
  // own, bound to its code, and its version otherwise.
  const own = live ? (data) => readFor(moduleType, name(), data) : versionOf;
  const ownItems = (list) => versionOfItems(own, list);
  const ownValues = (data) => versionOfValues(own, data);

  // A scoped auction has no prototype, so core's auction is not reached
  // through it, and only the calls listed here. There is one for each auction,
  // so a module that keys on the auction it reads, as in a WeakMap, finds it
  // again.
  const scopedAuctions = new WeakMap();
  const scopedAuction = (auction) => {
    if (auction == null || typeof auction !== 'object') {
      return auction;
    }
    if (!scopedAuctions.has(auction)) {
      scopedAuctions.set(auction, makeScopedAuction(auction));
    }
    return scopedAuctions.get(auction);
  };
  const makeScopedAuction = (auction) => {
    const scoped = Object.create(null);
    AUCTION_READS.forEach((method) => {
      if (typeof auction[method] === 'function') {
        scoped[method] = (...args) => ownItems(auction[method](...args));
      }
    });
    AUCTION_FACTS.forEach((method) => {
      if (typeof auction[method] === 'function') {
        scoped[method] = (...args) => primitive(auction[method](...args));
      }
    });
    if (typeof auction.getAdUnitCodes === 'function') {
      scoped.getAdUnitCodes = () => (auction.getAdUnitCodes() || []).slice();
    }
    return scoped;
  };

  const index = {
    getAuction: (query) => scopedAuction(auctionManager.index.getAuction(query)),
  };
  AUCTION_INDEX_READS.forEach((method) => {
    index[method] = (query) => own(auctionManager.index[method](query));
  });
  // A bid request, its media types and the first party data of a request are
  // read from the version of the bidder request or auction that holds them,
  // so that they are withheld where what holds them is.
  const bidRequestOf = (query) => {
    const holder = auctionManager.index.getBidderRequest({ requestId: query?.requestId });
    if (holder == null) {
      return own(auctionManager.index.getBidRequest(query));
    }
    const version = own(holder);
    return version == null ? undefined : (version.bids || []).find((bid) => bid && bid.bidId === query.requestId);
  };
  index.getBidRequest = bidRequestOf;
  index.getMediaTypes = (query = {}) => {
    if (query.requestId != null) {
      const request = bidRequestOf({ requestId: query.requestId });
      if (request != null && (query.adUnitId == null || request.adUnitId === query.adUnitId)) {
        return request.mediaTypes;
      }
      return undefined;
    }
    return index.getAdUnit({ adUnitId: query.adUnitId })?.mediaTypes;
  };
  index.getOrtb2 = (query) => {
    const holder = auctionManager.index.getBidderRequest(query);
    if (holder?.ortb2) {
      return own(holder)?.ortb2;
    }
    const auction = auctionManager.index.getAuction(query);
    return auction == null ? undefined : own(auction.getFPD())?.global;
  };

  // The receiver's version of each argument of an event, such as the
  // outgoing request core gives after the bidder request, or undefined where
  // any of them is itself an element the receiver may not have.
  const ownArgs = (args) => {
    const versions = args.map(own);
    return versions.some((version, i) => version === undefined && args[i] !== undefined)
      ? undefined
      : versions;
  };
  // A subscriber is called with its version of every argument, and not at
  // all where any of them is itself an element it may not have.
  const handlers = new WeakMap();
  const wrapped = (handler) => {
    if (!handlers.has(handler)) {
      handlers.set(handler, (...args) => {
        const versions = ownArgs(args);
        if (versions !== undefined) {
          handler(...versions);
        }
      });
    }
    return handlers.get(handler);
  };
  // A listener is called with a copy of the event's record, with its type,
  // id, time and sequence number as core keeps them and the listener's
  // version of the payload, then its version of every argument, and not at
  // all where the payload or any argument is itself an element it may not
  // have.
  const listeners = new WeakMap();
  const wrappedListener = (listener) => {
    if (!listeners.has(listener)) {
      listeners.set(listener, (record, ...args) => {
        const version = own(record.args);
        const versions = ownArgs(args);
        if (version === undefined || versions === undefined) {
          return;
        }
        listener(Object.assign({}, record, { args: version }), ...versions);
      });
    }
    return listeners.get(listener);
  };

  const scopedEvents = {
    on: (event, handler, id) => events.on(event, wrapped(handler), id),
    listen: (event, listener, id) => events.listen(event, wrappedListener(listener), id),
    off: (event, handler, id) => events.off(event, handlers.get(handler) || listeners.get(handler) || handler, id),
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
  const configRead = (method) => configReadWith((...given) => config[method](...given));
  const configReadWith = (read) => (...args) => {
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
    if (args.length === 0) {
      return ownValues(read());
    }
    return readPath(read, args);
  };
  // A read of a path, dotted or given as a list. The configuration is asked
  // for the path as the module gave it. Where the path goes deeper than its
  // first part and the first part holds something the receiver may not have,
  // the value is taken from the receiver's version of the first part instead,
  // so that a value under a withheld parent is withheld with it.
  const readPath = (read, args) => {
    const path = typeof args[0] === 'string' ? args[0].split('.') : (Array.isArray(args[0]) ? args[0] : null);
    const value = read(...args);
    if (path == null || path.length <= 1) {
      return own(value);
    }
    const [topic, ...rest] = path;
    const held = read(topic, ...args.slice(1));
    const version = own(held);
    return version === held ? own(value) : atPath(version, rest);
  };
  const scopedConfig = {
    getConfig: configRead('getConfig'),
    readConfig: (...args) => readPath((...given) => config.readConfig(...given), args),
    getBidderConfig: () => own(config.getBidderConfig()),
  };
  // The page's getConfig and readConfig as the module may see them. Each calls
  // the global's own, as the module's code does, and gives the receiver's
  // version of what it answers.
  const globalConfigRead = (method) => configReadWith((...given) => getGlobal()[method](...given));

  const scopedTargeting = {
    getWinningBids: (...args) => ownItems(targeting.getWinningBids(...args)),
    getAllTargeting: (...args) => ownValues(targeting.getAllTargeting(...args)),
  };

  // The page's global as the module may see it, for the module's own code
  // and for code the module loads. It has no prototype, so neither the global
  // nor anything else of core's is reached through it, and only the calls
  // listed here. A read of request data gives the receiver's version, and
  // every other call gives back nothing that refers to core's own objects.
  const pbjs = Object.create(null);
  const define = (key, descriptor) => Object.defineProperty(pbjs, key, Object.assign({ enumerable: true, configurable: true }, descriptor));
  // A call of the global, made where the global has it.
  const callOf = (method, wrap) => (...args) => {
    const call = getGlobal()[method];
    return typeof call === 'function' ? wrap(call.apply(getGlobal(), args)) : undefined;
  };
  // A call the global has, only where it has it, so that a check such as
  // `typeof pbjs.getUserIds === 'function'` answers as it does on the global.
  const defineCall = (method, call) => define(method, {
    get: () => typeof getGlobal()[method] === 'function' ? call : undefined,
  });

  GLOBAL_READS.forEach((method) => defineCall(method, callOf(method, ownItems)));
  // A promise of request data is answered with the receiver's version of it.
  // A call that gives back no promise is answered as the other reads are.
  GLOBAL_PROMISED_READS.forEach((method) => defineCall(method, callOf(method, (promise) =>
    promise != null && typeof promise.then === 'function' ? promise.then(own) : ownItems(promise))));

  // The bids requestBids hands to its handler and resolves with.
  const requestBids = (options = {}, ...rest) => {
    const scoped = Object.assign({}, options);
    if (typeof options.bidsBackHandler === 'function') {
      scoped.bidsBackHandler = (bids, ...more) => options.bidsBackHandler(ownValues(bids), ...more);
    }
    const done = getGlobal().requestBids(scoped, ...rest);
    return done && typeof done.then === 'function'
      ? done.then((result) => isPlainObject(result) ? Object.assign({}, result, { bids: ownValues(result.bids) }) : result)
      : undefined;
  };

  // Calls of the global that the scope answers with its own read.
  Object.entries({
    // Text made from the targeting, so it is made from the module's version
    // of it, which leaves out a value made from a labeled element.
    getAdserverTargetingForAdUnitCodeStr: (adUnitCode) => adUnitCode
      ? transformAdServerTargetingObj(ownItems(getGlobal().getAdserverTargetingForAdUnitCode(adUnitCode)))
      : getGlobal().getAdserverTargetingForAdUnitCodeStr(adUnitCode),
    getEvents: scopedEvents.getEvents,
    getConfig: globalConfigRead('getConfig'),
    readConfig: globalConfigRead('readConfig'),
    onEvent: scopedEvents.on,
    offEvent: scopedEvents.off,
    requestBids,
  }).forEach(([method, read]) => defineCall(method, read));

  // Calls that change what the page has set up or ask core to act, and give
  // back no request data. Each gives back only a value that is not an object.
  GLOBAL_ACTIONS.forEach((method) => defineCall(method, callOf(method, primitive)));

  // The command queue. Core calls each command with nothing bound to it.
  ['que', 'cmd'].forEach((key) => define(key, {
    get: () => ({ push: (command) => primitive(getGlobal()[key]?.push(command)) }),
  }));
  define('version', { get: () => primitive(getGlobal().version) });
  define('installedModules', { get: () => (getGlobal().installedModules || []).slice() });
  define('adUnits', {
    get: () => ownItems(getGlobal().adUnits),
    set: (value) => { getGlobal().adUnits = value; },
  });
  // Left out on purpose: getEncryptedEidsForSource, which encodes a user ID
  // read in full into text that no version can be taken of; the calls that
  // register an adapter or enable analytics, since core then hands that code
  // its data; bidderSettings and every other property that is one of core's
  // own objects; and anything not listed here.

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
    // The module's version of data core hands it, for a hand-off that
    // gives each receiver its own version.
    versionOf,
    // The module's scoped version of one of core's auctions.
    auctionOf: scopedAuction,
    targeting: scopedTargeting,
    pbjs,
  };
}
