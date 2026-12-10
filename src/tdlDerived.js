// As utils' isPlainObject, kept here so this file imports nothing of core's
// and core's own utilities can import it.
const isPlainObject = (value) => Object.prototype.toString.call(value) === '[object Object]';

/**
 * The record of values core or one of Prebid.js's own modules copied or
 * computed from a labeled element, and the reading of an element's terms. It
 * imports nothing of core's, so any core file, utilities included, can use it
 * without a cycle.
 */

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

// The terms the value at `key` of `container` carries, if it was derived.
export function derivedTermsOf(container, key) {
  return Array.from(derived.get(container)?.get(key) || []);
}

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
