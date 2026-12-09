import adapterManager from './adapterManager.js';
import { config } from './config.js';
import { getRefererInfo } from './refererDetection.js';
import { deepClone, isPlainObject, mergeDeep } from './utils.js';
import { TDL_DICTIONARY } from './tdlDictionary.js';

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

/**
 * The terms documents an element names.
 *
 * @param {*} node a part of a bid request
 * @returns {string[]} the addresses in `tdl` and in `ext.tdl`
 */
export function termsOf(node) {
  if (!isPlainObject(node)) {
    return [];
  }
  return [].concat(node.tdl, isPlainObject(node.ext) ? node.ext.tdl : [])
    .filter((terms) => typeof terms === 'string' && terms !== '');
}

// Every terms document named anywhere in a part of a bid request.
function termsIn(node, found = new Set()) {
  if (Array.isArray(node)) {
    node.forEach((item) => termsIn(item, found));
  } else if (isPlainObject(node)) {
    termsOf(node).forEach((terms) => found.add(terms));
    Object.keys(node).forEach((key) => termsIn(node[key], found));
  }
  return found;
}

/**
 * Removes from a part of a bid request every element that names terms the
 * receiver may not have, with everything the element holds.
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
      if (!prune(node[key], allowed)) {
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
  if (node.tdl !== undefined || (node.ext != null && node.ext.tdl !== undefined)) {
    const terms = termsOf(node);
    if (terms.length > 0 && !allowed(terms)) {
      return true;
    }
  }
  return Object.getOwnPropertyNames(node).some((key) => holdsWithheld(node[key], allowed, seen));
}

// A copy of an object in which each property named in `kept` has the value
// given there, or is absent where that value is `withheld`. Every other
// property the object has of its own is carried over as it is defined, so one
// that is not enumerable, or is read through a getter, stays that way.
function copyWith(node, kept, withheld) {
  const copy = {};
  Object.getOwnPropertyNames(node).forEach((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(node, key);
    if (!kept.has(key)) {
      Object.defineProperty(copy, key, descriptor);
    } else if (kept.get(key) !== withheld) {
      Object.defineProperty(copy, key, { value: kept.get(key), enumerable: descriptor.enumerable, writable: true, configurable: true });
    }
  });
  return copy;
}

/**
 * A receiver's own view of data that other receivers also hold, with every
 * element that names terms the receiver may not have left out, and everything
 * such an element holds. The data itself is not changed.
 *
 * Data in which the receiver may have everything is answered as it is, with
 * nothing copied. Otherwise each list and object on the way to a left out
 * element is copied, and the parts that hold none are the same objects the
 * data holds. A property read through a getter has the value it gave when the
 * copy was made. A reference from inside the data back to an object that
 * holds it is left out of the copy, because the copy of that object is not
 * complete when the reference is reached.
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
  const WITHHELD = {};
  const open = new Set();
  const copies = new Map();
  const walk = (node) => {
    const isList = Array.isArray(node);
    if (!isList && !isPlainObject(node)) {
      return node;
    }
    if (open.has(node)) {
      return WITHHELD;
    }
    if (copies.has(node)) {
      return copies.get(node);
    }
    if (!isList) {
      const terms = termsOf(node);
      if (terms.length > 0 && !allowed(terms)) {
        return WITHHELD;
      }
    }
    open.add(node);
    let copy = null;
    if (isList) {
      node.forEach((item, i) => {
        const kept = walk(item);
        if (kept !== item && copy == null) {
          copy = node.slice(0, i);
        }
        if (copy != null && kept !== WITHHELD) {
          copy.push(kept);
        }
      });
    } else {
      const changed = new Map();
      Object.getOwnPropertyNames(node).forEach((key) => {
        const value = node[key];
        const kept = walk(value);
        if (kept !== value) {
          changed.set(key, kept);
        }
      });
      if (changed.size > 0) {
        copy = copyWith(node, changed, WITHHELD);
      }
    }
    open.delete(node);
    copies.set(node, copy || node);
    return copy || node;
  };
  const result = walk(data);
  return result === WITHHELD ? undefined : result;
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
  // wins over what all receivers shared.
  const give = (path, part) => receivers.forEach((receiver) => {
    const copy = deepClone(part);
    if (prune(copy, receiver.allowed) && (!Array.isArray(copy) || copy.length > 0)) {
      receiver.tree = mergeDeep({}, path.reduceRight((inner, key) => ({ [key]: inner }), copy), receiver.tree);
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
    if (Array.isArray(value)) {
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

/**
 * @param {Object} [options]
 * @param {Object} [options.dictionary] the agreed pairs, keyed by terms document
 *        then publisher domain to receiver codes
 * @param {function(): string} [options.pageDomain] the publisher's domain
 * @param {function(): Object} [options.deny] the `tdl.deny` map in force
 * @param {function(string): string[]} [options.hostsForBidder] the Prebid
 *        Server host receiver codes that can carry a given bidder's data
 * @returns {{applyToRequest: function, applyToImps: function, viewFor: function}}
 *          the two hooks core attaches to `adapterManager.makeBidRequests` at
 *          load, and the view of request data for a receiver that is not a
 *          bidder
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
  function applyToRequest(next, adUnits, auctionStart, auctionId, cbTimeout, labels, ortb2Fragments, ...rest) {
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

  /**
   * Applies the rule to the data of each impression. A bidder reached from the
   * page has its own copy by now. The ad units copied for Prebid Server still
   * share theirs between the bidders on each ad unit, and a labeled element
   * reaches a server bidder only where its host is a listed receiver too.
   */
  function applyToImps(next, bidderRequests) {
    (bidderRequests || []).forEach((bidderRequest) => {
      (bidderRequest.bids || []).forEach((bid) => {
        if (bid.ortb2Imp) {
          bid.ortb2Imp = pruned(bid.ortb2Imp, allowedForBidder(bid.bidder));
        }
      });
      (bidderRequest.adUnitsS2SCopy || []).forEach((adUnit) => {
        const receivers = (adUnit.bids || []).filter((bid) => bid.bidder)
          .map((bid) => ({ bid, allowed: allowedForBidder(bid.bidder), tree: bid.ortb2Imp }));
        apply(adUnit.ortb2Imp, receivers);
        receivers.filter((receiver) => receiver.tree).forEach((receiver) => {
          receiver.bid.ortb2Imp = receiver.tree;
        });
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
    const code = `${moduleType}:${moduleName}`;
    return view(data, (terms) => permits(code, terms));
  }

  return { applyToRequest, applyToImps, viewFor };
}

// Core puts the rule in force for every auction at load, so it covers every
// build with no module to add and no call to make. The hooks go in after every
// hook that adds to a request, which all have a higher priority, so the terms
// they name are seen.
const installed = tdlControlFactory();
adapterManager.makeBidRequests.before(installed.applyToRequest, 1);
adapterManager.makeBidRequests.after(installed.applyToImps);

/**
 * The rule core has in force, for the places where core hands request data to
 * a module that is not a bidder. They call `tdlControl.viewFor`, which is
 * `viewFor` of `tdlControlFactory`, through this object, so a test can put a
 * rule with its own dictionary in its place.
 */
export const tdlControl = { viewFor: installed.viewFor };
