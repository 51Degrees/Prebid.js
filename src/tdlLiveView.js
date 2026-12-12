import { carryLabel, childAt, ownedByEachReceiver, ownNeededBy, termsOf } from './tdlDerived.js';

/**
 * A receiver's live view of core's data: a Proxy over core's own object that
 * applies the receiver's version at each read, in place of a copy taken at
 * the hand-off. An element that names terms the receiver may not have, or a
 * value derived from one, is left out whenever it is read, so one core or
 * another module writes there after the hand-off is left out too. A write the
 * receiver may make goes straight to core's object under the write rule, at
 * once and whenever it is made, after the call returns too.
 *
 * Every list and object the view reaches is a view of its own, one for each
 * receiver and object, so a module that keys on what it was handed finds it
 * again. A value that is no list or plain object, such as an instance of a
 * class or a function, is handed as it is, as a copy hands it.
 *
 * Each view's target is an empty list or object of its own, so nothing the
 * view answers is bound by the invariants of core's object.
 */

const isPlainObject = (value) => Object.prototype.toString.call(value) === '[object Object]';
const isContainer = (value) => value !== null && typeof value === 'object' && (Array.isArray(value) || isPlainObject(value));

// The key a view answers core's object at, which no other object holds.
const REAL = Symbol('tdlLiveViewReal');

// Core's object that each copy core took for a module stands for, and what
// the copy held when it was taken, so a module's changes to it are known.
const copiedFrom = new WeakMap();
const copiedAs = new WeakMap();

// What a list or object holds now, by index or by key.
const contentsOf = (node) => Array.isArray(node) ? node.slice() : new Map(Object.keys(node).map((key) => [key, read(node, key)]));

/**
 * Core's own object behind a view, or behind a copy recorded with
 * `recordCopy`, and the value itself otherwise, so a core function a module
 * hands an object back to acts on core's object, as it does without the rule.
 *
 * @param {*} value what the module handed back
 * @returns {*} core's object, or the value
 */
export function coreObjectOf(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  return viewed(value) ?? copiedFrom.get(value) ?? value;
}

/**
 * Records that `copy`, a copy core took of its own `real` to hand a module,
 * stands for `real`, so `coreObjectOf` maps it back, and what it holds now, so
 * a module that writes it into its live view writes its changes to it.
 *
 * @param {Object} copy the copy
 * @param {Object} real core's object
 */
export function recordCopy(copy, real) {
  if (copy !== null && typeof copy === 'object' && real !== null && typeof real === 'object' && copy !== real) {
    copiedFrom.set(copy, coreObjectOf(real));
    copiedAs.set(copy, contentsOf(copy));
  }
}

// How many levels below an emitted argument views are turned into core's
// objects: the argument's own properties or items, and theirs.
const EMIT_MAP_LEVELS = 2;

/**
 * An emitted argument with every view in it, and every copy recorded with
 * `recordCopy`, down to `EMIT_MAP_LEVELS` levels of plain objects and lists,
 * turned into core's object. Where it holds one, each list or object on the
 * way to it is copied, so the module's own object is left as it is. Where it
 * holds none, it is the argument itself.
 *
 * @param {*} value an emitted argument
 * @param {number} [levels] how many levels below `value` to look
 * @returns {*} the argument, core's object, or a copy holding core's objects
 */
export function coreObjectsIn(value, levels = EMIT_MAP_LEVELS) {
  const real = coreObjectOf(value);
  if (real !== value || levels === 0 || !isContainer(value)) {
    return real;
  }
  let copy = null;
  const keys = Array.isArray(value) ? null : Object.keys(value);
  const length = keys === null ? value.length : keys.length;
  for (let i = 0; i < length; i++) {
    const key = keys === null ? i : keys[i];
    const item = read(value, key);
    const mapped = coreObjectsIn(item, levels - 1);
    if (mapped !== item) {
      if (copy === null) {
        copy = keys === null ? value.slice() : Object.defineProperties(Object.create(Object.getPrototypeOf(value)), Object.getOwnPropertyDescriptors(value));
        // A value derived from a labeled element keeps its terms in the copy.
        Object.keys(value).forEach((at) => carryLabel(value, at, copy));
      }
      Object.defineProperty(copy, key, { value: mapped, writable: true, enumerable: true, configurable: true });
    }
  }
  return copy ?? value;
}

// Core's object whose recorded labels a proxy of core's own reads with, such as
// the proxy that hides a bid request's transaction ids from a bidder.
const labelsOfProxy = new WeakMap();

/**
 * Records that `proxy`, a proxy core makes over its own `target`, carries the
 * labels recorded on `target`, so a view of the proxy leaves out a value
 * derived from a labeled element as a view of `target` would.
 *
 * @param {Object} proxy the proxy
 * @param {Object} target core's object
 */
export function labelsReadFrom(proxy, target) {
  if (proxy !== null && typeof proxy === 'object' && proxy !== target) {
    labelsOfProxy.set(proxy, target);
  }
}

/**
 * Whether a value is a live view.
 *
 * @param {*} value
 * @returns {boolean}
 */
export const isLiveView = (value) => value !== null && typeof value === 'object' && viewed(value) !== undefined;

// Core's object behind a view, read from the view itself.
function viewed(value) {
  try {
    return value[REAL];
  } catch (e) {
    return undefined;
  }
}

// The index a key names, or -1 where it names none.
const asIndex = (key) => {
  if (typeof key !== 'string' || key.length === 0) {
    return -1;
  }
  const first = key.charCodeAt(0);
  if (first < 48 || first > 57) {
    return -1;
  }
  const index = Number(key);
  return Number.isInteger(index) && String(index) === key ? index : -1;
};

// What `childAt` gives where a value isn't derived.
const NOT_DERIVED = {};
const notDerived = () => NOT_DERIVED;

const read = (node, key) => {
  try {
    return node[key];
  } catch (e) {
    return undefined;
  }
};

/**
 * The live views of one receiver.
 *
 * @param {function(string[]): boolean} allowed whether the receiver may have
 *        what was created under some terms
 * @returns {{viewOf: function(*): *, heldViewOf: function(*): *, resolve: function(*, *): *}}
 */
export function liveViews(allowed) {
  const views = new WeakMap();

  // Whether an object is an element the receiver may not have. One whose
  // terms can't be read is, as in the hand-off pass.
  const withheld = (node) => {
    if (node === null || typeof node !== 'object' || Array.isArray(node)) {
      return false;
    }
    try {
      // Most objects name no terms, which two reads tell, before anything else.
      if (node.tdl === undefined) {
        const ext = node.ext;
        if (ext == null || ext.tdl === undefined) {
          return false;
        }
      }
      if (!isPlainObject(node)) {
        return false;
      }
      const terms = termsOf(node);
      return terms.length > 0 && !allowed(terms);
    } catch (e) {
      return true;
    }
  };

  // Whether a view's object, or an element on its path from the object the
  // receiver was handed, is now an element the receiver may not have, as where
  // core labels it in place after the view was made. Such a view reads as
  // empty and takes no write.
  const cut = (state) => {
    for (let at = state; at !== null; at = at.up) {
      if (withheld(at.real)) {
        return true;
      }
    }
    return false;
  };

  // What the receiver reads at `key` of core's object: nothing where it is a
  // value derived from terms the receiver may not have or an element it may
  // not have, its own value where it gets one, and otherwise the value, as a
  // view where it is a list or object.
  const hidden = {};
  // The receiver's view of a value read from core's data through the view
  // whose state is `up`, made where it is a list or object, or `hidden` where
  // it is an element the receiver may not have. A view made before is found
  // first.
  const viewedHere = (value, up) => {
    if (value === null || typeof value !== 'object') {
      return value;
    }
    if (withheld(value)) {
      return hidden;
    }
    const made = views.get(value);
    if (made !== undefined) {
      return made;
    }
    return isContainer(value) ? viewOf(value, up) : value;
  };
  // Whether the value at `key` of core's object was derived from terms the
  // receiver may not have.
  const derivedHidden = (source, key) => {
    const standIn = childAt(source, key, notDerived);
    return standIn !== NOT_DERIVED && withheld(standIn);
  };
  const childOf = (state, key) => {
    const { real, source, own } = state;
    if (typeof key === 'symbol') {
      return Reflect.get(real, key);
    }
    if (own != null && own.has(key)) {
      return own.get(key);
    }
    if (derivedHidden(source, key)) {
      return hidden;
    }
    return viewedHere(read(real, key), state);
  };
  // Whether the receiver may not read `key` of core's object, with no view made.
  const hiddenAt = (real, source, key, own) => {
    if (own != null && own.has(key)) {
      return false;
    }
    return derivedHidden(source, key) || withheld(read(real, key));
  };

  // The places in a list of core's whose items the receiver may read, or
  // null where it may read every item.
  const visible = (list) => {
    let places = null;
    for (let i = 0; i < list.length; i++) {
      if (withheld(list[i])) {
        if (places === null) {
          places = [];
          for (let j = 0; j < i; j++) {
            places.push(j);
          }
        }
      } else if (places !== null) {
        places.push(i);
      }
    }
    return places;
  };

  // The values a receiver gets its own of in one of core's objects, by key,
  // made for the receiver when its view is made.
  const ownValues = (real) => {
    const source = labelsOfProxy.get(real) ?? real;
    const owned = ownedByEachReceiver(source);
    if (owned == null || !ownNeededBy(source, allowed)) {
      return null;
    }
    const own = new Map();
    owned.forEach((make, key) => {
      if (Object.prototype.hasOwnProperty.call(real, key)) {
        own.set(key, make(allowed));
      }
    });
    return own;
  };

  // The left out elements inside a container of core's that the receiver put a
  // new value in place of, kept in the new value where it has a container of
  // the same kind at the same place, as the merge of a copy keeps them. A
  // removal moves data to no one, so a value taken out without a replacement
  // goes with all it holds.
  const sameKind = (a, b) => (Array.isArray(a) && Array.isArray(b)) || (isPlainObject(a) && isPlainObject(b));
  function salvage(old, into, seen) {
    if (!sameKind(old, into) || isLiveView(into) || seen.has(old)) {
      return;
    }
    seen.add(old);
    if (Array.isArray(old)) {
      // The new list is matched item by item with what the receiver saw of
      // the old one before the left out items are added back to it.
      const places = visible(old);
      const shown = places === null ? old : places.map((i) => old[i]);
      if (into.length === shown.length) {
        shown.forEach((item, i) => {
          if (isContainer(item) && into[i] !== item) {
            salvage(item, into[i], seen);
          }
        });
      }
      if (places !== null) {
        old.forEach((item, i) => {
          if (!places.includes(i) && into.indexOf(item) === -1) {
            into.push(item);
          }
        });
      }
      return;
    }
    Object.keys(old).forEach((key) => {
      const standIn = childAt(labelsOfProxy.get(old) ?? old, key, notDerived);
      const was = read(old, key);
      if ((standIn !== NOT_DERIVED && withheld(standIn)) || withheld(was)) {
        // A left out element stays at its key, over what the receiver put
        // there, as a write at that key is dropped.
        into[key] = old[key];
        return;
      }
      if (isContainer(was) && Object.prototype.hasOwnProperty.call(into, key) && into[key] !== was) {
        salvage(was, into[key], seen);
      }
    });
  }

  // What a write puts in core's object: core's object for a view, and a new
  // list or object the receiver made with every view inside it turned into
  // core's object, in place, so core's data never holds a view. The left out
  // elements of the value it replaces are kept in it.
  function resolve(value, old, seen = new Set()) {
    if (value === null || typeof value !== 'object') {
      return value;
    }
    const real = coreObjectOf(value);
    if (real !== value) {
      if (viewed(value) === undefined) {
        mergeCopy(value, real, seen);
      }
      return real;
    }
    if (isContainer(value) && !seen.has(value)) {
      seen.add(value);
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          const item = value[i];
          const resolved = resolve(item, undefined, seen);
          if (resolved !== item) {
            value[i] = resolved;
          }
        }
      } else {
        Object.keys(value).forEach((key) => {
          const item = read(value, key);
          const resolved = resolve(item, undefined, seen);
          if (resolved !== item) {
            value[key] = resolved;
          }
        });
      }
      if (isContainer(old)) {
        salvage(old, value, new Set());
      }
    }
    return value;
  }

  // A copy core took for the receiver, which it writes back, is core's
  // object with the receiver's changes to the copy since it was taken written
  // through the receiver's view, so they reach core's object under the write
  // rule and the elements left out of the copy stay. A list it changed is put
  // in place of what the receiver sees of core's list.
  function mergeCopy(copy, real, seen) {
    const was = copiedAs.get(copy);
    if (was === undefined || seen.has(copy)) {
      return;
    }
    seen.add(copy);
    const view = viewOf(real);
    if (view === undefined || view === real) {
      return;
    }
    copiedAs.set(copy, contentsOf(copy));
    const inner = (item) => {
      if (item !== null && typeof item === 'object' && copiedAs.has(item)) {
        mergeCopy(item, copiedFrom.get(item), seen);
      }
    };
    if (Array.isArray(copy)) {
      if (copy.length !== was.length || copy.some((item, i) => item !== was[i])) {
        view.splice(0, view.length, ...copy);
      } else {
        copy.forEach(inner);
      }
      return;
    }
    Object.keys(copy).forEach((key) => {
      const item = read(copy, key);
      if (!was.has(key) || was.get(key) !== item) {
        view[key] = item;
      } else {
        inner(item);
      }
    });
    was.forEach((item, key) => {
      if (!Object.prototype.hasOwnProperty.call(copy, key)) {
        delete view[key];
      }
    });
  }

  // Writes `value` at `key` of core's object, unless what is there is a left out
  // element, which wins over a key the receiver writes with its name.
  const writeKey = (real, key, value) => {
    if (typeof key !== 'symbol') {
      const standIn = childAt(labelsOfProxy.get(real) ?? real, key, notDerived);
      const was = read(real, key);
      if ((standIn !== NOT_DERIVED && withheld(standIn)) || withheld(was)) {
        return true;
      }
      return Reflect.set(real, key, resolve(value, was));
    }
    return Reflect.set(real, key, value);
  };

  // One handler for every view of an object and one for every view of a list,
  // each reading the view's own state from its target, so a view costs one
  // Proxy and one target.
  const objectHandler = {
    get(target, key) {
      const state = target.s;
      if (key === REAL) {
        return state.real;
      }
      if (cut(state)) {
        return undefined;
      }
      const value = childOf(state, key);
      return value === hidden ? undefined : value;
    },
    set(target, key, value) {
      const { real, own } = target.s;
      if (cut(target.s)) {
        return true;
      }
      if (own != null && own.has(key)) {
        own.delete(key);
      }
      return writeKey(real, key, value);
    },
    has(target, key) {
      const { real, source, own } = target.s;
      if (cut(target.s) || !Reflect.has(real, key)) {
        return false;
      }
      return typeof key === 'symbol' || !Object.prototype.hasOwnProperty.call(real, key) || !hiddenAt(real, source, key, own);
    },
    deleteProperty(target, key) {
      const { real, source, own } = target.s;
      if (cut(target.s) || (typeof key !== 'symbol' && hiddenAt(real, source, key, own))) {
        return true;
      }
      if (own != null) {
        own.delete(key);
      }
      return Reflect.deleteProperty(real, key);
    },
    ownKeys(target) {
      const { real, source, own } = target.s;
      if (cut(target.s)) {
        return [];
      }
      const keys = Reflect.ownKeys(real);
      const shown = [];
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (typeof key === 'symbol' || !hiddenAt(real, source, key, own)) {
          shown.push(key);
        }
      }
      return shown;
    },
    getOwnPropertyDescriptor(target, key) {
      const state = target.s;
      if (cut(state)) {
        return undefined;
      }
      const descriptor = Reflect.getOwnPropertyDescriptor(state.real, key);
      if (descriptor === undefined) {
        return undefined;
      }
      descriptor.configurable = true;
      if (typeof key === 'symbol') {
        return descriptor;
      }
      const value = childOf(state, key);
      if (value === hidden) {
        return undefined;
      }
      return { value, writable: descriptor.writable !== false || descriptor.set !== undefined, enumerable: descriptor.enumerable, configurable: true };
    },
    defineProperty(target, key, descriptor) {
      const { real, source, own } = target.s;
      if (cut(target.s) || (typeof key !== 'symbol' && hiddenAt(real, source, key, own))) {
        return true;
      }
      const given = Object.assign({}, descriptor);
      if ('value' in given) {
        given.value = resolve(given.value, read(real, key));
      }
      // A view's target never holds a property, so it reports none it can't.
      given.configurable = true;
      return Reflect.defineProperty(real, key, given);
    },
    getPrototypeOf(target) {
      return Reflect.getPrototypeOf(target.s.real);
    },
    setPrototypeOf(target, prototype) {
      return Reflect.setPrototypeOf(target.s.real, prototype);
    },
  };

  // The place in core's list of the receiver's item at `index`.
  const placeOf = (real, places, index) => places === null ? index : (index < places.length ? places[index] : real.length + index - places.length);
  const lengthOf = (real, places) => places === null ? real.length : places.length;
  const setLength = (real, length) => {
    const places = visible(real);
    if (places === null) {
      real.length = length;
      return true;
    }
    if (length >= places.length) {
      real.length = real.length + length - places.length;
      return true;
    }
    for (let i = places.length - 1; i >= length; i--) {
      real.splice(places[i], 1);
    }
    return true;
  };
  // What a write at place `at` of core's list replaces, for its left out
  // elements to be kept: the item there, unless the list still holds it at
  // another place, as where a new item is put in front and the others move
  // up, so a left out element is never copied into a new item.
  const replaced = (real, at) => {
    const item = real[at];
    for (let i = 0; i < real.length; i++) {
      if (i !== at && real[i] === item) {
        return undefined;
      }
    }
    return item;
  };
  const listHandler = {
    get(target, key) {
      const state = target.s;
      const real = state.real;
      if (key === REAL) {
        return real;
      }
      const index = asIndex(key);
      if (index === -1 && key !== 'length') {
        return Reflect.get(real, key);
      }
      if (cut(state)) {
        return index === -1 ? 0 : undefined;
      }
      if (index === -1) {
        return lengthOf(real, visible(real));
      }
      const places = visible(real);
      if (index >= lengthOf(real, places)) {
        return undefined;
      }
      const value = viewedHere(real[placeOf(real, places, index)], state);
      return value === hidden ? undefined : value;
    },
    set(target, key, value) {
      const real = target.s.real;
      if (cut(target.s)) {
        return true;
      }
      if (key === 'length') {
        return setLength(real, value);
      }
      const index = asIndex(key);
      if (index === -1) {
        return Reflect.set(real, key, resolve(value, read(real, key)));
      }
      const at = placeOf(real, visible(real), index);
      real[at] = resolve(value, replaced(real, at));
      return true;
    },
    has(target, key) {
      const real = target.s.real;
      const index = asIndex(key);
      if (index === -1) {
        return Reflect.has(real, key);
      }
      if (cut(target.s)) {
        return false;
      }
      const places = visible(real);
      return index < lengthOf(real, places) && placeOf(real, places, index) in real;
    },
    deleteProperty(target, key) {
      const real = target.s.real;
      const index = asIndex(key);
      if (cut(target.s)) {
        return true;
      }
      if (index === -1) {
        return Reflect.deleteProperty(real, key);
      }
      const places = visible(real);
      if (index < lengthOf(real, places)) {
        delete real[placeOf(real, places, index)];
      }
      return true;
    },
    ownKeys(target) {
      const real = target.s.real;
      if (cut(target.s)) {
        return ['length'];
      }
      const places = visible(real);
      const keys = [];
      const length = lengthOf(real, places);
      for (let i = 0; i < length; i++) {
        if (placeOf(real, places, i) in real) {
          keys.push(String(i));
        }
      }
      keys.push('length');
      Reflect.ownKeys(real).forEach((key) => {
        if (key !== 'length' && asIndex(key) === -1) {
          keys.push(key);
        }
      });
      return keys;
    },
    getOwnPropertyDescriptor(target, key) {
      const state = target.s;
      const real = state.real;
      const gone = cut(state);
      if (key === 'length') {
        return { value: gone ? 0 : lengthOf(real, visible(real)), writable: true, enumerable: false, configurable: false };
      }
      if (gone) {
        return undefined;
      }
      const index = asIndex(key);
      if (index === -1) {
        const descriptor = Reflect.getOwnPropertyDescriptor(real, key);
        if (descriptor !== undefined) {
          descriptor.configurable = true;
        }
        return descriptor;
      }
      const places = visible(real);
      const at = placeOf(real, places, index);
      if (index >= lengthOf(real, places) || !(at in real)) {
        return undefined;
      }
      const value = viewedHere(real[at], state);
      return { value: value === hidden ? undefined : value, writable: true, enumerable: true, configurable: true };
    },
    defineProperty(target, key, descriptor) {
      const real = target.s.real;
      if (cut(target.s)) {
        return true;
      }
      if (key === 'length') {
        return 'value' in descriptor ? setLength(real, descriptor.value) : true;
      }
      const index = asIndex(key);
      if (index === -1) {
        return Reflect.defineProperty(real, key, Object.assign({}, descriptor, { configurable: true }));
      }
      if ('value' in descriptor) {
        const at = placeOf(real, visible(real), index);
        real[at] = resolve(descriptor.value, replaced(real, at));
      }
      return true;
    },
    getPrototypeOf(target) {
      return Reflect.getPrototypeOf(target.s.real);
    },
    setPrototypeOf(target, prototype) {
      return Reflect.setPrototypeOf(target.s.real, prototype);
    },
  };

  /**
   * The receiver's view of core's `data`: the data itself where it is no list
   * or plain object, undefined where it is an element the receiver may not
   * have, and otherwise the receiver's one view of it.
   *
   * @param {*} data core's data, or a view of it
   * @param {Object} [up] the state of the view `data` was read through, for a
   *        view made below the one the receiver was handed
   * @returns {*}
   */
  function viewOf(data, up = null) {
    const real = coreObjectOf(data);
    if (!isContainer(real)) {
      return real;
    }
    if (withheld(real)) {
      return undefined;
    }
    let view = views.get(real);
    if (view === undefined) {
      const list = Array.isArray(real);
      const state = { real, source: labelsOfProxy.get(real) ?? real, own: list ? null : ownValues(real), up };
      // The target holds the view's state, which the view never reports, and
      // is a list for a list, so the view is one.
      let target;
      if (list) {
        target = [];
        target.s = state;
      } else {
        target = { s: state };
      }
      view = new Proxy(target, list ? listHandler : objectHandler);
      views.set(real, view);
    }
    return view;
  }

  // The view this receiver already holds of core's object behind `data`, or
  // undefined where it holds none. No view is made.
  function heldViewOf(data) {
    const real = coreObjectOf(data);
    return isContainer(real) && !withheld(real) ? views.get(real) : undefined;
  }

  return { viewOf: (data) => viewOf(data), heldViewOf, resolve };
}
