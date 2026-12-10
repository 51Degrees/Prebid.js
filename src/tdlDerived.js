import { isPlainObject } from './utils.js';

/**
 * The record of values core or one of Prebid.js's own modules copied or
 * computed from a labeled element, and the reading of an element's terms. It
 * imports nothing of core's but utilities, so any core file can use it without
 * a cycle through the ones the rule hooks into.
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
