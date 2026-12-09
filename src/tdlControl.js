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
  if (isWithheld(node, allowed)) {
    return true;
  }
  return Object.getOwnPropertyNames(node).some((key) => holdsWithheld(read(node, key), allowed, seen));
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
      Object.getOwnPropertyNames(node).forEach((key) => found.push([key, read(node, key)]));
    }
    children.set(node, found);
    found.forEach(([, value]) => visit(value, node));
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
  const copies = new Map();
  copied.forEach((node) => {
    copies.set(node, Array.isArray(node) ? [] : Object.create(Object.getPrototypeOf(node)));
  });
  copied.forEach((node) => {
    const copy = copies.get(node);
    if (Array.isArray(node)) {
      children.get(node).forEach(([, item]) => {
        if (!withheld.has(item)) {
          copy.push(copies.has(item) ? copies.get(item) : item);
        }
      });
      return;
    }
    children.get(node).forEach(([key, value]) => {
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (copies.has(value)) {
        Object.defineProperty(copy, key, { value: copies.get(value), enumerable: descriptor.enumerable, writable: true, configurable: true });
      } else if (!withheld.has(value)) {
        Object.defineProperty(copy, key, descriptor);
      }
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
