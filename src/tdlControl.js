import adapterManager, { liveBidRequestsWith, scopeCallbacksWith, versionCallbacksWith } from './adapterManager.js';
import { carryLabel, childAt, derivedKeysOf, derivedTermsIn, derivedTermsOf, isStandIn, labelDerived, labeledSeen, ownedByEachReceiver, ownNeededBy, realOf, termsAt, termsOf, termsWithin } from './tdlDerived.js';
import { versionNativeRequestsWith } from './native.js';
import { liveViews, recordCopy } from './tdlLiveView.js';
import { scopeAdServerTargetingWith, versionAdServerTargetingWith } from './targeting.js';
import { config } from './config.js';
import { getRefererInfo } from './refererDetection.js';
import { deepClone, isPlainObject, mergeDeep } from './utils.js';
import { MODULE_TYPE_BIDDER } from './activities/modules.js';
import { TDL_DICTIONARY } from './tdlDictionary.js';
import { versionCacheWith } from './videoCache.js';
import { scopeRenderedBidsWith, versionRenderedBidsWith } from './Renderer.js';

// The code a receiver is listed under in the dictionary. A bidder is listed under
// its plain code, as the bidder handling and the dictionary use it, while every
// other kind of module is listed under its type and its name.
function receiverCode(moduleType, moduleName) {
  return moduleType === MODULE_TYPE_BIDDER ? moduleName : `${moduleType}:${moduleName}`;
}

/**
 * The receiver type of a read that is no one receiver's, such as a shared
 * library's read outside any bidder's run. Its version leaves out every labeled
 * element, whatever the dictionary lists.
 */
export const NO_RECEIVER = 'none';

/**
 * Google's ad server, as a receiver: the module type and name of the code
 * `adserver:gam`, which GPT's targeting and the ad server's addresses go to.
 * AST's is `adserver:ast`.
 */
/**
 * The module type of Prebid Cache as a receiver, `cache:<host>`, for the
 * entries core stores there.
 */
export const CACHE = 'cache';

export const AD_SERVER = ['adserver', 'gam'];

/**
 * Keeps data created under a terms document from any party that has not agreed
 * those terms with the publisher, using a dictionary of agreed pairs built at
 * release time and inlined into the bundle. Nothing is fetched in the page.
 *
 * An element of a bid request names the terms documents it was created under in
 * `tdl` or in `ext.tdl`, as a list of addresses (a Terms Document Locator). The
 * sender is the page's own publisher, taken from Prebid's referer detection.
 * Each bidder, and each Prebid Server host, is a receiver. An element that names
 * terms goes to a receiver, with everything the element holds, only where the
 * dictionary lists that receiver for the publisher under every terms document
 * the element names. The publisher's own domain is looked up first, then each
 * parent domain, so a subdomain matches its parent's entry. A request in which
 * nothing names terms is left exactly as it was.
 *
 * A publisher can narrow, but not widen, what the dictionary allows, with
 * `tdl.deny`, a map of terms document to the receiver codes to withhold from.
 *
 * The rule is applied where core makes each bidder's request, so it covers the
 * data of every module, for bidders reached from the page and, through
 * `ext.prebid.data.eidpermissions`, for bidders reached through Prebid Server.
 */

export const MODULE_NAME = 'tdlControl';

const asDomain = (value) => typeof value === 'string' ? value.trim().toLowerCase() : '';

// The dictionary of agreed pairs the release step committed, keyed by terms
// document, then publisher domain, to receiver codes. It is imported directly,
// so it ships in this module's own code and is present whenever the rule runs.
const inlinedDictionary = () => TDL_DICTIONARY || {};

// A domain and each of its parent domains down to two labels, so a subdomain
// matches its parent's entry (for example www.news.example, then news.example).
// Referer detection keeps a port on the domain, so the port is dropped first.
function domainChain(domain) {
  const labels = asDomain(domain).replace(/:[0-9]+$/, '').split('.').filter(Boolean);
  const chain = [];
  for (let i = 0; i + 2 <= labels.length; i++) {
    chain.push(labels.slice(i).join('.'));
  }
  return chain;
}

// The Prebid Server host receiver codes, keyed `s2s:<host domain>`, that can
// carry a bidder's data. They are the host of every s2s configuration whose
// `bidders` names the bidder, and the host of every configuration that sets
// `allowUnknownBidderCodes`, which forwards any bidder's own fragment. A
// request-level element a bidder may have also reaches these hosts through
// `ext.prebid.data.eidpermissions`, so each such host must agree the terms as
// well as the bidder itself. Disabled configurations are counted too, since
// counting more hosts can only withhold.
function defaultHostsForBidder(bidder) {
  const s2s = config.getConfig('s2sConfig');
  const configs = Array.isArray(s2s) ? s2s : (s2s ? [s2s] : []);
  const hosts = new Set();
  configs.forEach((cfg) => {
    if (!isPlainObject(cfg)) {
      return;
    }
    const carries = (Array.isArray(cfg.bidders) && cfg.bidders.includes(bidder)) || cfg.allowUnknownBidderCodes;
    if (carries) {
      endpointsOf(cfg).forEach((endpoint) => {
        const host = hostOf(endpoint);
        if (host) {
          hosts.add(`s2s:${host}`);
        }
      });
    }
  });
  return Array.from(hosts);
}

function endpointsOf(cfg) {
  const endpoint = cfg && cfg.endpoint;
  if (typeof endpoint === 'string') {
    return [endpoint];
  }
  if (isPlainObject(endpoint)) {
    return Object.values(endpoint).filter((value) => typeof value === 'string');
  }
  return [];
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch (e) {
    return null;
  }
}

// Every terms document named anywhere in a part of a bid request.
const termsIn = termsWithin;

// The value a derived value's stand-in stands for. A pass reads the stand-in,
// which names the terms the value was derived under, and where the receiver
// may have those it reads the value too, so an element inside a value copied
// whole out of a labeled element, such as one item of a format, keeps its own
// terms. A getter that throws gives nothing.
function below(standIn) {
  try {
    return realOf(standIn);
  } catch (e) {
    return undefined;
  }
}

/**
 * Removes from a part of a bid request every element that names terms the
 * receiver may not have, with everything the element holds, and every value
 * derived from such an element.
 *
 * @param {*} node the part, which is changed in place
 * @param {function(string[]): boolean} allowed whether the receiver may have
 *        what was created under these terms documents
 * @returns {boolean} false where the part is itself such an element
 */
export function prune(node, allowed) {
  if (Array.isArray(node)) {
    for (let i = node.length - 1; i >= 0; i--) {
      if (!prune(node[i], allowed)) {
        node.splice(i, 1);
      }
    }
  } else if (isPlainObject(node)) {
    const terms = termsOf(node);
    if (terms.length > 0 && !allowed(terms)) {
      return false;
    }
    Object.keys(node).forEach((key) => {
      const carried = derivedTermsOf(node, key);
      if ((carried.length > 0 && !allowed(carried)) || !prune(node[key], allowed)) {
        delete node[key];
      }
    });
  }
  return true;
}

// Whether a part of the data holds an element that names terms the receiver
// may not have. An object reached a second time is not read again, so data
// that refers back to itself ends the search. Every property an object has of
// its own is read, because core hands out some request data through
// properties that are not enumerable, such as `userIdAsEids` on a bid.
function holdsWithheld(node, allowed, seen = new Set()) {
  // Most of what an event carries is text and numbers, which hold nothing,
  // so they are passed over before anything else is asked of them.
  if (node == null || typeof node !== 'object' || seen.has(node)) {
    return false;
  }
  if (Array.isArray(node)) {
    seen.add(node);
    return node.some((item) => holdsWithheld(item, allowed, seen));
  }
  if (!isPlainObject(node)) {
    return false;
  }
  seen.add(node);
  if (isWithheld(node, allowed)) {
    return true;
  }
  if (isStandIn(node) && holdsWithheld(below(node), allowed, seen)) {
    return true;
  }
  return Object.getOwnPropertyNames(node).some((key) => holdsWithheld(childAt(node, key, read), allowed, seen));
}

// Whether an object is an element the receiver may not have. The terms are
// read only where the object has a `tdl` or an `ext.tdl` property. An object
// whose terms cannot be read, because reading them throws, is taken to be
// one, so that nothing is handed on that the rule could not judge.
function isWithheld(node, allowed) {
  try {
    if (node.tdl === undefined && (node.ext == null || node.ext.tdl === undefined)) {
      return false;
    }
    const terms = termsOf(node);
    return terms.length > 0 && !allowed(terms);
  } catch (e) {
    return true;
  }
}

// What a property of an object gives when it is read. A getter that throws
// gives nothing, so that reading request data for the rule never stops an
// auction.
function read(node, key) {
  try {
    return node[key];
  } catch (e) {
    return undefined;
  }
}

/**
 * A receiver's own view of data that other receivers also hold, with every
 * element that names terms the receiver may not have left out, and everything
 * such an element holds. The data itself is not changed.
 *
 * Data in which the receiver may have everything is answered as it is, with
 * nothing copied. Otherwise each list and object that holds a left out
 * element, at any depth, is copied, and the parts that hold none are the same
 * objects the data holds. A copy of an object has the object's prototype and
 * its other properties as they are defined. A property read through a getter
 * that gave a part with a left out element has, in the copy, the value it gave
 * when the copy was made. Data that refers back to itself is copied with the
 * same shape, each reference leading to the copy of what it led to.
 *
 * @param {*} data the data, such as the payload of an event
 * @param {function(string[]): boolean} allowed whether the receiver may have
 *        what was created under these terms documents
 * @returns {*} the data or the receiver's copy of it, and undefined where the
 *          data is itself an element the receiver may not have
 */
export function view(data, allowed) {
  if (!holdsWithheld(data, allowed)) {
    return data;
  }

  // Every list and object in the data is read once, keeping what each of its
  // properties gave, which of them are elements the receiver may not have,
  // and which lists and objects hold each one.
  const children = new Map();
  const holders = new Map();
  const withheld = new Set();
  const visit = (node, holder) => {
    if (node == null || typeof node !== 'object') {
      return;
    }
    const isList = Array.isArray(node);
    if (!isList && !isPlainObject(node)) {
      return;
    }
    if (holders.has(node)) {
      holders.get(node).push(holder);
      return;
    }
    holders.set(node, [holder]);
    if (!isList && isWithheld(node, allowed)) {
      withheld.add(node);
      return;
    }
    const found = [];
    if (isList) {
      node.forEach((item) => found.push([null, item]));
    } else {
      Object.getOwnPropertyNames(node).forEach((key) => found.push([key, childAt(node, key, read)]));
    }
    children.set(node, found);
    found.forEach(([, value]) => visit(value, node));
    if (isStandIn(node)) {
      visit(below(node), node);
    }
  };
  visit(data, null);
  if (withheld.has(data)) {
    return undefined;
  }

  // A list or object is copied where it holds a left out element, or holds
  // something that is copied.
  const copied = new Set();
  const pending = Array.from(withheld);
  while (pending.length > 0) {
    holders.get(pending.pop()).forEach((holder) => {
      if (holder != null && !copied.has(holder)) {
        copied.add(holder);
        pending.push(holder);
      }
    });
  }

  // Each copy is made empty first and filled afterwards, so that a reference
  // back to an object that holds it leads to that object's copy.
  // A stand-in is never handed on, so it has no copy. The value it stands for
  // is copied in its place where it holds a left out element.
  const copies = new Map();
  copied.forEach((node) => {
    if (!isStandIn(node)) {
      copies.set(node, Array.isArray(node) ? [] : Object.create(Object.getPrototypeOf(node)));
    }
  });
  copied.forEach((node) => {
    const copy = copies.get(node);
    if (copy === undefined) {
      return;
    }
    if (Array.isArray(node)) {
      children.get(node).forEach(([, item]) => {
        if (!withheld.has(item)) {
          copy.push(copies.has(item) ? copies.get(item) : item);
        }
      });
      return;
    }
    children.get(node).forEach(([key, value]) => {
      // A left out element is left out even where it was also copied, because it
      // holds a left out element of its own, so this check comes first. A derived
      // value that is itself a left out element is left out too.
      const real = isStandIn(value) ? below(value) : value;
      if (withheld.has(value) || withheld.has(real)) {
        return;
      }
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (copies.has(real)) {
        Object.defineProperty(copy, key, { value: copies.get(real), enumerable: descriptor.enumerable, writable: true, configurable: true });
      } else {
        Object.defineProperty(copy, key, descriptor);
      }
      // A value derived from a labeled element keeps its terms in the copy.
      carryLabel(node, key, copy);
    });
    Object.getOwnPropertySymbols(node).forEach((symbol) => {
      Object.defineProperty(copy, symbol, Object.getOwnPropertyDescriptor(node, symbol));
    });
  });
  return copies.get(data);
}

/**
 * Takes out of the data every receiver shares each part that names terms, and
 * gives each receiver its own copy of that part with what the receiver may not
 * have removed.
 *
 * A part is an element that names terms, or the whole item of a list in which
 * something names terms. The whole item moves so that what a receiver may have
 * stays inside the item it belongs to, and the lists core merges for each
 * receiver hold no item twice.
 *
 * @param {Object} shared the data every receiver gets, changed in place
 * @param {Array<{allowed: function(string[]): boolean, tree: Object}>} receivers
 *        each receiver's own data, where `tree` is replaced when a part is added
 *        to it
 */
export function share(shared, receivers) {
  // The receiver's own data is merged last, as core merges it, so that it still
  // wins over what all receivers shared. A value derived from a labeled element
  // (`carried` are its terms) goes only to a receiver that may have it, and
  // keeps its terms there.
  const give = (path, part, carried = []) => receivers.forEach((receiver) => {
    if (carried.length > 0 && !receiver.allowed(carried)) {
      return;
    }
    const copy = part != null && typeof part === 'object' ? deepClone(part) : part;
    if (prune(copy, receiver.allowed) && (!Array.isArray(copy) || copy.length > 0)) {
      let wrapped = copy;
      for (let i = path.length - 1; i >= 0; i--) {
        const outer = { [path[i]]: wrapped };
        if (i === path.length - 1) {
          labelDerived(outer, path[i], carried);
        }
        wrapped = outer;
      }
      receiver.tree = mergeDeep({}, wrapped, receiver.tree);
    }
  });

  if (termsOf(shared).length > 0) {
    give([], shared);
    Object.keys(shared).forEach((key) => delete shared[key]);
    return;
  }

  const walk = (node, path) => Object.keys(node).forEach((key) => {
    const value = node[key];
    const here = path.concat(key);
    const carried = derivedTermsOf(node, key);
    if (carried.length > 0) {
      delete node[key];
      give(here, value, carried);
    } else if (Array.isArray(value)) {
      const parts = value.filter((item) => termsIn(item).size > 0);
      if (parts.length > 0) {
        const rest = value.filter((item) => !parts.includes(item));
        if (rest.length > 0) {
          node[key] = rest;
        } else {
          delete node[key];
        }
        give(here, parts);
      }
    } else if (isPlainObject(value)) {
      if (termsOf(value).length > 0) {
        delete node[key];
        give(here, value);
      } else {
        walk(value, here);
      }
    }
  });
  walk(shared, []);
}

// A canonical key for a set of terms documents, so two elements created under
// the same terms share one decision and one group. The addresses are sorted so
// the order they are listed in does not matter, and joined on a newline, which
// cannot appear in an address.
function termsKey(terms) {
  return terms.slice().sort().join('\n');
}

// Puts in a receiver's copy of an object the values the receiver gets its own
// of, such as a bid's getCpmInNewCurrency, each made for the receiver.
function giveOwn(node, copy, allowed) {
  const owned = allowed == null ? null : ownedByEachReceiver(node);
  if (owned == null) {
    return;
  }
  owned.forEach((make, key) => {
    const descriptor = Object.getOwnPropertyDescriptor(copy, key);
    if (descriptor !== undefined) {
      Object.defineProperty(copy, key, { value: make(allowed), enumerable: descriptor.enumerable, writable: true, configurable: true });
    }
  });
}

// The objects a receiver's version copies because it needs its own value in
// them, apart from those it leaves out. One whose value would give the
// receiver nothing it may not have, and hold back nothing it may, isn't
// copied for it.
const ownedIn = (analysis, withheld, allowed) => allowed == null ? [] : analysis.bound.filter((node) => !withheld.has(node) && ownNeededBy(node, allowed));

// Marks each object a receiver gets its own value in as copied, and its holders.
function seedOwned(owned, copied, pending) {
  owned.forEach((node) => {
    if (!copied.has(node)) {
      copied.add(node);
      pending.push(node);
    }
  });
}

// The key used for an element whose terms cannot be read, which no receiver may
// have. A null byte cannot be part of a real key.
const UNREADABLE_KEY = '\u0000';

// Whether an object names terms, and the terms where they can be read. An object
// has terms where it has a `tdl` or an `ext.tdl` property. Reading them can
// throw, through a getter, and then the object is one no receiver may have, so
// that nothing is handed on that the rule could not judge.
function labeledTerms(node) {
  try {
    if (node.tdl === undefined && (node.ext == null || node.ext.tdl === undefined)) {
      return { labeled: false };
    }
    return { labeled: true, readable: true, terms: termsOf(node) };
  } catch (e) {
    return { labeled: true, readable: false };
  }
}

// What a property of an object gives when it is read. A getter that throws gives
// nothing, so that reading request data for the rule never stops an auction.
function readProperty(node, key) {
  try {
    return node[key];
  } catch (e) {
    return undefined;
  }
}

/**
 * One pass over the data at a hand-off. It records, for every list and object,
 * the value of each of its properties (`children`) and which lists and objects
 * hold it (`holders`), so a version can be built for any group without reading
 * the data again. It finds every element that names terms (`labeled`), with the
 * index of its terms in `termSets`, or minus one where the terms cannot be read.
 * An element whose terms cannot be read is not descended into, so a getter that
 * throws is never reached twice. Every other labeled element is descended into,
 * because a group that may have it still gets what it holds.
 *
 * @param {*} data the data handed off
 * @returns {{children: Map, holders: Map, labeled: Array, termSets: Array}}
 */
function analyze(data) {
  const children = new Map();
  const holders = new Map();
  const labeled = [];
  const termSets = [];
  const indexByKey = new Map();
  const reals = new Map();
  const bound = [];
  const visit = (node, holder) => {
    if (node == null || typeof node !== 'object') {
      return;
    }
    const isList = Array.isArray(node);
    if (!isList && !isPlainObject(node)) {
      return;
    }
    if (holders.has(node)) {
      holders.get(node).push(holder);
      return;
    }
    holders.set(node, [holder]);
    if (!isList && ownedByEachReceiver(node) != null) {
      bound.push(node);
    }
    if (!isList) {
      const read = labeledTerms(node);
      if (read.labeled && !read.readable) {
        labeled.push({ node, setIndex: -1, key: UNREADABLE_KEY });
        return;
      }
      if (read.labeled) {
        const key = termsKey(read.terms);
        if (!indexByKey.has(key)) {
          indexByKey.set(key, termSets.length);
          termSets.push({ key, terms: read.terms });
        }
        labeled.push({ node, setIndex: indexByKey.get(key), key });
      }
    }
    const found = [];
    if (isList) {
      node.forEach((item) => found.push([null, item]));
    } else {
      Object.getOwnPropertyNames(node).forEach((key) => found.push([key, childAt(node, key, readProperty)]));
    }
    children.set(node, found);
    found.forEach(([, value]) => visit(value, node));
    // The value a derived value's stand-in stands for is read too, as it is.
    if (isStandIn(node)) {
      const real = below(node);
      reals.set(node, real);
      visit(real, node);
    }
  };
  visit(data, null);
  return { children, holders, labeled, termSets, reals, bound };
}

/**
 * Whether the data is still as a hand-off pass found it, so the versions built
 * from that pass are still correct and can be shared again. It walks the lists and
 * objects the pass descended into and checks each still holds the same properties,
 * in the same order, with the same values, by identity for an object and by value
 * for anything else. Where a container the pass descended into has gained, lost or
 * changed a property, an element may have been moved, linked, added, removed or
 * given terms there, so the pass is out of date and a new one is taken. A list or
 * object the pass did not descend into, a left out element and a leaf, is reached
 * only where its holder still holds it, so it does not need checking.
 *
 * @param {*} data the data handed off
 * @param {{children: Map}} analysis the hand-off pass to check against
 * @returns {boolean} true where the data is unchanged
 */
function matches(data, analysis) {
  const { children } = analysis;
  const seen = new Set();
  let current = true;
  const visit = (node) => {
    if (!current || node == null || typeof node !== 'object' || seen.has(node) || !children.has(node)) {
      return;
    }
    seen.add(node);
    const was = children.get(node);
    if (Array.isArray(node)) {
      if (node.length !== was.length) {
        current = false;
        return;
      }
      for (let i = 0; i < was.length; i++) {
        if (node[i] !== was[i][1]) {
          current = false;
          return;
        }
      }
      for (let i = 0; i < node.length; i++) {
        visit(node[i]);
      }
      return;
    }
    const keys = Object.getOwnPropertyNames(node);
    if (keys.length !== was.length) {
      current = false;
      return;
    }
    for (let i = 0; i < was.length; i++) {
      if (keys[i] !== was[i][0] || childAt(node, keys[i], readProperty) !== was[i][1]) {
        current = false;
        return;
      }
    }
    for (let i = 0; i < keys.length; i++) {
      visit(childAt(node, keys[i], readProperty));
    }
    // A stand-in still stands for the value the pass read below it.
    if (isStandIn(node)) {
      const real = below(node);
      if (real !== analysis.reals.get(node)) {
        current = false;
        return;
      }
      visit(real);
    }
  };
  visit(data);
  return current;
}

/**
 * A light pass over the data that finds every element that names terms, and the
 * distinct sets of terms they name, without the lists and objects a version is
 * built from. It is taken when there is no kept pass to reuse, so that a hand-off
 * whose data a group is left out nothing from, a page with no labels or a group
 * its pairs allow everything, gets the data itself with no heavier pass. An
 * element whose terms cannot be read is not descended into, so a getter that
 * throws is never reached twice.
 *
 * @param {*} data the data handed off
 * @returns {{labeled: Array, termSets: Array}}
 */
function surveyLabels(data) {
  const labeled = [];
  const termSets = [];
  const indexByKey = new Map();
  const seen = new Set();
  const bound = [];
  const visit = (node) => {
    if (node == null || typeof node !== 'object' || seen.has(node)) {
      return;
    }
    seen.add(node);
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!isPlainObject(node)) {
      return;
    }
    if (ownedByEachReceiver(node) != null) {
      bound.push(node);
    }
    const read = labeledTerms(node);
    if (read.labeled && !read.readable) {
      labeled.push({ node, key: UNREADABLE_KEY });
      return;
    }
    if (read.labeled) {
      const key = termsKey(read.terms);
      if (!indexByKey.has(key)) {
        indexByKey.set(key, termSets.length);
        termSets.push({ key, terms: read.terms });
      }
      labeled.push({ node, key });
    }
    Object.getOwnPropertyNames(node).forEach((k) => visit(childAt(node, k, readProperty)));
    if (isStandIn(node)) {
      visit(below(node));
    }
  };
  visit(data);
  return { labeled, termSets, bound };
}

/**
 * Builds one version of the data from a hand-off pass. The data itself is
 * answered where `withheld` is empty, with nothing copied. Undefined is answered
 * where the data is itself a left out element. Otherwise only the lists and
 * objects on a path from the root to a left out element are copied, and the rest
 * are the same objects the data holds. A copy keeps the object's prototype, its
 * symbol keys and the way each property is defined, data that refers back to
 * itself keeps its shape, and a property that gave a left out part has in the
 * copy the value it gave when the copy was made.
 *
 * @param {*} data the data handed off
 * @param {{children: Map, holders: Map}} analysis the hand-off pass
 * @param {Set} withheld the lists and objects the receiver may not have
 * @returns {*} the data, the receiver's copy of it, or undefined
 */
function buildVersion(data, analysis, withheld, allowed) {
  const owned = ownedIn(analysis, withheld, allowed);
  if (withheld.size === 0 && owned.length === 0) {
    return data;
  }
  if (withheld.has(data)) {
    return undefined;
  }
  const { children, holders } = analysis;

  // A list or object is copied where it holds a left out element, or holds
  // something that is copied, and where the receiver gets its own value in it.
  const copied = new Set();
  const pending = Array.from(withheld);
  seedOwned(owned, copied, pending);
  while (pending.length > 0) {
    holders.get(pending.pop()).forEach((holder) => {
      if (holder != null && !copied.has(holder)) {
        copied.add(holder);
        pending.push(holder);
      }
    });
  }

  // Each copy is made empty first and filled afterwards, so that a reference
  // back to an object that holds it leads to that object's copy.
  // A stand-in is never handed on, so it has no copy. The value it stands for
  // is copied in its place where it holds a left out element.
  // Each copy is recorded against the container it stands for, so core maps
  // a copy a module hands back to its own object.
  const copies = new Map();
  copied.forEach((node) => {
    if (!isStandIn(node)) {
      const copy = Array.isArray(node) ? [] : Object.create(Object.getPrototypeOf(node));
      copies.set(node, copy);
      recordCopy(copy, node);
    }
  });
  copied.forEach((node) => {
    const copy = copies.get(node);
    if (copy === undefined) {
      return;
    }
    if (Array.isArray(node)) {
      children.get(node).forEach(([, item]) => {
        if (!withheld.has(item)) {
          copy.push(copies.has(item) ? copies.get(item) : item);
        }
      });
      return;
    }
    children.get(node).forEach(([key, value]) => {
      // A left out element is left out even where it was also copied, because it
      // holds a left out element of its own, so this check comes first. A derived
      // value that is itself a left out element is left out too.
      const real = isStandIn(value) ? below(value) : value;
      if (withheld.has(value) || withheld.has(real)) {
        return;
      }
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (copies.has(real)) {
        Object.defineProperty(copy, key, { value: copies.get(real), enumerable: descriptor.enumerable, writable: true, configurable: true });
      } else {
        Object.defineProperty(copy, key, descriptor);
      }
      // A value derived from a labeled element keeps its terms in the copy.
      carryLabel(node, key, copy);
    });
    Object.getOwnPropertySymbols(node).forEach((symbol) => {
      Object.defineProperty(copy, symbol, Object.getOwnPropertyDescriptor(node, symbol));
    });
    giveOwn(node, copy, allowed);
  });
  return copies.get(data);
}

/**
 * Builds a module's version of data it is handed to change, and records what the
 * merge back needs. The version is built with the same copy as `buildVersion`, so
 * a copy keeps the prototype, the symbol keys, the way each property is defined,
 * the shape of data that refers back to itself, and a property read through a
 * getter that throws does not stop the build. It also records, for each copied
 * list or object, the elements it left out (`holes`), a snapshot of what the copy
 * held at build (`built`), the real container each copy stands for (`copyToReal`),
 * and the set of real containers that were copied (`copiedReals`).
 *
 * @param {*} data the data handed off
 * @param {{children: Map, holders: Map}} analysis the hand-off pass
 * @param {Set} withheld the lists and objects the module may not have
 * @param {{copies: WeakMap, open: WeakSet}} [stable] the copies one receiver
 *        was given before, by the real container, and those a scope not yet
 *        merged back still holds. A real container copied again is given the
 *        same copy, emptied and filled again, so a module that keeps a
 *        container it was handed, to know it again in a later hand-off, finds
 *        it. A copy an open scope holds is never reused.
 * @returns {Object} the version and what the merge back needs
 */
function buildVersionWithHoles(data, analysis, withheld, stable, allowed, all = false) {
  if (all) {
    return buildKeptCopy(data, analysis, withheld, stable, allowed);
  }
  const fresh = (node) => Array.isArray(node) ? [] : Object.create(Object.getPrototypeOf(node));
  const empty = (node) => {
    if (stable == null) {
      return fresh(node);
    }
    const kept = stable.copies.get(node);
    if (kept != null && !stable.open.has(kept) && Array.isArray(kept) === Array.isArray(node) && Object.getPrototypeOf(kept) === Object.getPrototypeOf(node)) {
      if (Array.isArray(kept)) {
        kept.length = 0;
      } else {
        Reflect.ownKeys(kept).forEach((key) => Reflect.deleteProperty(kept, key));
      }
      if (Reflect.ownKeys(kept).length === (Array.isArray(kept) ? 1 : 0)) {
        return kept;
      }
    }
    const copy = fresh(node);
    stable.copies.set(node, copy);
    return copy;
  };
  const owned = ownedIn(analysis, withheld, allowed);
  if (withheld.size === 0 && owned.length === 0) {
    return { version: data, holes: null, built: null, copyToReal: null, copiedReals: null, rootHidden: false };
  }
  if (withheld.has(data)) {
    // The whole of the data is an element the module may not have. It gets an
    // empty version to write into, and the real data is left as it is on merge
    // back, so none of it reaches the module and none of it is lost.
    return { version: fresh(data), holes: new Map(), built: new Map(), copyToReal: new Map(), copiedReals: new Set(), rootHidden: true };
  }
  const { children, holders } = analysis;

  // A list or object is copied where it holds a left out element, or holds
  // something that is copied, and where the receiver gets its own value in it.
  const copied = new Set();
  const pending = Array.from(withheld);
  seedOwned(owned, copied, pending);
  while (pending.length > 0) {
    holders.get(pending.pop()).forEach((holder) => {
      if (holder != null && !copied.has(holder)) {
        copied.add(holder);
        pending.push(holder);
      }
    });
  }

  const copies = new Map();
  const copyToReal = new Map();
  copied.forEach((node) => {
    if (isStandIn(node)) {
      return;
    }
    const copy = empty(node);
    copies.set(node, copy);
    copyToReal.set(copy, node);
  });

  // Each copy is filled as in `buildVersion`. The elements it leaves out are kept
  // as the holes of its real container, and a snapshot of what the copy holds at
  // build is kept so the merge back can tell what the module added, changed or
  // took out, and so one module's writes never undo another's.
  const holes = new Map();
  const built = new Map();
  copied.forEach((node) => {
    const copy = copies.get(node);
    if (copy === undefined) {
      return;
    }
    if (Array.isArray(node)) {
      const items = [];
      children.get(node).forEach(([, item]) => {
        if (withheld.has(item)) {
          items.push(item);
        } else {
          copy.push(copies.has(item) ? copies.get(item) : item);
        }
      });
      if (items.length > 0) {
        holes.set(node, { items });
      }
      built.set(node, copy.slice());
      return;
    }
    const keys = {};
    children.get(node).forEach(([key, value]) => {
      // A left out element is left out even where it was also copied, because it
      // holds a left out element of its own, so this check comes first.
      const real = isStandIn(value) ? below(value) : value;
      if (withheld.has(value) || withheld.has(real)) {
        keys[key] = realOf(value);
        return;
      }
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (copies.has(real)) {
        Object.defineProperty(copy, key, { value: copies.get(real), enumerable: descriptor.enumerable, writable: true, configurable: true });
      } else {
        Object.defineProperty(copy, key, descriptor);
      }
      // A value derived from a labeled element keeps its terms in the copy.
      carryLabel(node, key, copy);
    });
    Object.getOwnPropertySymbols(node).forEach((symbol) => {
      Object.defineProperty(copy, symbol, Object.getOwnPropertyDescriptor(node, symbol));
    });
    giveOwn(node, copy, allowed);
    if (Object.keys(keys).length > 0) {
      holes.set(node, { keys });
    }
    const snapshot = new Map();
    Object.keys(copy).forEach((key) => snapshot.set(key, copy[key]));
    built.set(node, snapshot);
  });

  return { version: copies.get(data), holes, built, copyToReal, copiedReals: new Set(copyToReal.values()), rootHidden: false, inData: holders };
}

/**
 * Builds the version of a module that may keep what it is handed, as
 * `buildVersionWithHoles` does, with every list and object the version holds
 * copied, not only those on the way to a left out element, so nothing written
 * to the data after the hand-off reaches the module. It records what the merge
 * back needs in the same form. A property is copied as the value it gave when
 * the version was built, which a getter on the data then can't change, and
 * keeps whether it is enumerable.
 *
 * @param {*} data the data handed off
 * @param {{children: Map}} analysis the hand-off pass
 * @param {Set} withheld the lists and objects the module may not have
 * @param {{copies: WeakMap, open: WeakSet}} stable the copies the receiver was
 *        given before, as for `buildVersionWithHoles`
 * @param {function(string[]): boolean} allowed whether the module may have
 *        what was created under some terms
 * @returns {Object} the version and what the merge back needs
 */
function buildKeptCopy(data, analysis, withheld, stable, allowed) {
  const { children, holders } = analysis;
  if (withheld.has(data)) {
    return { version: Array.isArray(data) ? [] : Object.create(Object.getPrototypeOf(data)), holes: new Map(), built: new Map(), copyToReal: new Map(), copiedReals: new Set(), rootHidden: true };
  }
  // Data that is no list or plain object, such as an instance of a class, is
  // handed as it is, as it is without the rule.
  if (!children.has(data)) {
    return { version: data, holes: null, built: null, copyToReal: null, copiedReals: null, rootHidden: false };
  }
  const copies = new Map();
  const copyToReal = new Map();
  const holes = new Map();
  const built = new Map();
  const fresh = (node) => {
    const kept = stable.copies.get(node);
    if (kept != null && !stable.open.has(kept) && Array.isArray(kept) === Array.isArray(node) && Object.getPrototypeOf(kept) === Object.getPrototypeOf(node)) {
      if (Array.isArray(kept)) {
        kept.length = 0;
      } else {
        Reflect.ownKeys(kept).forEach((key) => Reflect.deleteProperty(kept, key));
      }
      if (Reflect.ownKeys(kept).length === (Array.isArray(kept) ? 1 : 0)) {
        return kept;
      }
    }
    const copy = Array.isArray(node) ? [] : Object.create(Object.getPrototypeOf(node));
    stable.copies.set(node, copy);
    return copy;
  };
  // Whether a value is a list or object of the data the version copies.
  const copiable = (value) => value != null && typeof value === 'object' && children.has(value) && !withheld.has(value);
  function copyOf(node) {
    const done = copies.get(node);
    if (done !== undefined) {
      return done;
    }
    const copy = fresh(node);
    copies.set(node, copy);
    copyToReal.set(copy, node);
    const entries = children.get(node);
    if (Array.isArray(node)) {
      const items = [];
      for (let i = 0; i < entries.length; i++) {
        const item = entries[i][1];
        if (withheld.has(item)) {
          items.push(item);
        } else {
          copy.push(copiable(item) ? copyOf(item) : item);
        }
      }
      if (items.length > 0) {
        holes.set(node, { items });
      }
      built.set(node, copy.slice());
      return copy;
    }
    const keys = {};
    const snapshot = new Map();
    const allEnumerable = Object.keys(node).length === entries.length;
    for (let i = 0; i < entries.length; i++) {
      const key = entries[i][0];
      const value = entries[i][1];
      const real = isStandIn(value) ? below(value) : value;
      if (withheld.has(value) || withheld.has(real)) {
        keys[key] = realOf(value);
        continue;
      }
      const given = copiable(real) ? copyOf(real) : real;
      if ((allEnumerable || Object.prototype.propertyIsEnumerable.call(node, key)) && key !== '__proto__') {
        copy[key] = given;
        snapshot.set(key, given);
      } else {
        Object.defineProperty(copy, key, { value: given, enumerable: Object.prototype.propertyIsEnumerable.call(node, key), writable: true, configurable: true });
      }
      // A value derived from a labeled element keeps its terms in the copy.
      carryLabel(node, key, copy);
    }
    Object.getOwnPropertySymbols(node).forEach((symbol) => {
      Object.defineProperty(copy, symbol, Object.getOwnPropertyDescriptor(node, symbol));
    });
    // A value the receiver gets its own of is in the snapshot as it was given.
    if (ownedByEachReceiver(node) != null) {
      giveOwn(node, copy, allowed);
      Object.keys(copy).forEach((key) => snapshot.set(key, copy[key]));
    }
    if (Object.keys(keys).length > 0) {
      holes.set(node, { keys });
    }
    built.set(node, snapshot);
    return copy;
  }
  const version = copyOf(data);
  return { version, holes, built, copyToReal, copiedReals: new Set(copyToReal.values()), rootHidden: false, inData: holders };
}

/**
 * Merges a module's writes on its version back into the real data, in place,
 * keeping every element that was left out. A write to a part the version shared
 * with the data has already reached the data. For a copied container, the merge
 * applies only what the module changed from the version it was given, measured
 * against the build snapshot, so one module's writes never undo another's and the
 * left out elements, which are only in the real data, are never touched. Where the
 * module took out something it could see, everything inside it goes, left out
 * elements included, because a removal moves data to no one. Where it put a new
 * value in the place of a copied container, the left out elements inside the old
 * one are kept in the new value where it has a container of the same kind at the
 * same place, and are dropped where it hasn't. A left out element wins over a key
 * the module wrote with its name.
 *
 * @param {*} data the real data, changed in place
 * @param {Object} scope the result of `buildVersionWithHoles`
 */
function mergeVersionBack(data, scope) {
  const { version, holes, built, copyToReal, rootHidden } = scope;
  if (rootHidden || version === data || holes == null) {
    return;
  }
  const reconciled = new Set();
  const salvaged = new Set();
  // Every list and object that was in the data when the version was built, the
  // real containers the version stands for among them. A left out element is
  // kept only in a new value the module made, never in one of these, however the
  // module came to hold it, so it moves nowhere it wasn't.
  const inData = scope.inData || new Map();
  const reals = new Set(copyToReal.values());
  const madeByModule = (into) => !reals.has(into) && !inData.has(into);

  // The real containers whose copy the module still holds somewhere in the version
  // it left. One moved to another place is reconciled where it now is and keeps its
  // left out elements there, so it is not salvaged as if it were dropped, which
  // would both lose and duplicate what it holds.
  const survivors = new Set();
  (function collect(node, seen) {
    if (node == null || typeof node !== 'object' || seen.has(node)) {
      return;
    }
    seen.add(node);
    if (copyToReal.has(node)) {
      survivors.add(copyToReal.get(node));
    }
    if (Array.isArray(node)) {
      node.forEach((item) => collect(item, seen));
    } else {
      Object.keys(node).forEach((key) => collect(readProperty(node, key), seen));
    }
  })(version, new Set());
  const appendOnce = (list, item) => {
    if (Array.isArray(list) && list.indexOf(item) === -1) {
      list.push(item);
    }
  };
  // Assigns a key without stopping the merge, in case the real object holds it
  // behind a getter with no setter.
  const setKey = (object, key, value) => {
    try {
      object[key] = value;
    } catch (e) {
      try {
        Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true });
      } catch (e2) {}
    }
  };

  // Puts the left out elements deeper inside a real container the module replaced
  // into the value it put in its place, where that value has a container of the
  // same kind at the same place. Guarded against data that refers back to itself.
  function salvage(real, target) {
    if (salvaged.has(real)) {
      return;
    }
    salvaged.add(real);
    if (Array.isArray(real)) {
      const hole = holes.get(real);
      if (hole && hole.items && Array.isArray(target)) {
        hole.items.forEach((item) => appendOnce(target, item));
      }
      // Where the new list is as long as the copy was, each item stands in the
      // place of the old one, and keeps what was left out inside it where it has
      // the same shape.
      const snapshot = built.get(real) || [];
      if (Array.isArray(target) && target.length === snapshot.length) {
        snapshot.forEach((item, index) => {
          if (copyToReal.has(item)) {
            const childReal = copyToReal.get(item);
            const into = target[index];
            if (sameKind(childReal, into) && madeByModule(into)) {
              salvage(childReal, into);
            }
          }
        });
      }
      return;
    }
    if (!isPlainObject(real)) {
      return;
    }
    const hole = holes.get(real);
    if (hole && hole.keys && isPlainObject(target)) {
      Object.keys(hole.keys).forEach((key) => {
        if (!Object.prototype.hasOwnProperty.call(target, key)) {
          setKey(target, key, hole.keys[key]);
        }
      });
    }
    (built.get(real) || new Map()).forEach((value, key) => {
      if (value != null && typeof value === 'object' && copyToReal.has(value) && isPlainObject(target)) {
        const childReal = copyToReal.get(value);
        const into = readProperty(target, key);
        if (sameKind(childReal, into) && madeByModule(into)) {
          salvage(childReal, into);
        }
      }
    });
  }

  // What the module left in a copy, taken into the real data. A nested copy is
  // reconciled into the real container it stands for and that real container is
  // used, also inside a new container the module made, such as a spread copy, so
  // the real data holds no copy afterwards.
  const resolving = new Set();
  const resolve = (value) => {
    if (value == null || typeof value !== 'object') {
      return value;
    }
    if (copyToReal.has(value)) {
      const real = copyToReal.get(value);
      reconcile(real, value);
      return real;
    }
    if (!resolving.has(value) && (Array.isArray(value) || isPlainObject(value))) {
      resolving.add(value);
      if (Array.isArray(value)) {
        value.forEach((item, index) => {
          const resolved = resolve(item);
          if (resolved !== item) {
            value[index] = resolved;
          }
        });
      } else {
        Object.keys(value).forEach((key) => {
          const item = readProperty(value, key);
          const resolved = resolve(item);
          if (resolved !== item) {
            setKey(value, key, resolved);
          }
        });
      }
    }
    return value;
  };

  // The left out elements of a copied container the module put a new value in
  // place of, kept in the new value where it has the same shape, measured against
  // the build snapshot.
  const sameKind = (a, b) => (Array.isArray(a) && Array.isArray(b)) || (isPlainObject(a) && isPlainObject(b));
  const keepDropped = (before, into) => {
    if (before != null && typeof before === 'object' && copyToReal.has(before)) {
      const oldReal = copyToReal.get(before);
      if (!survivors.has(oldReal) && sameKind(oldReal, into) && madeByModule(into)) {
        salvage(oldReal, into);
      }
    }
    return into;
  };
  function reconcile(real, copy) {
    if (reconciled.has(copy)) {
      return;
    }
    reconciled.add(copy);
    if (Array.isArray(real) && Array.isArray(copy)) {
      const snapshot = built.get(real) || [];
      const now = new Set(copy);
      const atBuild = new Set(snapshot);
      // A copied item the module kept is reconciled where it is. The left out
      // items are only in the real data and are never in the snapshot, so they
      // stay in place.
      snapshot.forEach((item) => {
        if (copyToReal.has(item) && now.has(item)) {
          reconcile(copyToReal.get(item), item);
        }
      });
      // An item the module took out is removed, with everything inside it. Where
      // the list is as long as it was and a new item stands at the old one's place,
      // the new item replaces it there, and keeps the left out elements inside the
      // old one where it has the same shape.
      const replacedAt = copy.length === snapshot.length ? (index) => copy[index] : () => undefined;
      const placed = new Set();
      snapshot.forEach((item, index) => {
        if (!now.has(item)) {
          const realItem = copyToReal.has(item) ? copyToReal.get(item) : item;
          const at = real.indexOf(realItem);
          if (at !== -1) {
            const replacement = replacedAt(index);
            if (replacement !== undefined && !atBuild.has(replacement) && !placed.has(replacement)) {
              placed.add(replacement);
              real[at] = keepDropped(item, resolve(replacement));
            } else {
              real.splice(at, 1);
            }
          }
        }
      });
      // An item the module added is put at the end of the real data.
      copy.forEach((item) => {
        if (!atBuild.has(item) && !placed.has(item)) {
          real.push(resolve(item));
        }
      });
      // What the copy holds now is what a later merge back of the same version,
      // as a renderer's once its render has run, measures the module's writes
      // against, so each write is taken back once.
      built.set(real, copy.slice());
      return;
    }
    if (isPlainObject(real) && isPlainObject(copy)) {
      const snapshot = built.get(real) || new Map();
      const hiddenKeys = (holes.get(real) && holes.get(real).keys) || {};
      const now = new Set(Object.keys(copy));
      // A key the module took out is removed, with everything inside it, unless it
      // is a left out one.
      snapshot.forEach((value, key) => {
        if (!now.has(key) && !Object.prototype.hasOwnProperty.call(hiddenKeys, key)) {
          delete real[key];
        }
      });
      const after = new Map();
      // Only the keys the module added or changed are taken over, so another
      // module's writes to the same container are not undone, and a nested copy is
      // reconciled into the real data.
      Object.keys(copy).forEach((key) => {
        const value = copy[key];
        const before = snapshot.get(key);
        after.set(key, value);
        if (copyToReal.has(value)) {
          const nestedReal = copyToReal.get(value);
          reconcile(nestedReal, value);
          // Where this overwrote a different copied container that is now dropped,
          // keep that container's left out elements.
          if (before !== value) {
            keepDropped(before, nestedReal);
          }
          setKey(real, key, nestedReal);
          return;
        }
        if (snapshot.has(key) && before === value) {
          return;
        }
        setKey(real, key, keepDropped(before, resolve(value)));
      });
      // As for a list, what the copy holds now is what a later merge back
      // measures against.
      built.set(real, after);
      // A left out element wins over a key the module wrote with its name.
      Object.keys(hiddenKeys).forEach((key) => setKey(real, key, hiddenKeys[key]));
    }
  }

  reconcile(data, version);
}

/**
 * @param {Object} [options]
 * @param {Object} [options.dictionary] the agreed pairs, keyed by terms document
 *        then publisher domain to receiver codes
 * @param {function(): string} [options.pageDomain] the publisher's domain
 * @param {function(): Object} [options.deny] the `tdl.deny` map in force
 * @param {function(string): string[]} [options.hostsForBidder] the Prebid
 *        Server host receiver codes that can carry a given bidder's data
 * @returns {{applyToRequest: function, applyToImps: function, viewFor: function,
 *          versionFor: function}} the two hooks core attaches to
 *          `adapterManager.makeBidRequests` at load, the view of request data for
 *          one receiver that is not a bidder, and the grouped version of request
 *          data a module gets where core hands the same data to more than one
 */
export function tdlControlFactory({
  dictionary,
  pageDomain = () => getRefererInfo().domain,
  deny = () => (config.getConfig('tdl') || {}).deny || {},
  hostsForBidder = defaultHostsForBidder,
} = {}) {
  // The receiver codes the dictionary lists for the page's publisher under a
  // terms document, taking the entry of the page domain or its nearest parent.
  // The inlined dictionary is read when an auction first names a terms document,
  // not at module load, so a test may pass one in its place.
  const pairsFor = (termsUrl) => ((dictionary || inlinedDictionary())[termsUrl] || {});
  const allowedByTerms = new Map();
  const listedFor = (termsUrl) => {
    if (!allowedByTerms.has(termsUrl)) {
      const perTerms = pairsFor(termsUrl);
      const match = domainChain(pageDomain()).find((candidate) => perTerms[candidate]);
      allowedByTerms.set(termsUrl, new Set(match ? perTerms[match] : []));
    }
    return allowedByTerms.get(termsUrl);
  };

  // Whether a receiver code may have what was created under every one of the
  // terms documents: listed for the publisher under each, and denied by none.
  const permits = (code, termsUrls) => {
    if (!Array.isArray(termsUrls) || termsUrls.length === 0) {
      return false;
    }
    const denied = deny();
    return termsUrls.every((termsUrl) =>
      listedFor(termsUrl).has(code) &&
      !(Array.isArray(denied[termsUrl]) && denied[termsUrl].includes(code)));
  };

  // A bidder may have what was created under the terms where its own code is
  // permitted and every Prebid Server host that can carry its data is permitted
  // too. A bidder reached only from the page has no such host, so the host part
  // holds for it, and a bidder carried to more than one host needs each listed.
  const allowedForBidder = (bidder) => (terms) =>
    permits(bidder, terms) && hostsForBidder(bidder).every((host) => permits(host, terms));

  // Whether a receiver may have what was created under some terms. A bidder is
  // tested as `allowedForBidder`, because a bidder's data can go on to a Prebid
  // Server host that carries it, so the bidder and every such host must be paired,
  // not the bidder alone. Every other kind of module is tested by its receiver code.
  const allowedFor = (moduleType, moduleName) => moduleType === NO_RECEIVER
    ? () => false
    : moduleType === MODULE_TYPE_BIDDER
      ? allowedForBidder(moduleName)
      : (terms) => permits(receiverCode(moduleType, moduleName), terms);

  const biddersOf = (adUnits) => [].concat(...(adUnits || []).map((adUnit) => adUnit.bids || []))
    .map((bid) => bid.bidder)
    .filter(Boolean);

  // A receiver's own data with what it may not have removed. The data is copied
  // before anything is removed, because the lists in it can hold the same items
  // as another receiver's lists.
  function pruned(tree, allowed) {
    if (termsIn(tree).size === 0) {
      return tree;
    }
    const copy = deepClone(tree);
    return prune(copy, allowed) ? copy : {};
  }

  // Gives the data all receivers share to each of them as far as the rule
  // allows, and removes from each receiver's own data what it may not have.
  function apply(shared, receivers) {
    receivers.forEach((receiver) => {
      receiver.tree = receiver.tree && pruned(receiver.tree, receiver.allowed);
    });
    if (isPlainObject(shared)) {
      share(shared, receivers);
    }
  }

  /**
   * Applies the rule to the first party data of the request, before core merges
   * it for each bidder and hands it to Prebid Server.
   */
  // The terms of the floors each ad unit's bids are priced with, from the
  // floors setting and the ad unit's own, noted as core makes the bid requests.
  let floorTerms = new Map();
  // The ad units of the auction being made, by id, for what core copied from
  // them into each bid request.
  let adUnitsById = new Map();

  function applyToRequest(next, adUnits, auctionStart, auctionId, cbTimeout, labels, ortb2Fragments, ...rest) {
    const settingTerms = termsIn(config.getConfig('floors'));
    floorTerms = new Map((adUnits || []).map((adUnit) => [adUnit?.adUnitId ?? adUnit?.code, termsIn(adUnit?.floors, new Set(settingTerms))]));
    adUnitsById = new Map((adUnits || []).map((adUnit) => [adUnit?.adUnitId ?? adUnit?.code, adUnit]));
    if (isPlainObject(ortb2Fragments)) {
      const own = ortb2Fragments.bidder || {};
      const bidders = biddersOf(adUnits).concat(Object.keys(own));
      const receivers = bidders.filter((bidder, i) => bidders.indexOf(bidder) === i)
        .map((bidder) => ({ bidder, allowed: allowedForBidder(bidder), tree: own[bidder] }));
      apply(ortb2Fragments.global, receivers);
      receivers.filter((receiver) => receiver.tree).forEach((receiver) => {
        own[receiver.bidder] = receiver.tree;
        ortb2Fragments.bidder = own;
      });
    }
    return next.call(this, adUnits, auctionStart, auctionId, cbTimeout, labels, ortb2Fragments, ...rest);
  }

  // The sizes of the items of a banner format a receiver may have, as core
  // takes sizes from a format.
  const formatSizes = (format) => (Array.isArray(format) ? format : [])
    .filter((item) => isPlainObject(item) && ((item.w != null && item.h != null) || (item.wratio != null && item.hratio != null)))
    .map(({ w, h, wratio, hratio }) => [w ?? wratio, h ?? hratio]);

  /**
   * The checks every copy core made of an ad unit gets before it is handed on,
   * a bid request for one bidder and an ad unit copied for Prebid Server alike,
   * so the two can't drift apart. The media types get the receiver's view,
   * without fields core copied from a labeled ortb2Imp and without sizes taken
   * from a format item the receiver may not have. Each value core copied from
   * the ad unit that carries terms, such as a tid from a labeled ortb2Imp or the
   * native request made from labeled native params, stays only where the
   * receiver may have it, and carries its terms there. A floor is computed from
   * the floors it is priced with, so where they name terms the receiver may not
   * have, the copy gets no floor. A floor converted with the currency rates, or
   * matched on labeled data, is checked as getFloor gives it.
   *
   * @param {Object} copy the bid request or the ad unit copy, changed in place
   * @param {Object} adUnit the ad unit it was copied from
   * @param {function(string[]): boolean} allowed whether its receiver may have
   *        what was created under these terms
   * @param {string[]} [own] keys of the copy that are checked on their own, such
   *        as the bids of an ad unit copy, each for its own bidder
   */
  function applyToCopy(copy, adUnit, allowed, own = []) {
    const { mediaTypes } = copy;
    // The terms of the floor, read before anything is left out of floorData.
    const terms = Array.from(new Set([...derivedTermsIn(copy.floorData), ...(floorTerms.get(copy.adUnitId) || floorTerms.get(copy.adUnitCode) || floorTerms.get(copy.code) || [])]));
    const sizesTerms = Array.from(new Set([...derivedTermsOf(mediaTypes?.banner, 'sizes'), ...derivedTermsOf(mediaTypes?.video, 'playerSize'), ...derivedTermsOf(adUnit, 'sizes')]));
    if (isPlainObject(mediaTypes)) {
      const seen = view(mediaTypes, allowed);
      if (seen !== mediaTypes) {
        if (mediaTypes.banner?.sizes != null && isPlainObject(seen?.banner) && seen.banner.sizes == null) {
          // The sizes of the format items the receiver may have, where it has any.
          const sizes = formatSizes(seen.banner.format);
          if (sizes.length > 0) {
            seen.banner.sizes = sizes;
            // The sizes carry the terms of the items they come from.
            labelDerived(seen.banner, 'sizes', termsAt(seen.banner, 'format'));
          }
        }
        copy.mediaTypes = seen ?? {};
      }
    }
    // The sizes core copied to the top of the copy follow the media types: gone
    // where the receiver's view has no banner sizes, the sizes of the format
    // items it may have where those took their place, and labeled where kept.
    // Core takes them from the banner sizes, or from the video player size
    // where there are none.
    const sizesFrom = mediaTypes?.banner?.sizes != null ? ['banner', 'sizes'] : mediaTypes?.video?.playerSize != null ? ['video', 'playerSize'] : null;
    if (Object.prototype.hasOwnProperty.call(copy, 'sizes') && sizesFrom != null) {
      const [type, key] = sizesFrom;
      const now = copy.mediaTypes?.[type]?.[key];
      if (now == null) {
        delete copy.sizes;
      } else if (now !== mediaTypes[type][key]) {
        copy.sizes = now;
        carryLabel(copy.mediaTypes[type], key, copy, 'sizes');
      } else if (sizesTerms.length > 0) {
        if (allowed(sizesTerms)) {
          labelDerived(copy, 'sizes', sizesTerms);
        } else {
          delete copy.sizes;
        }
      }
    }
    // Every other list and object the copy holds, such as the floorData of a
    // bid request, gets the receiver's view, without what it may not have. The
    // ortb2 core merged for the receiver has had the rule already, and the
    // metrics hold no request data.
    Object.keys(copy).forEach((key) => {
      const value = copy[key];
      if (['mediaTypes', 'ortb2Imp', 'ortb2', 'metrics', ...own].includes(key) || value == null || typeof value !== 'object') {
        return;
      }
      const seen = view(value, allowed);
      if (seen === undefined) {
        delete copy[key];
      } else if (seen !== value) {
        copy[key] = seen;
      }
    });
    const keys = new Set([...derivedKeysOf(adUnit), ...derivedKeysOf(copy)]);
    keys.delete('sizes');
    keys.forEach((key) => {
      const copied = Array.from(new Set([...derivedTermsOf(adUnit, key), ...derivedTermsOf(copy, key)]));
      if (copied.length > 0 && Object.prototype.hasOwnProperty.call(copy, key)) {
        if (!allowed(copied)) {
          delete copy[key];
        } else {
          labelDerived(copy, key, copied);
        }
      }
    });
    if (typeof copy.getFloor === 'function' && terms.length > 0) {
      if (!allowed(terms)) {
        delete copy.getFloor;
      } else {
        labelDerived(copy, 'getFloor', terms);
      }
    }
    // A floor can carry terms of its own once it is computed, those of the
    // currency rates where it was converted to the currency asked for, and those
    // of the data its rule was matched on. getFloor checks them each time it is
    // called, since rates can arrive after the request is made, and gives no
    // floor where the receiver may not have what they were created under. A
    // floor in the floors' own currency doesn't depend on the rates.
    if (typeof copy.getFloor === 'function') {
      const floorOf = copy.getFloor;
      copy.getFloor = {
        getFloor(...args) {
          const floor = floorOf.apply(this, args);
          const carried = derivedTermsOf(floor, 'floor');
          return carried.length > 0 && !allowed(carried) ? {} : floor;
        },
      }.getFloor;
    }
  }

  /**
   * Applies the rule to the data of each impression. A bidder reached from the
   * page has its own copy by now. The ad units copied for Prebid Server still
   * share theirs between the bidders on each ad unit, and a labeled element
   * reaches a server bidder only where its host is a listed receiver too.
   */
  function applyToImps(next, bidderRequests) {
    (bidderRequests || []).forEach((bidderRequest) => {
      (bidderRequest.bids || []).forEach((bid) => {
        const adUnit = adUnitsById.get(bid.adUnitId) || adUnitsById.get(bid.adUnitCode);
        // The tid core put in the request's ortb2Imp from the ad unit, such as
        // one a twin ad unit took from a labeled ortb2Imp, carries its terms.
        // The ad unit core made the request from was a copy that lost them.
        if (isPlainObject(bid.ortb2Imp?.ext) && bid.ortb2Imp.ext.tid != null && bid.ortb2Imp.ext.tid === adUnit?.transactionId) {
          carryLabel(adUnit, 'transactionId', bid.ortb2Imp.ext, 'tid');
        }
        if (bid.ortb2Imp) {
          bid.ortb2Imp = pruned(bid.ortb2Imp, allowedForBidder(bid.bidder));
        }
        applyToCopy(bid, adUnit, allowedForBidder(bid.bidder));
      });
      (bidderRequest.adUnitsS2SCopy || []).forEach((adUnit) => {
        const receivers = (adUnit.bids || []).filter((bid) => bid.bidder)
          .map((bid) => ({ bid, allowed: allowedForBidder(bid.bidder), tree: bid.ortb2Imp }));
        apply(adUnit.ortb2Imp, receivers);
        receivers.filter((receiver) => receiver.tree).forEach((receiver) => {
          receiver.bid.ortb2Imp = receiver.tree;
        });
        // The copy goes to the Prebid Server adapter for every bidder on it, so
        // what it carries stays only where each of them, and so each host
        // carrying them, may have it. A copy with no named bidder names no
        // receiver, so it keeps nothing labeled. Each bid on the copy is checked
        // for its own bidder too.
        const real = adUnitsById.get(adUnit.adUnitId) || adUnitsById.get(adUnit.code);
        receivers.forEach(({ bid }) => applyToCopy(bid, real, allowedForBidder(bid.bidder)));
        applyToCopy(adUnit, real, (terms) => receivers.length > 0 && receivers.every((receiver) => receiver.allowed(terms)), ['bids']);
      });
    });
    return next.call(this, bidderRequests);
  }

  /**
   * The view of request data for a module that is not a bidder, such as an
   * analytics adapter or a real time data submodule. The module is a receiver
   * under the code `<module type>:<module name>`, for example `analytics:ga`
   * or `rtd:provider`, and gets every element that names terms only where the
   * dictionary lists that code for the publisher under each of them.
   *
   * @param {string} moduleType the type of module, one of the `MODULE_TYPE_*`
   *        constants
   * @param {string} moduleName the module's code or name
   * @param {*} data the request data core is about to hand to the module
   * @returns {*} the data, or the module's own copy of it with what it may not
   *          have left out
   */
  function viewFor(moduleType, moduleName, data) {
    return view(data, allowedFor(moduleType, moduleName));
  }

  // Each hand-off's pass and the versions built from it, kept by the data object
  // so the receivers of the hand-off share them. They are used again only where
  // the data still matches the pass.
  const handoffs = new WeakMap();

  /**
   * A module's version of request data core hands to more than one module at the
   * same point, such as an event to the analytics adapters or a hook call to the
   * real time data submodules. Receivers that may have the same elements share one
   * version, built once for the group. The module is a receiver under the code
   * `<module type>:<module name>` from the `MODULE_TYPE_*` constants, and under its
   * plain code for a bidder.
   *
   * The pass over the data and the versions built from it are kept by the data
   * object and shared across the hand-off. Before they are used again, the data is
   * checked against the pass, and where a receiver has moved, linked, added,
   * removed or given terms to anything the versions could share, a new pass is
   * taken and the versions are built again. So the work is shared where the data
   * holds still, and no receiver is ever given an element it is not paired for.
   *
   * @param {string} moduleType the type of module, a `MODULE_TYPE_*` constant
   * @param {string} moduleName the module's code or name
   * @param {*} data the request data core is about to hand to the module
   * @returns {*} the data, or the group's version of it with what the module may
   *          not have left out, and undefined where the data is itself such an
   *          element
   */
  function versionFor(moduleType, moduleName, data) {
    if (data == null || typeof data !== 'object') {
      return data;
    }
    const allowed = allowedFor(moduleType, moduleName);
    let handoff = handoffs.get(data);
    if (!handoff || !matches(data, handoff.analysis)) {
      // There is no kept pass to reuse. A light survey finds the labels, and so
      // the group's signature, without the heavier pass. Where the group is left
      // out nothing, a page with no labels or a group its pairs allow everything,
      // there is no copy to share, so the data is answered as it is and the heavier
      // pass and its check are not run. The survey is taken at every call, so an
      // element a receiver added to shared data mid hand-off is seen.
      // A receiver that needs no value of its own, as where nothing is labeled,
      // gets the data itself, as it would without the rule.
      const survey = surveyLabels(data);
      const ownNeeded = survey.bound.some((node) => ownNeededBy(node, allowed));
      if (survey.labeled.length === 0 && !ownNeeded) {
        return data;
      }
      const signature = survey.termSets.map((set) => allowed(set.terms) ? '1' : '0').join(',');
      if (!ownNeeded && !signature.includes('0') && !survey.labeled.some((element) => element.key === UNREADABLE_KEY)) {
        return data;
      }
      // The group is left out something, so there is a copied version worth keeping
      // and sharing. The heavier pass is taken and kept with the data, so matches
      // and the shared versions are used only from here on.
      handoff = { analysis: analyze(data), versions: new Map() };
      handoffs.set(data, handoff);
    }
    const analysis = handoff.analysis;
    // One receiver of each group's signature over the hand-off's terms stands in
    // for the group, so one version is built and shared.
    const signature = analysis.termSets.map((set) => allowed(set.terms) ? '1' : '0').join(',');
    // Where the receiver needs its own value of something the data holds, it
    // gets a version of its own. Whether it does is read at each hand-off.
    const ownNeeded = analysis.bound.some((node) => ownNeededBy(node, allowed));
    const key = ownNeeded ? `${signature}\u0001${receiverCode(moduleType, moduleName)}` : signature;
    if (!handoff.versions.has(key)) {
      // A group that may have every set of terms, that is held back from no
      // element whose terms cannot be read, and that needs no value of its own,
      // gets the data itself with nothing copied.
      const withholdsNothing = !ownNeeded && !signature.includes('0') &&
        !analysis.labeled.some((element) => element.setIndex === -1);
      if (withholdsNothing) {
        handoff.versions.set(key, data);
      } else {
        const withheld = new Set();
        analysis.labeled.forEach(({ node, setIndex }) => {
          if (setIndex === -1 || !allowed(analysis.termSets[setIndex].terms)) {
            withheld.add(node);
          }
        });
        // A version shared by a group gets no receiver's own value, so a copy
        // holds the value of the data there.
        handoff.versions.set(key, buildVersion(data, analysis, withheld, ownNeeded ? allowed : null));
      }
    }
    return handoff.versions.get(key);
  }

  /**
   * A module's write scope over data core hands it to change, such as an RTD
   * submodule's `ortb2Fragments` or `adUnits` in `getBidRequestData`. The module
   * is a receiver under the code `<module type>:<module name>`.
   *
   * `version` is the module's version of the data. Every element the module may
   * not have is left out, the containers on the path to a left out element are
   * copied, and everything else is shared with the data so a write to it reaches
   * the data at once. `mergeBack()`, called after the module has written, takes
   * the writes it made to the copied containers into the data, in place, and keeps
   * every left out element where it was.
   *
   * @param {string} moduleType the type of module, a `MODULE_TYPE_*` constant
   * @param {string} moduleName the module's code or name
   * @param {*} data the data core is about to hand the module to change
   * @param {boolean|function(): boolean} [all] whether every list and object of
   *        the version is copied, or a check of it asked after the pass over the
   *        data
   * @returns {{version: *, mergeBack: function(): void}}
   */
  // The copies each receiver was given in a write scope, so a module that keeps a
  // container it was handed, in a hook or in getBidRequestData, knows it again in
  // a later hand-off, as transfon knows the ortb2Fragments it blocks and encypher
  // the ad units it took over.
  const stableCopies = new Map();
  function stableFor(moduleType, moduleName) {
    const key = `${moduleType}\u0000${moduleName}`;
    if (!stableCopies.has(key)) {
      stableCopies.set(key, { copies: new WeakMap(), open: new WeakSet() });
    }
    return stableCopies.get(key);
  }

  function writeScopeFor(moduleType, moduleName, data, all = false) {
    if (data == null || typeof data !== 'object') {
      return { version: data, mergeBack() {} };
    }
    const allowed = allowedFor(moduleType, moduleName);
    const analysis = analyze(data);
    const withheld = new Set();
    analysis.labeled.forEach(({ node, setIndex }) => {
      if (setIndex === -1 || !allowed(analysis.termSets[setIndex].terms)) {
        withheld.add(node);
      }
    });
    const stable = stableFor(moduleType, moduleName);
    // Whether every list and object is copied is asked after the pass, which
    // reads the terms of what the data holds.
    const scope = buildVersionWithHoles(data, analysis, withheld, stable, allowed, typeof all === 'function' ? all() : all);
    const held = scope.copyToReal == null ? [] : Array.from(scope.copyToReal.keys());
    held.forEach((copy) => stable.open.add(copy));
    return {
      version: scope.version,
      mergeBack() {
        held.forEach((copy) => stable.open.delete(copy));
        mergeVersionBack(data, scope);
      },
    };
  }

  /**
   * A module's scope over data it is handed and may keep, to read later, such
   * as a bid in onBidWon or the ad units in getBidRequestData. Once a labeled
   * element has been seen on the page, in the data itself or before, it is the
   * module's live view of the data, as `liveScopeFor` gives, so an element the
   * module may not have is left out whenever it reads, one written after the
   * hand-off too, and a write it may make reaches the data at once, after the
   * call returns too. Until then it is `writeScopeFor`, which hands the data
   * itself where nothing is withheld.
   *
   * @param {string} moduleType the type of module, a `MODULE_TYPE_*` constant
   * @param {string} moduleName the module's code or name
   * @param {*} data the data core is about to hand the module
   * @returns {{version: *, mergeBack: function(): void}}
   */
  function keptScopeFor(moduleType, moduleName, data) {
    return liveScopeFor(moduleType, moduleName, data);
  }

  // Each receiver's live views, made when the receiver is first handed one.
  const liveViewsByReceiver = new Map();
  function liveViewsFor(moduleType, moduleName) {
    const key = `${moduleType}\u0000${moduleName}`;
    if (!liveViewsByReceiver.has(key)) {
      liveViewsByReceiver.set(key, liveViews(allowedFor(moduleType, moduleName)));
    }
    return liveViewsByReceiver.get(key);
  }

  /**
   * A module's live view of data it is handed and may keep, in place of a copy.
   * Once a labeled element has been seen on the page, in the data itself or
   * before, the module is handed a Proxy over the data that applies its
   * version at each read, so an element it may not have is left out whenever
   * it is read, one written after the hand-off too, and a write it may make
   * reaches the data at once under the write rule, whenever it is made. Until
   * then it is handed what `before` gives, as it was before.
   *
   * @param {string} moduleType the type of module, a `MODULE_TYPE_*` constant
   * @param {string} moduleName the module's code or name
   * @param {*} data the data core is about to hand the module
   * @param {function(string, string, *): {version: *, mergeBack: function(): void}} [before]
   *        the scope the module is handed until a label has been seen,
   *        `writeScopeFor` where it isn't given
   * @returns {{version: *, mergeBack: function(): void}}
   */
  function liveScopeFor(moduleType, moduleName, data, before = writeScopeFor) {
    if (data == null || typeof data !== 'object') {
      return { version: data, mergeBack() {} };
    }
    if (!labeledSeen()) {
      const scope = before(moduleType, moduleName, data);
      // The pass `before` takes may read the first label, so it is asked again.
      if (!labeledSeen()) {
        return scope;
      }
      scope.mergeBack();
    }
    return { version: liveViewsFor(moduleType, moduleName).viewOf(data), mergeBack() {} };
  }

  /**
   * The receiver's live view of `data` where a label has been seen, and the
   * data itself otherwise, for a hand-off that is handed the data itself
   * until then.
   *
   * @param {string} moduleType the type of module, a `MODULE_TYPE_*` constant
   * @param {string} moduleName the module's code or name
   * @param {*} data the data
   * @returns {*}
   */
  function liveViewFor(moduleType, moduleName, data) {
    return labeledSeen() ? liveViewsFor(moduleType, moduleName).viewOf(data) : data;
  }

  /**
   * What a module's write of `value` in place of core's `old` puts in core's
   * data, where the module was handed live views: core's object for a view, and
   * a value the module made with every view in it turned into core's object and
   * the left out elements of `old` kept in it.
   *
   * @param {string} moduleType the type of module, a `MODULE_TYPE_*` constant
   * @param {string} moduleName the module's code or name
   * @param {*} value what the module wrote or passed on
   * @param {*} old core's value it takes the place of
   * @returns {*}
   */
  function liveResolveFor(moduleType, moduleName, value, old) {
    return liveViewsFor(moduleType, moduleName).resolve(value, old);
  }

  /**
   * Whether every host a Prebid Server configuration sends to may have what was
   * created under the terms. A configuration that names no host fails closed.
   *
   * @param {Object} s2sConfig the configuration
   * @param {string[]} terms the terms documents
   * @returns {boolean}
   */
  function hostsMayHave(s2sConfig, terms) {
    const hosts = endpointsOf(s2sConfig).map(hostOf);
    return hosts.length > 0 && hosts.every((host) => host != null && permits(`s2s:${host}`, terms));
  }

  return { applyToRequest, applyToImps, viewFor, versionFor, writeScopeFor, keptScopeFor, liveScopeFor, liveViewFor, liveResolveFor, hostsMayHave };
}

// Core puts the rule in force for every auction at load, so it covers every
// build with no module to add and no call to make. The hooks go in after every
// hook that adds to a request, which all have a higher priority, so the terms
// they name are seen.
const installed = tdlControlFactory();
adapterManager.makeBidRequests.before(installed.applyToRequest, 1);
adapterManager.makeBidRequests.after(installed.applyToImps);

/**
 * The rule core has in force, for the places where core hands request data to a
 * module that is not a bidder. Core hands one receiver its view with
 * `tdlControl.viewFor`, and a group of receivers of the same hand-off their
 * shared versions with `tdlControl.versionFor`. Both go through this object, so a
 * test can put a rule with its own dictionary in their place.
 */
export { labelDerived, termsOf };

export const tdlControl = { viewFor: installed.viewFor, versionFor: installed.versionFor, writeScopeFor: installed.writeScopeFor, keptScopeFor: installed.keptScopeFor, liveScopeFor: installed.liveScopeFor, liveViewFor: installed.liveViewFor, liveResolveFor: installed.liveResolveFor, hostsMayHave: installed.hostsMayHave };

// A bidder's callbacks, such as onBidWon, are handed the bidder's own version
// in a write scope, so what the callback writes to the parts it can see is
// taken back into the parameter under the write rule. Once a labeled element
// has been seen on the page, it is the bidder's live view, as a bidder may keep
// what it is handed. What core reads for a bidder, such as the price
// for its creative, is the bidder's own version.
versionCallbacksWith((bidder, param) => tdlControl.versionFor(MODULE_TYPE_BIDDER, bidder, param));
scopeCallbacksWith((bidder, param) => tdlControl.keptScopeFor(MODULE_TYPE_BIDDER, bidder, param));
// A bidder's isBidRequestValid and buildRequests are handed its live view of
// core's bid requests once a labeled element has been seen on the page, so a
// bidder that keeps them reads its own version whenever it reads.
liveBidRequestsWith((bidder, value) => tdlControl.liveViewFor(MODULE_TYPE_BIDDER, bidder, value));
// A creative's native response is built from its bidder's version of the ad
// unit's request.
versionNativeRequestsWith((bidder, value) => tdlControl.versionFor(MODULE_TYPE_BIDDER, bidder, value));
// An ad server is a receiver of its own, `adserver:gam` for GPT and
// `adserver:ast` for AST, for the targeting core sets on the page's ad slots.
versionAdServerTargetingWith((server, targetingSet) => tdlControl.versionFor(AD_SERVER[0], server, targetingSet) ?? {});
// Once a labeled element has been seen on the page, the ad server is handed
// its live view of the targeting, so what is written to core's targeting
// later reaches what the ad server kept only where it may have it. What core
// writes through the view as it sets the targeting, such as a value split into
// a list, reaches core's targeting.
scopeAdServerTargetingWith((server, targetingSet) => {
  if (!labeledSeen()) {
    return { version: tdlControl.versionFor(AD_SERVER[0], server, targetingSet) ?? {}, mergeBack() {} };
  }
  const scope = tdlControl.keptScopeFor(AD_SERVER[0], server, targetingSet);
  return { version: scope.version ?? {}, mergeBack: scope.mergeBack };
});
versionCacheWith((host, value) => tdlControl.versionFor(CACHE, host, value));
// A renderer the bidder supplied is handed its bidder's version of the bid, as
// the creative is. Any other renderer isn't one receiver's, so it is handed the
// bid with every labeled element left out.
versionRenderedBidsWith((bid, fromBidder) => fromBidder
  ? tdlControl.versionFor(MODULE_TYPE_BIDDER, bid?.bidderCode ?? bid?.bidder, bid)
  : tdlControl.versionFor(NO_RECEIVER, 'renderer', bid));
// The renderer is handed that version in a write scope, so what it writes to
// the parts it can see is taken back into the bid under the write rule. Once a
// labeled element has been seen on the page, it is the renderer's live view, as
// a renderer, or the player it loads, may keep the bid.
scopeRenderedBidsWith((bid, fromBidder) => fromBidder
  ? tdlControl.keptScopeFor(MODULE_TYPE_BIDDER, bid?.bidderCode ?? bid?.bidder, bid)
  : tdlControl.keptScopeFor(NO_RECEIVER, 'renderer', bid));
