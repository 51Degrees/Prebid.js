/**
 * A cache layer around the fetch the TDL Verify reader uses, so an index or a
 * list read once is not read again while the copy is still good. It follows the
 * reading rules TDL Verify sets for how long a copy may be kept and for when a
 * stale copy may stand in after a failed fetch.
 * https://github.com/jwrosewell/data-labels/blob/main/TDL-Verify.md#reading-lists
 *
 * A copy is kept per address, and each address names one party domain and one
 * terms document, so copies are kept apart by domain and by terms document. A
 * copy is kept for as long as the response's caching headers allow, which can be
 * shorter or longer than the no-headers default. Where a response carries no
 * caching headers, the copy is kept for the no-headers period, which a build
 * option sets.
 *
 * The clock, the store and the fetch are all passed in, so a caller on a build
 * host backs the store with files and a test drives the cache with a fake clock
 * and an in-memory store, touching no real clock, filesystem or network.
 */

const MS_PER_SECOND = 1000;

// How long a copy is kept where the response carries no caching headers. A build
// option overrides this, and it is the only period the option sets, because a
// response that does carry caching headers is kept for as long as they allow.
export const DEFAULT_CACHE_SECONDS = 24 * 60 * 60;

/**
 * An in-memory store, for a caller that keeps no copies between runs and for
 * tests. Keys and values are held as given.
 *
 * @returns {{get:function, set:function, delete:function}}
 */
export function memoryStore() {
  const map = new Map();
  return {
    get: (key) => map.get(key),
    set: (key, value) => { map.set(key, value); },
    delete: (key) => { map.delete(key); },
  };
}

// Reads a header from a response whose headers are either a Headers object with
// a `get`, or a plain object keyed by name without regard to case. A response
// with no headers, such as the reader's own test double, has no caching headers,
// so the no-headers period applies.
function headerValue(response, name) {
  const headers = response && response.headers;
  if (!headers) {
    return null;
  }
  if (typeof headers.get === 'function') {
    return headers.get(name);
  }
  const wanted = name.toLowerCase();
  const key = Object.keys(headers).find((k) => k.toLowerCase() === wanted);
  return key == null ? null : headers[key];
}

/**
 * Reads the Cache-Control directives this cache acts on. A missing directive is
 * left undefined, so a caller can tell a directive that is absent from one set
 * to zero.
 *
 * @param {string|null} value the Cache-Control header value
 * @returns {{noStore:boolean, maxAgeSeconds:(number|undefined),
 *            staleIfErrorSeconds:(number|undefined)}}
 */
export function parseCacheControl(value) {
  const result = { noStore: false, maxAgeSeconds: undefined, staleIfErrorSeconds: undefined };
  if (typeof value !== 'string') {
    return result;
  }
  value.split(',').forEach((token) => {
    const [rawName, rawSeconds] = token.split('=');
    const name = rawName.trim().toLowerCase();
    if (name === 'no-store') {
      result.noStore = true;
      return;
    }
    if (name === 'max-age' || name === 'stale-if-error') {
      const seconds = Number(String(rawSeconds).trim());
      if (Number.isInteger(seconds) && seconds >= 0) {
        if (name === 'max-age') {
          result.maxAgeSeconds = seconds;
        } else {
          result.staleIfErrorSeconds = seconds;
        }
      }
    }
  });
  return result;
}

// Builds the cache entry for a fresh 200 response. `expiresAt` is the time the
// copy stops counting as current, from Cache-Control max-age, else the Expires
// date, else the no-headers period. `staleUntil` is how long after expiry the
// copy may still stand in on a failed fetch, which only a stale-if-error
// directive extends past expiry.
function entryFor(url, body, response, fetchedAt, defaultCacheSeconds) {
  const control = parseCacheControl(headerValue(response, 'cache-control'));
  const expires = headerValue(response, 'expires');
  let expiresAt;
  if (control.noStore) {
    expiresAt = fetchedAt;
  } else if (control.maxAgeSeconds != null) {
    expiresAt = fetchedAt + control.maxAgeSeconds * MS_PER_SECOND;
  } else if (expires != null && expires !== '') {
    // An Expires that cannot be read as a date means the copy is already stale,
    // as a client treats an unreadable Expires as a time in the past.
    const at = Date.parse(expires);
    expiresAt = Number.isNaN(at) ? fetchedAt : at;
  } else {
    expiresAt = fetchedAt + defaultCacheSeconds * MS_PER_SECOND;
  }
  const staleSeconds = control.staleIfErrorSeconds || 0;
  return {
    url,
    status: 200,
    body,
    fetchedAt,
    expiresAt,
    staleUntil: expiresAt + staleSeconds * MS_PER_SECOND,
  };
}

// A response the reader can parse, built from a kept copy. It carries status 200
// and the copy's body, so the reader reads it as it would a live 200.
function responseFromEntry(entry) {
  return { status: 200, text: () => Promise.resolve(entry.body) };
}

/**
 * Wraps a fetch so a kept copy stands in for a repeat read. The wrapper has the
 * same shape as the fetch it wraps, so the reader passes it to `readList` and
 * `readIndex` in place of a bare fetch.
 *
 * While a copy is current the wrapper returns it and does not fetch. Once a copy
 * has expired the wrapper fetches again. A 200 replaces the copy, a 404 or 410
 * discards it, and on a failed fetch the wrapper returns a stale copy only where
 * stale-if-error still allows it, otherwise it passes the failure through for the
 * reader to treat as naming no party.
 *
 * @param {Object} options
 * @param {function(string, Object): Promise} options.doFetch the fetch to wrap
 * @param {{get:function, set:function, delete:function}} [options.store] where
 *        copies are kept, in memory by default
 * @param {function(): number} [options.now] the clock, in milliseconds
 * @param {number} [options.defaultCacheSeconds] the no-headers period
 * @returns {function(string, Object): Promise}
 */
export function createCachedFetch({
  doFetch,
  store = memoryStore(),
  now = () => Date.now(),
  defaultCacheSeconds = DEFAULT_CACHE_SECONDS,
}) {
  return async function cachedFetch(url, options) {
    const held = store.get(url);
    const atStart = now();
    // A current copy stands in with no fetch, so a copy is never kept past what
    // its caching headers allow and a failed fetch cannot touch a current copy.
    if (held && atStart < held.expiresAt) {
      return responseFromEntry(held);
    }
    let response;
    let failure;
    try {
      response = await doFetch(url, options);
    } catch (error) {
      failure = error;
    }
    if (!failure && response && response.status === 200) {
      const body = await response.text();
      store.set(url, entryFor(url, body, response, now(), defaultCacheSeconds));
      return { status: 200, text: () => Promise.resolve(body) };
    }
    if (!failure && response && (response.status === 404 || response.status === 410)) {
      // The party publishes no list for this terms document, so any copy is
      // discarded and the reader is told there is none.
      store.delete(url);
      return response;
    }
    // The fetch failed. A copy whose stale-if-error window has not closed stands
    // in, otherwise the failure reaches the reader.
    if (held && now() < held.staleUntil) {
      return responseFromEntry(held);
    }
    if (failure) {
      throw failure;
    }
    return response;
  };
}
