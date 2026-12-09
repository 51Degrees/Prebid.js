/**
 * Reads the party lists that TDL Verify defines, and builds from them the
 * dictionary of agreed pairs.
 * https://github.com/jwrosewell/data-labels/blob/main/TDL-Verify.md
 *
 * A party that has an agreement with another under a terms document publishes,
 * on its own domain, a text file naming the other party's domain, one domain
 * to a line. The file is found from the Terms Document Locator (TDL) by putting
 * the TDL with its leading `https://` removed after `/.well-known/tdl-verify/`,
 * so the terms at `https://ex.io/eu-ads-v1.txt` have `publisher.example`'s list
 * at `https://publisher.example/.well-known/tdl-verify/ex.io/eu-ads-v1.txt`.
 *
 * Two parties are an agreed pair for a TDL only where each one's list for the
 * TDL names the other. Reading, address building and parsing live here so the
 * release step and any later page-side reader share one copy of the rules.
 * The release step reads every list afresh, so nothing here caches a list.
 */

export const WELL_KNOWN_PATH = '/.well-known/tdl-verify/';

// A host name of two or more ASCII labels, in lower case, with no port and no
// trailing dot. A party domain that is not one has no list, and a line in a
// list that is not one is ignored.
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

// A path segment that a client would remove before taking the address, in the
// raw form a reader must reject before `new URL()` hides it. Case is ignored.
const DOT_SEGMENTS = new Set(['.', '..', '%2e', '%2e%2e', '.%2e', '%2e.']);

/**
 * The address of a party's list for a terms document, or null where the party
 * domain or the TDL is one that has no list.
 *
 * The TDL is checked in its raw form, because `new URL()` removes `.` and `..`
 * segments and re-encodes the path before they can be seen, either of which
 * could move the address out of `/.well-known/tdl-verify/`.
 *
 * @param {string} domain the party that publishes the list
 * @param {string} termsUrl the terms document address (the TDL)
 * @returns {string|null} the address of the list, or null
 */
export function partiesUrl(domain, termsUrl) {
  const party = normalizeDomain(domain);
  if (!DOMAIN.test(party) || typeof termsUrl !== 'string') {
    return null;
  }
  // A WHATWG URL parser reads a backslash as a slash in an https URL, and
  // strips tabs, newlines, other control characters and surrounding spaces, any
  // of which could move the address out of /.well-known/tdl-verify/ after the
  // raw checks below. A raw TDL holding any of them has no list.
  if ([...termsUrl].some((ch) => {
    const code = ch.charCodeAt(0);
    return ch === '\\' || code === 0x20 || code <= 0x1f || code === 0x7f;
  })) {
    return null;
  }
  let terms;
  try {
    terms = new URL(termsUrl);
  } catch (e) {
    return null;
  }
  // An https URL with no user name, password, query or fragment.
  if (terms.protocol !== 'https:' || terms.username !== '' || terms.password !== '' ||
      termsUrl.includes('?') || termsUrl.includes('#')) {
    return null;
  }
  // The TDL without its scheme: the host, then everything after it, copied from
  // the raw string so a written port and the exact path are kept.
  const rest = termsUrl.replace(/^https:\/\//i, '');
  const slash = rest.indexOf('/');
  const rawHost = slash === -1 ? rest : rest.slice(0, slash);
  const path = slash === -1 ? '' : rest.slice(slash);
  if (path.split('/').some((segment) => DOT_SEGMENTS.has(segment.toLowerCase()))) {
    return null;
  }
  // The host is written in lower case. Where the raw host holds characters
  // outside ASCII, the parser's ASCII (`xn--`) host is used in its place.
  const ascii = [...rawHost].every((ch) => ch.charCodeAt(0) < 128);
  const host = ascii ? rawHost.toLowerCase() : terms.host;
  // The index of a party's supported terms documents lives at index.txt under
  // the well-known path, so a TDL whose host is index.txt would take the place
  // of that index and has no list.
  if (host === 'index.txt') {
    return null;
  }
  return `https://${party}${WELL_KNOWN_PATH}${host}${path}`;
}

/**
 * The domains in a party list. A list is plain text with one domain to a line.
 * Blank lines are ignored, and so is anything from a `#` to the end of its
 * line, white space around a line, and any line that is not a domain name.
 * Domains are compared without regard to case.
 * https://github.com/jwrosewell/data-labels/blob/main/TDL-Verify.md
 *
 * @param {string} text the body of the list
 * @returns {string[]} the domains, in lower case, without repeats
 */
export function parseParties(text) {
  if (typeof text !== 'string') {
    return [];
  }
  const domains = text.split(/\r?\n/)
    .map((line) => normalizeDomain(line.replace(/#.*$/, '')))
    .filter((line) => DOMAIN.test(line));
  return Array.from(new Set(domains));
}

function normalizeDomain(domain) {
  return String(domain).trim().toLowerCase();
}

/**
 * Reads a party's list from its address. A reader fetches without credentials
 * and refuses redirects, takes only status 200 as a list, treats 404 and 410
 * as no list, and treats any other status, a redirect, a request that cannot
 * complete, or one that runs out of time, as a failed fetch.
 *
 * @param {string} url the address of the list
 * @param {function(string, Object): Promise<{status:number, text:function}>} doFetch
 *        a fetch, given the address and request options
 * @returns {Promise<{ok:true, domains:string[]} | {none:true} | {fail:true}>}
 */
// Every fetch the step makes, a list now and an index once index reading is
// added, gets this fixed time limit. A fetch that runs out of time is aborted
// and counts as a failed fetch, so the step cannot wait on one party forever.
export const FETCH_TIMEOUT_SECONDS = 10;

// Runs a fetch under the time limit. Where it has not settled within
// FETCH_TIMEOUT_SECONDS the fetch is aborted and the result is a rejection, so
// readList treats it as a failed fetch. The timer is cleared once the fetch
// settles, so a completed fetch holds nothing open.
function fetchWithinLimit(url, doFetch) {
  const controller = new AbortController();
  let timer;
  const limit = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('the fetch ran out of time'));
    }, FETCH_TIMEOUT_SECONDS * 1000);
  });
  const run = Promise.resolve()
    .then(() => doFetch(url, { credentials: 'omit', redirect: 'error', cache: 'no-cache', signal: controller.signal }));
  return Promise.race([run, limit]).finally(() => clearTimeout(timer));
}

export function readList(url, doFetch) {
  return fetchWithinLimit(url, doFetch)
    .then((response) => {
      if (response && response.status === 200) {
        return Promise.resolve(response.text()).then((text) => ({ ok: true, domains: parseParties(text) }));
      }
      if (response && (response.status === 404 || response.status === 410)) {
        return { none: true };
      }
      return { fail: true };
    }, () => ({ fail: true }));
}

/**
 * Builds the dictionary of agreed pairs for each terms document, by reading the
 * list of each receiver and of each publisher a receiver names, and keeping a
 * pair only where each side's list names the other. A receiver whose list could
 * not be read, and a publisher whose list could not be read, are dropped with a
 * logged reason, and a pair only one side lists is logged. The result is keyed
 * by TDL, then by publisher domain, to the receiver codes that publisher is an
 * agreed pair with.
 *
 * @param {Object} options
 * @param {string[]} options.tdls the terms documents to build pairs for
 * @param {Object<string,string>} options.receivers receiver code to its domain
 *        (bidders and Prebid Server hosts)
 * @param {function(string): Promise<Object>} options.read reads a list address,
 *        as `readList` resolves
 * @param {{message:function, warn:function}} [options.log] where reasons are
 *        written
 * @returns {Promise<Object<string, Object<string, string[]>>>}
 */
export async function buildDictionary({ tdls, receivers, read, log = silentLog }) {
  const dictionary = {};
  for (const tdl of tdls) {
    const perTdl = {};
    // Each receiver's list, as the publisher domains it names, or null where
    // its list could not be read so its pairs are dropped.
    const receiverNames = {};
    for (const [code, rawDomain] of Object.entries(receivers)) {
      const domain = normalizeDomain(rawDomain);
      const url = partiesUrl(domain, tdl);
      if (!url) {
        log.warn(`${code} (${rawDomain}) has no list address for ${tdl}, so its pairs are dropped`);
        receiverNames[code] = null;
        continue;
      }
      const outcome = await read(url);
      if (outcome.fail) {
        log.warn(`the list of ${code} at ${url} could not be fetched, so its pairs are dropped`);
        receiverNames[code] = null;
      } else {
        receiverNames[code] = new Set(outcome.none ? [] : outcome.domains);
      }
    }
    // Every publisher domain some receiver names, read once.
    const publishers = new Set();
    Object.values(receiverNames).forEach((named) => {
      if (named) {
        named.forEach((domain) => publishers.add(domain));
      }
    });
    const publisherNames = {};
    for (const publisher of publishers) {
      const url = partiesUrl(publisher, tdl);
      if (!url) {
        log.warn(`${publisher} is not a domain a list can be read from for ${tdl}, so its pairs are dropped`);
        publisherNames[publisher] = null;
        continue;
      }
      const outcome = await read(url);
      if (outcome.fail) {
        log.warn(`the list of ${publisher} at ${url} could not be fetched, so its pairs are dropped`);
        publisherNames[publisher] = null;
      } else {
        publisherNames[publisher] = new Set(outcome.none ? [] : outcome.domains);
      }
    }
    // A pair is kept only where the publisher's list names the receiver back.
    Object.entries(receivers).forEach(([code, rawDomain]) => {
      const named = receiverNames[code];
      if (!named) {
        return;
      }
      const domain = normalizeDomain(rawDomain);
      named.forEach((publisher) => {
        const back = publisherNames[publisher];
        if (back == null) {
          return;
        }
        if (back.has(domain)) {
          (perTdl[publisher] = perTdl[publisher] || []).push(code);
        } else {
          log.message(`${code} (${domain}) names ${publisher} for ${tdl}, but ${publisher} does not name ${domain} back`);
        }
      });
    });
    // A stable order, so the committed dictionary does not churn between runs.
    Object.keys(perTdl).sort().forEach((publisher) => {
      dictionary[tdl] = dictionary[tdl] || {};
      dictionary[tdl][publisher] = Array.from(new Set(perTdl[publisher])).sort();
    });
    if (!dictionary[tdl]) {
      dictionary[tdl] = {};
    }
  }
  return dictionary;
}

const silentLog = { message: () => {}, warn: () => {} };
