import { childAt, ownedByEachReceiver, ownNeededBy, termsOf } from './tdlDerived.js';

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
// Core's object behind each copy a receiver was handed, where the copy is
// registered.
const realOfCopy = new WeakMap();

/**
 * Core's own object behind a view or a registered copy, and the value itself
 * otherwise, so a core function a module hands an object back to acts on
 * core's object, as it does without the rule.
 *
 * @param {*} value what the module handed back
 * @returns {*} core's object, or the value
 */
export function coreObjectOf(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  return viewed(value) ?? realOfCopy.get(value) ?? value;
}

/**
 * Records that `copy` is a receiver's copy of core's `real`, so
 * `coreObjectOf` gives `real` for it.
 *
 * @param {Object} copy the copy
 * @param {Object} real core's object
 */
export function registerCopy(copy, real) {
  if (copy !== null && typeof copy === 'object' && copy !== real) {
    realOfCopy.set(copy, real);
  }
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
 * @returns {{viewOf: function(*): *, resolve: function(*, *): *}}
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

  // What the receiver reads at `key` of core's object: nothing where it is a
  // value derived from terms the receiver may not have or an element it may
  // not have, its own value where it gets one, and otherwise the value, as a
  // view where it is a list or object.
  const hidden = {};
  // The receiver's view of a value read from core's data, made where it is a
  // list or object, or `hidden` where it is an element the receiver may not
  // have. A view made before is found first.
  const viewedHere = (value) => {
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
    return isContainer(value) ? viewOf(value) : value;
  };
  // Whether the value at `key` of core's object was derived from terms the
  // receiver may not have.
  const derivedHidden = (source, key) => {
    const standIn = childAt(source, key, notDerived);
    return standIn !== NOT_DERIVED && withheld(standIn);
  };
  const childOf = (real, source, key, own) => {
    if (typeof key === 'symbol') {
      return Reflect.get(real, key);
    }
    if (own != null && own.has(key)) {
      return own.get(key);
    }
    if (derivedHidden(source, key)) {
      return hidden;
    }
    return viewedHere(read(real, key));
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
      const places = visible(old);
      if (places !== null) {
        old.forEach((item, i) => {
          if (!places.includes(i) && into.indexOf(item) === -1) {
            into.push(item);
          }
        });
      }
      const shown = places === null ? old : places.map((i) => old[i]);
      if (into.length === shown.length) {
        shown.forEach((item, i) => {
          if (isContainer(item) && into[i] !== item) {
            salvage(item, into[i], seen);
          }
        });
      }
      return;
    }
    Object.keys(old).forEach((key) => {
      const standIn = childAt(labelsOfProxy.get(old) ?? old, key, notDerived);
      const was = read(old, key);
      if ((standIn !== NOT_DERIVED && withheld(standIn)) || withheld(was)) {
        if (!Object.prototype.hasOwnProperty.call(into, key)) {
          into[key] = old[key];
        }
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
      const { real, source, own } = target.s;
      if (key === REAL) {
        return real;
      }
      const value = childOf(real, source, key, own);
      return value === hidden ? undefined : value;
    },
    set(target, key, value) {
      const { real, own } = target.s;
      if (own != null && own.has(key)) {
        own.delete(key);
      }
      return writeKey(real, key, value);
    },
    has(target, key) {
      const { real, source, own } = target.s;
      if (!Reflect.has(real, key)) {
        return false;
      }
      return typeof key === 'symbol' || !Object.prototype.hasOwnProperty.call(real, key) || !hiddenAt(real, source, key, own);
    },
    deleteProperty(target, key) {
      const { real, source, own } = target.s;
      if (typeof key !== 'symbol' && hiddenAt(real, source, key, own)) {
        return true;
      }
      if (own != null) {
        own.delete(key);
      }
      return Reflect.deleteProperty(real, key);
    },
    ownKeys(target) {
      const { real, source, own } = target.s;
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
      const { real, source, own } = target.s;
      const descriptor = Reflect.getOwnPropertyDescriptor(real, key);
      if (descriptor === undefined) {
        return undefined;
      }
      descriptor.configurable = true;
      if (typeof key === 'symbol') {
        return descriptor;
      }
      const value = childOf(real, source, key, own);
      if (value === hidden) {
        return undefined;
      }
      return { value, writable: descriptor.writable !== false || descriptor.set !== undefined, enumerable: descriptor.enumerable, configurable: true };
    },
    defineProperty(target, key, descriptor) {
      const { real, source, own } = target.s;
      if (typeof key !== 'symbol' && hiddenAt(real, source, key, own)) {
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
  const listHandler = {
    get(target, key) {
      const real = target.s.real;
      if (key === REAL) {
        return real;
      }
      if (key === 'length') {
        return lengthOf(real, visible(real));
      }
      const index = asIndex(key);
      if (index === -1) {
        return Reflect.get(real, key);
      }
      const places = visible(real);
      if (index >= lengthOf(real, places)) {
        return undefined;
      }
      const value = viewedHere(real[placeOf(real, places, index)]);
      return value === hidden ? undefined : value;
    },
    set(target, key, value) {
      const real = target.s.real;
      if (key === 'length') {
        return setLength(real, value);
      }
      const index = asIndex(key);
      if (index === -1) {
        return Reflect.set(real, key, resolve(value, read(real, key)));
      }
      const at = placeOf(real, visible(real), index);
      real[at] = resolve(value, real[at]);
      return true;
    },
    has(target, key) {
      const real = target.s.real;
      const index = asIndex(key);
      if (index === -1) {
        return Reflect.has(real, key);
      }
      const places = visible(real);
      return index < lengthOf(real, places) && placeOf(real, places, index) in real;
    },
    deleteProperty(target, key) {
      const real = target.s.real;
      const index = asIndex(key);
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
      const real = target.s.real;
      if (key === 'length') {
        return { value: lengthOf(real, visible(real)), writable: true, enumerable: false, configurable: false };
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
      const value = viewedHere(real[at]);
      return { value: value === hidden ? undefined : value, writable: true, enumerable: true, configurable: true };
    },
    defineProperty(target, key, descriptor) {
      const real = target.s.real;
      if (key === 'length') {
        return 'value' in descriptor ? setLength(real, descriptor.value) : true;
      }
      const index = asIndex(key);
      if (index === -1) {
        return Reflect.defineProperty(real, key, Object.assign({}, descriptor, { configurable: true }));
      }
      if ('value' in descriptor) {
        const at = placeOf(real, visible(real), index);
        real[at] = resolve(descriptor.value, real[at]);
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
   * @returns {*}
   */
  function viewOf(data) {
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
      const state = { real, source: labelsOfProxy.get(real) ?? real, own: list ? null : ownValues(real) };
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

  return { viewOf, resolve };
}
