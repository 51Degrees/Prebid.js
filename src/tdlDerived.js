// As utils' isPlainObject, kept here so this file imports nothing of core's
// and core's own utilities can import it.
const isPlainObject = (value) => Object.prototype.toString.call(value) === '[object Object]';

/**
 * The record of values core or one of Prebid.js's own modules copied or
 * computed from a labeled element, and the reading of an element's terms. It
 * imports nothing of core's, so any core file, utilities included, can use it
 * without a cycle.
 */

// Whether the rule has read an element that names terms, or recorded a value
// derived from one, anywhere on the page. It never goes back to false.
let labelSeen = false;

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
  const terms = [].concat(node.tdl, isPlainObject(node.ext) ? node.ext.tdl : [])
    .filter((value) => typeof value === 'string' && value !== '');
  if (terms.length > 0) {
    labelSeen = true;
  }
  return terms;
}

/**
 * Whether a labeled element has been seen on the page, by any read of an
 * element's terms or any value recorded as derived from one.
 *
 * @returns {boolean}
 */
export const labeledSeen = () => labelSeen;

// Values core or one of Prebid.js's own modules copied or computed from a
// labeled element, such as a targeting value made from a bid's meta, which
// carry that element's terms. Each is kept by the object that holds it and its
// key, with the terms it carries.
const derived = new WeakMap();
// How many objects hold a derived value, so a deep copy skips looking where
// the page has none.
let holding = 0;

// What every pass reads in place of a derived value: an element that names its
// terms, one for each value, so the rule leaves it out as it leaves out any
// element the receiver may not have. A version built where it is allowed takes
// the real value from the object, never the stand-in.
const standIns = new WeakMap();
const standInsByContainer = new WeakMap();
export const isStandIn = (value) => value != null && typeof value === 'object' && standIns.has(value);

/**
 * Records that the value at `key` of `container` was copied or computed from an
 * element that names `terms`, so it reaches a receiver only where the receiver
 * may have what was created under all of them.
 *
 * @param {Object} container the object that holds the value
 * @param {string} key the value's key
 * @param {Iterable<string>} terms the terms documents the value carries
 */
export function labelDerived(container, key, terms) {
  const named = Array.from(terms || []).filter((value) => typeof value === 'string' && value !== '');
  if (container == null || typeof container !== 'object' || named.length === 0) {
    return;
  }
  labelSeen = true;
  if (!derived.has(container)) {
    derived.set(container, new Map());
    holding += 1;
  }
  const byKey = derived.get(container);
  const carried = new Set(byKey.get(key) || []);
  named.forEach((value) => carried.add(value));
  byKey.set(key, carried);
  const standIn = { ext: { tdl: Array.from(carried).sort() } };
  standIns.set(standIn, { container, key });
  if (!standInsByContainer.has(container)) {
    standInsByContainer.set(container, new Map());
  }
  standInsByContainer.get(container).set(key, standIn);
}

/**
 * Records that the value at `key` of `container` is no longer derived, as where
 * a module puts back a value of the receiver's own in place of one it computed.
 *
 * @param {Object} container the object that holds the value
 * @param {string} key the value's key
 */
export function clearDerived(container, key) {
  const byKey = container == null ? null : derived.get(container);
  if (byKey == null || !byKey.has(key)) {
    return;
  }
  byKey.delete(key);
  standInsByContainer.get(container)?.delete(key);
  if (byKey.size === 0) {
    derived.delete(container);
    holding -= 1;
  }
}

// The child a pass reads at `key` of `node`: the stand-in where the value was
// derived from a labeled element, and the value itself otherwise.
export function childAt(node, key, reader) {
  const byKey = derived.get(node);
  if (byKey != null && byKey.has(key)) {
    return standInsByContainer.get(node).get(key);
  }
  return reader(node, key);
}

// The real value a stand-in stands for.
export const realOf = (value) => {
  const found = isStandIn(value) ? standIns.get(value) : null;
  return found == null ? value : found.container[found.key];
};

// The terms every value `node` holds was derived under.
export function derivedTermsIn(node) {
  const found = new Set();
  (derived.get(node) || new Map()).forEach((carried) => carried.forEach((terms) => found.add(terms)));
  return found;
}

// Values each receiver is handed its own of, such as a function that decides
// at each call whether its receiver may have what it computes then. Each is
// kept by the object that holds it and its key, with what makes a receiver's
// own from whether the receiver may have what was created under some terms.
const perReceiver = new WeakMap();
// Whether a receiver needs its own value, by object and then key.
const ownNeeds = new WeakMap();
// Whether any object holds one, so a pass skips looking where the page has none.
let binding = false;

/**
 * Records that a receiver handed `container` gets its own value at `key`,
 * made by `make`, in place of the value there, where `needs` says the value
 * there would give it what it may not have, or hold back what it may. A
 * receiver's version of data that holds `container` copies it then, to hold
 * that value, and only then. Any other receiver gets `container` itself, as it
 * would without the rule.
 *
 * @param {Object} container the object that holds the value
 * @param {string} key the value's key
 * @param {function(function(string[]): boolean): *} make makes a receiver's own
 *        value from whether the receiver may have what was created under some
 *        terms
 * @param {function(function(string[]): boolean): boolean} [needs] whether a
 *        receiver needs its own value, from the same, read at each hand-off.
 *        Where it isn't given, every receiver does.
 */
export function ownForEachReceiver(container, key, make, needs = () => true) {
  if (container == null || typeof container !== 'object' || typeof make !== 'function') {
    return;
  }
  if (!perReceiver.has(container)) {
    perReceiver.set(container, new Map());
  }
  perReceiver.get(container).set(key, make);
  if (!ownNeeds.has(container)) {
    ownNeeds.set(container, new Map());
  }
  ownNeeds.get(container).set(key, needs);
  binding = true;
}

/**
 * Whether a receiver needs its own value of any key of `container` that each
 * receiver can get its own of.
 *
 * @param {*} container the object
 * @param {function(string[]): boolean} allowed whether the receiver may have
 *        what was created under some terms
 * @returns {boolean}
 */
export function ownNeededBy(container, allowed) {
  const owned = ownedByEachReceiver(container);
  if (owned == null) {
    return false;
  }
  const needs = ownNeeds.get(container);
  return Array.from(owned.keys()).some((key) => {
    const check = needs?.get(key);
    return typeof check !== 'function' || check(allowed) !== false;
  });
}

/**
 * The values of `container` each receiver gets its own of, by key, with what
 * makes each, or null where it holds none.
 *
 * @param {*} container the object
 * @returns {Map<string, function>|null}
 */
export function ownedByEachReceiver(container) {
  return binding && container != null && typeof container === 'object' ? (perReceiver.get(container) ?? null) : null;
}

// The terms the value at `key` of `container` carries, if it was derived.
export function derivedTermsOf(container, key) {
  return Array.from(derived.get(container)?.get(key) || []);
}

// The keys of `container` that hold a derived value.
export function derivedKeysOf(container) {
  return Array.from(derived.get(container)?.keys() || []);
}

/**
 * Gives the value copied from `fromKey` of `from` to `toKey` of `to` the terms
 * it carried there, as a copy of one value by assignment or by a merge.
 *
 * @param {Object} from the object the value was read from
 * @param {string} fromKey its key there
 * @param {Object} to the object it was copied to
 * @param {string} [toKey] its key there, `fromKey` where left out
 */
export function carryLabel(from, fromKey, to, toKey = fromKey) {
  if (holding === 0 || from == null || typeof from !== 'object') {
    return;
  }
  const terms = derived.get(from)?.get(fromKey);
  if (terms != null) {
    labelDerived(to, toKey, terms);
  }
}

/**
 * The terms a value read at `key` of `container` carries: those it was derived
 * under, those `container` names itself, and those named anywhere inside the
 * value. A module that copies the value somewhere else labels the copy with
 * them.
 *
 * @param {Object} container the object the value is read from
 * @param {string} key the value's key
 * @param {boolean} [inside] false where the value is copied whole, so the
 *        elements inside it keep their own terms and aren't counted
 * @returns {string[]} the terms
 */
export function termsAt(container, key, inside = true) {
  if (container == null || typeof container !== 'object') {
    return [];
  }
  const found = new Set(derived.get(container)?.get(key) || []);
  termsOf(container).forEach((terms) => found.add(terms));
  if (inside) {
    termsWithin(container[key], found);
  }
  return Array.from(found);
}

/**
 * Carries the terms of the derived values `Object.assign(target, ...sources)`
 * copied: each value in `target` that one of the sources holds at the same key
 * keeps the terms it carried there.
 *
 * @param {Object} target the object assigned to
 * @param {...Object} sources the objects assigned from
 * @returns {Object} the target
 */
export function assignLabels(target, ...sources) {
  if (holding === 0 || target == null || typeof target !== 'object') {
    return target;
  }
  sources.forEach((source) => {
    (derived.get(source) || new Map()).forEach((terms, key) => {
      if (Object.prototype.hasOwnProperty.call(target, key) && target[key] === source[key]) {
        labelDerived(target, key, terms);
      }
    });
  });
  return target;
}

// The terms of the currency rates in use, which the currency module sets, so a
// module that converts a price with them can label what it converts.
let ratesInUse = () => [];

/**
 * Sets where the terms of the currency rates in use are read from.
 *
 * @param {function(): Iterable<string>} read gives the terms
 */
export function setConversionTerms(read) {
  ratesInUse = read;
}

/**
 * The terms of the currency rates in use, which a price converted with them
 * carries.
 *
 * @returns {string[]} the terms
 */
export const conversionTerms = () => Array.from(ratesInUse() || []);

/**
 * Gives a deep copy the record of its source: a derived value in `from` is
 * derived in `to`, at the same place, so a copy carries the terms as a copy of
 * a labeled element carries its `ext.tdl`.
 *
 * @param {*} from the source
 * @param {*} to its deep copy
 */
export function carryLabels(from, to, seen = new Set()) {
  if (holding === 0 || from == null || typeof from !== 'object' || to == null || typeof to !== 'object' || seen.has(from)) {
    return;
  }
  seen.add(from);
  (derived.get(from) || new Map()).forEach((terms, key) => {
    if (Object.prototype.hasOwnProperty.call(to, key)) {
      labelDerived(to, key, terms);
    }
  });
  Object.keys(from).forEach((key) => carryLabels(from[key], to[key], seen));
}

/**
 * Every terms document named anywhere in `node`, by an element's `ext.tdl` or
 * by a value derived from one.
 *
 * @param {*} node what to look through
 * @param {Set<string>} [found] where to add them
 * @returns {Set<string>} the terms found
 */
export function termsWithin(node, found = new Set()) {
  if (Array.isArray(node)) {
    node.forEach((item) => termsWithin(item, found));
  } else if (isPlainObject(node)) {
    termsOf(node).forEach((terms) => found.add(terms));
    derivedTermsIn(node).forEach((terms) => found.add(terms));
    Object.keys(node).forEach((key) => termsWithin(node[key], found));
  }
  return found;
}
