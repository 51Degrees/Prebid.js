import adapterManager from './adapterManager.js';
import { MODULE_TYPE_BIDDER } from './activities/modules.js';
import { auctionManager } from './auctionManager.js';
import { config } from './config.js';
import * as events from './events.js';
import { getGlobal } from './prebidGlobal.js';
import { targeting } from './targeting.js';
import { NO_RECEIVER, tdlControl } from './tdlControl.js';
import { labeledSeen } from './tdlDerived.js';
import { processBidderRequests } from './adapters/bidderFactory.js';
import { tdlScope } from './tdlScope.js';

/**
 * A module's reads of the data Prebid.js shares between modules, bound to the
 * module when the bundle is built. `plugins/tdlBinding.js` replaces a module's
 * imports of the configuration, the events, the auction manager, the targeting
 * and the page's global with the views made here, so the module's own source
 * is unchanged.
 *
 * A view gives each read the receiver's version, as `src/tdlScope.js` does,
 * and every other member is the shared object's own, so a module still writes
 * the configuration, emits events and calls the page's global as before.
 *
 * The receiver of a read is decided when the read is made:
 * - a module with one component reads as that component;
 * - a module with several, such as a bidder with aliases, reads as the bidder
 *   core is running, where that is one of them, and otherwise gets the version
 *   with every labeled element left out;
 * - a shared library reads as the bidder core is running, and otherwise gets
 *   the version with every labeled element left out.
 */

// One scope for each receiver, made when the receiver first reads.
const scopes = new Map();
function scopeOf([moduleType, moduleName]) {
  const key = `${moduleType}\u0000${moduleName}`;
  if (!scopes.has(key)) {
    scopes.set(key, tdlScope(moduleType, moduleName, { live: true }));
  }
  return scopes.get(key);
}

const NONE = [NO_RECEIVER, ''];

// The bidder core is running, where it is one of `bidders` or an alias of one
// of them. Its own code is used, as `tdlScope` does for an alias.
function runningBidder(bidders) {
  const current = config.getCurrentBidder();
  if (current == null) {
    return undefined;
  }
  if (bidders == null || bidders.includes(current) || bidders.includes(adapterManager.resolveAlias(current))) {
    return current;
  }
  return undefined;
}

function receiverOf(receivers) {
  if (receivers.library) {
    return () => {
      const bidder = runningBidder();
      return bidder == null ? NONE : [MODULE_TYPE_BIDDER, bidder];
    };
  }
  const components = receivers.components;
  if (components.length === 1) {
    const only = components[0];
    return () => only;
  }
  const bidders = components
    .filter(([moduleType]) => moduleType === MODULE_TYPE_BIDDER)
    .map(([, moduleName]) => moduleName);
  return () => {
    const bidder = runningBidder(bidders);
    return bidder == null ? NONE : [MODULE_TYPE_BIDDER, bidder];
  };
}

// A view of `target` whose `reads` are the receiver's and whose every other
// member is the target's own. A function is called on the target, and a write
// goes to the target.
function passThrough(target, reads) {
  return new Proxy(target, {
    get(object, key) {
      if (Object.prototype.hasOwnProperty.call(reads, key)) {
        return reads[key]();
      }
      const value = Reflect.get(object, key);
      return typeof value === 'function' ? value.bind(object) : value;
    },
    set(object, key, value) {
      return Reflect.set(object, key, value);
    },
  });
}

// A member of the scope chosen when it is read. A method chooses the scope
// again at each call, so a module that keeps the method, such as
// `const getConfig = config.getConfig`, still reads as the receiver of the
// call.
const memberOf = (pick, path) => path.reduce((value, key) => value?.[key], pick());
const scoped = (pick, path) => () => {
  const member = memberOf(pick, path);
  return typeof member === 'function' ? (...args) => memberOf(pick, path)(...args) : member;
};

const CONFIG_READS = ['getConfig', 'readConfig', 'getBidderConfig'];
const TARGETING_READS = ['getWinningBids', 'getAllTargeting'];
const AUCTION_MANAGER_READS = [
  'getBidsRequested',
  'getBidsReceived',
  'getAllWinningBids',
  'getNoBids',
  'getAdUnits',
  'getAllBidsForAdUnitCode',
  'findBidByAdId',
  'getAuctions',
  'onExpiry',
];
const INDEX_READS = ['getAuction', 'getAdUnit', 'getMediaTypes', 'getBidderRequest', 'getBidRequest', 'getOrtb2'];
// The page's global members that read request data. Every other member is
// the global's own, as it is on `window` for any code on the page.
const GLOBAL_READS = [
  'getUserIds',
  'getUserIdsAsEids',
  'getUserIdsAsEidBySource',
  'getUserIdsAsync',
  'refreshUserIds',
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
  'getEvents',
  'getConfig',
  'readConfig',
  'onEvent',
  'offEvent',
  'requestBids',
  'adUnits',
];
const EVENT_READS = ['on', 'off', 'listen', 'getEvents'];

const readsOf = (pick, path, names) => Object.fromEntries(names.map((name) => [name, scoped(pick, path.concat(name))]));

function eventsView(pick) {
  // The scope a handler was given to, so that it is taken off the same one.
  const registeredWith = new WeakMap();
  const register = (method) => (event, handler, ...rest) => {
    const scope = pick();
    if (typeof handler === 'function') {
      registeredWith.set(handler, scope);
    }
    return scope.events[method](event, handler, ...rest);
  };
  const own = {
    on: () => register('on'),
    listen: () => register('listen'),
    off: () => (event, handler, ...rest) => (registeredWith.get(handler) || pick()).events.off(event, handler, ...rest),
    getEvents: () => (...args) => pick().events.getEvents(...args),
  };
  const view = {};
  Object.keys(events).forEach((key) => Object.defineProperty(view, key, {
    enumerable: true,
    get: () => EVENT_READS.includes(key) ? own[key]() : events[key],
  }));
  return view;
}

// One view of each of core's auctions, whose calls are each made as the
// receiver of the call. A module that keys on the auction it reads, as in a
// WeakMap, finds the same view again whoever reads it.
function auctionViews(pick) {
  const views = new WeakMap();
  return (auction) => {
    if (auction == null || typeof auction !== 'object') {
      return auction;
    }
    if (!views.has(auction)) {
      const view = Object.create(null);
      Object.keys(pick().auctionOf(auction)).forEach((method) => {
        view[method] = (...args) => pick().auctionOf(auction)[method](...args);
      });
      views.set(auction, view);
    }
    return views.get(auction);
  };
}

/**
 * The views of the shared objects for a module or library.
 *
 * @param {{components: Array<[string, string]>}|{library: true}} receivers the
 *        components a module is a receiver as, from its metadata, or a shared
 *        library
 * @returns {Object} the views `plugins/tdlBinding.js` puts in place of the
 *          module's imports
 */
// One view of the page's global for each set of receivers, so every file
// bound to the same receivers, such as a module and its own spec, holds the
// same object. It reads live through the receiver's version and passes every
// write and call to the global.
const globalViews = new Map();

export function bindReads(receivers) {
  const receiver = receiverOf(receivers);
  const pick = () => scopeOf(receiver());
  const receiversKey = JSON.stringify(receivers);
  if (!globalViews.has(receiversKey)) {
    globalViews.set(receiversKey, new WeakMap());
  }
  const pbjsViews = globalViews.get(receiversKey);
  const auctionView = auctionViews(pick);
  return {
    config: passThrough(config, readsOf(pick, ['config'], CONFIG_READS)),
    events: eventsView(pick),
    targeting: passThrough(targeting, readsOf(pick, ['targeting'], TARGETING_READS)),
    auctionManager: passThrough(auctionManager, Object.assign(
      readsOf(pick, ['auctionManager'], AUCTION_MANAGER_READS.filter((name) => !['getAuctions', 'onExpiry'].includes(name))),
      {
        getAuctions: () => () => auctionManager.getAuctions().map(auctionView),
        onExpiry: () => (handler) => auctionManager.onExpiry((auction) => handler(auctionView(auction))),
        index: () => passThrough(auctionManager.index, Object.assign(
          readsOf(pick, ['auctionManager', 'index'], INDEX_READS.filter((name) => name !== 'getAuction')),
          { getAuction: () => (query) => auctionView(auctionManager.index.getAuction(query)) },
        )),
      },
    )),
    getGlobal: () => {
      const global = getGlobal();
      if (global == null || typeof global !== 'object') {
        return global;
      }
      if (!pbjsViews.has(global)) {
        pbjsViews.set(global, passThrough(global, readsOf(pick, ['pbjs'], GLOBAL_READS)));
      }
      return pbjsViews.get(global);
    },
  };
}

// Whether a value is one of core's hooks, as `hook()` in `src/hook.ts` makes.
const isHookable = (target) => typeof target === 'function' &&
  ['before', 'after', 'getHooks', 'removeAll'].every((method) => typeof target[method] === 'function');

// A module's hook function, given the receiver's version of what core hands
// it: the arguments of a before hook or the result of an after hook. What the
// module passes on through `next` is merged back into the real data, so a
// write may add or change elements the receiver could see, and an element it
// was not given stays where it was, even where the module passed on another
// object in its place. Until a labeled element has been seen on the page,
// the module gets the real data where nothing is left out, as it does without
// the rule. After that the version is the module's live view, where `kept`,
// so a module that keeps what its hook was handed sees nothing written to it
// later that it may not have.
const isPromise = (value) => Object.prototype.toString.call(value) === '[object Promise]';

// The receiver's side of a promise core hands a hook: `handed` resolves to the
// receiver's version of what core's promise resolves to, and `back` turns
// what the module passes on into a promise of the real value with the
// module's writes merged in under the write rule.
function promisedVersion(moduleType, moduleName, promise, kept) {
  const holder = {};
  let scope;
  const handed = promise.then((value) => {
    holder[0] = value;
    scope = kept ? tdlControl.keptScopeFor(moduleType, moduleName, holder) : tdlControl.writeScopeFor(moduleType, moduleName, holder);
    return scope.version[0];
  });
  const back = (passed) => Promise.all([handed, passed]).then(([, value]) => {
    scope.version[0] = value;
    scope.mergeBack();
    return holder[0];
  });
  return { handed, back };
}

// The receiver's side of a promise core hands a hook whose module is handed
// live views: `handed` resolves to the receiver's view of what core's promise
// resolves to, and `back` to what the module passes on, with core's object in
// place of each view.
function promisedView(moduleType, moduleName, promise) {
  let real;
  const handed = promise.then((value) => {
    real = value;
    return tdlControl.liveViewFor(moduleType, moduleName, value);
  });
  const back = (passed) => Promise.all([handed, passed]).then(([, value]) => tdlControl.liveResolveFor(moduleType, moduleName, value, real));
  return { handed, back };
}

// A module's hook function handed the receiver's live views, as `asReceiver`
// below hands its copies. What the module writes reaches core's data at once,
// and what it passes on through `next` is core's object for a view, and a
// value it made with core's object for each view in it and the elements it
// was not given that were in the value it replaces.
function asLiveReceiver(moduleType, moduleName, fn, real, args) {
  const resolve = (value, old) => tdlControl.liveResolveFor(moduleType, moduleName, value, old);
  return function (next) {
    const promised = new Map();
    args.forEach((value, index) => {
      if (isPromise(value)) {
        promised.set(index, promisedView(moduleType, moduleName, value));
      }
    });
    const onward = function (...given) {
      return next.apply(this, given.map((value, index) => promised.has(index) ? promised.get(index).back(value) : resolve(value, real[index])));
    };
    onward.bail = (result) => next.bail(resolve(result));
    const handed = args.map((value, index) => promised.has(index) ? promised.get(index).handed : tdlControl.liveViewFor(moduleType, moduleName, value));
    return fn.call(this, onward, ...handed);
  };
}

function asReceiver(receiver, fn, kept) {
  return function (next, ...args) {
    const [moduleType, moduleName] = receiver();
    const real = Object.assign({}, args);
    if (kept === LIVE && labeledSeen()) {
      return asLiveReceiver(moduleType, moduleName, fn, real, args).call(this, next);
    }
    const scope = kept && kept !== LIVE ? tdlControl.keptScopeFor(moduleType, moduleName, real) : tdlControl.writeScopeFor(moduleType, moduleName, real);
    // The pass may read the first label, so whether one has been seen is asked
    // again.
    if (kept === LIVE && labeledSeen()) {
      scope.mergeBack();
      return asLiveReceiver(moduleType, moduleName, fn, real, args).call(this, next);
    }
    const version = scope.version;
    const promised = new Map();
    args.forEach((value, index) => {
      if (isPromise(value)) {
        promised.set(index, promisedVersion(moduleType, moduleName, value, kept));
      }
    });
    if (version === real && promised.size === 0) {
      return fn.call(this, next, ...args);
    }
    const onward = function (...given) {
      const passed = given.map((value, index) => (promised.has(index) ? promised.get(index).back(value) : value));
      if (version === real) {
        return next.apply(this, passed);
      }
      Object.keys(version).forEach((key) => {
        if (Number(key) >= passed.length) {
          delete version[key];
        }
      });
      passed.forEach((value, index) => {
        version[index] = value;
      });
      scope.mergeBack();
      return next.apply(this, Array.from({ length: passed.length }, (_, index) => real[index]));
    };
    onward.bail = (result) => {
      scope.mergeBack();
      return next.bail(result);
    };
    const handed = Array.from({ length: args.length }, (_, index) =>
      promised.has(index) ? promised.get(index).handed : version[index]);
    return fn.call(this, onward, ...handed);
  };
}

// How a hook on `target` is handed core's data once a labeled element has been
// seen on the page: live views for each value it is handed (`LIVE`), or the
// module's live view of its arguments together (true).
const LIVE = 'live';
const keptAs = (target, method) =>
  (target === adapterManager.makeBidRequests && method === 'after') || target === processBidderRequests ? LIVE : true;

// One wrapper for each hook function of each set of receivers, so a module
// that later finds its hook with `getHooks({hook})`, to remove it, finds it.
const hookWrappers = new Map();

/**
 * A module's registrations of hooks on core functions, bound to the module
 * when the bundle is built. `plugins/tdlBinding.js` turns a module's
 * `x.before(...)`, `x.after(...)` and `x.getHooks(...)` into calls of the
 * function made here, which wraps the hook function where `x` is one of
 * core's hooks and otherwise calls the method as it was.
 *
 * @param {{components: Array<[string, string]>}} receivers the components a
 *        module is a receiver as, from its metadata
 * @returns {function(*, string, ...*): *} the call of a method on a value
 */
export function bindHooks(receivers) {
  const receiver = receiverOf(receivers);
  const receiversKey = JSON.stringify(receivers);
  if (!hookWrappers.has(receiversKey)) {
    hookWrappers.set(receiversKey, { wrappers: new WeakMap(), plainWrappers: new WeakMap(), liveWrappers: new WeakMap() });
  }
  const { wrappers, plainWrappers, liveWrappers } = hookWrappers.get(receiversKey);
  const wrap = (fn, kept) => {
    if (typeof fn !== 'function') {
      return fn;
    }
    const made = kept === LIVE ? liveWrappers : kept ? wrappers : plainWrappers;
    if (!made.has(fn)) {
      made.set(fn, asReceiver(receiver, fn, kept));
    }
    return made.get(fn);
  };
  return (target, method, ...args) => {
    if (!isHookable(target)) {
      return target[method](...args);
    }
    if (method === 'getHooks') {
      const [options, ...rest] = args;
      const hook = options?.hook;
      const made = typeof hook === 'function' ? (wrappers.get(hook) ?? liveWrappers.get(hook) ?? plainWrappers.get(hook)) : undefined;
      return target.getHooks(made != null ? { ...options, hook: made } : options, ...rest);
    }
    const [fn, ...rest] = args;
    // Once a labeled element has been seen on the page, the hook is handed the
    // module's live view of its arguments, and what makeBidRequests answers,
    // the bidder requests of a whole auction, and what processBidderRequests
    // is handed, each value's own live view.
    return target[method](wrap(fn, keptAs(target, method)), ...rest);
  };
}
