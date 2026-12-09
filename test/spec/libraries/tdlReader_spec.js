import {
  FETCH_TIMEOUT_SECONDS,
  WELL_KNOWN_PATH,
  buildDictionary,
  indexUrl,
  parseIndex,
  parseParties,
  partiesUrl,
  readIndex,
  readList,
} from 'libraries/tdlParties/tdlReader.js';
import {
  DEFAULT_CACHE_SECONDS,
  createCachedFetch,
  memoryStore,
} from 'libraries/tdlParties/tdlCache.js';

const TERMS = 'https://m4ow.uk/mtm/2.txt';
const OTHER_TERMS = 'https://terms.example/other/1.txt';
const listOf = (domain, terms = TERMS) => `https://${domain}${WELL_KNOWN_PATH}${terms.replace('https://', '')}`;
const indexOf = (domain) => `https://${domain}${WELL_KNOWN_PATH}index.txt`;

// A place to read lists from, where each address has a status and a body, a
// missing address is 404, and an address listed as broken rejects.
const fakeWeb = (bodies, { broken = [], status = {} } = {}) => {
  const seen = [];
  const doFetch = (url, options) => {
    seen.push({ url, options });
    if (broken.includes(url)) {
      return Promise.reject(new Error('network'));
    }
    const code = status[url] || (url in bodies ? 200 : 404);
    return Promise.resolve({ status: code, text: () => Promise.resolve(bodies[url] || '') });
  };
  return { seen, doFetch };
};

describe('tdlReader', function() {
  describe('partiesUrl', function() {
    it('puts the TDL without its scheme after /.well-known/tdl-verify/', function() {
      expect(partiesUrl('publisher.example', TERMS))
        .to.equal('https://publisher.example/.well-known/tdl-verify/m4ow.uk/mtm/2.txt');
    });

    it('lower cases the party domain and the TDL host, and copies the rest exactly', function() {
      expect(partiesUrl(' Publisher.Example ', 'https://EX.io/EU-Ads-v1.txt'))
        .to.equal('https://publisher.example/.well-known/tdl-verify/ex.io/EU-Ads-v1.txt');
    });

    it('answers null unless the TDL is https', function() {
      expect(partiesUrl('a.example', 'http://ex.io/t.txt')).to.equal(null);
      expect(partiesUrl('a.example', 'ftp://ex.io/t.txt')).to.equal(null);
    });

    it('answers null where the TDL has a user name or password', function() {
      expect(partiesUrl('a.example', 'https://user@ex.io/t.txt')).to.equal(null);
      expect(partiesUrl('a.example', 'https://user:pass@ex.io/t.txt')).to.equal(null);
    });

    it('answers null where the TDL has a query or a fragment', function() {
      expect(partiesUrl('a.example', 'https://ex.io/t.txt?x=1')).to.equal(null);
      expect(partiesUrl('a.example', 'https://ex.io/t.txt#top')).to.equal(null);
    });

    it('answers null where the raw path has a dot segment or a percent-encoded one', function() {
      ['https://ex.io/a/../b.txt', 'https://ex.io/./b.txt', 'https://ex.io/%2e%2e/b.txt',
        'https://ex.io/%2E/b.txt', 'https://ex.io/.%2e/b.txt', 'https://ex.io/%2e./b.txt']
        .forEach((tdl) => expect(partiesUrl('a.example', tdl), tdl).to.equal(null));
    });

    it('answers null where the raw TDL holds a backslash, a control character or a space', function() {
      ['https://ex.io\\..\\..\\x.txt', 'https://ex.io/a\\..\\..\\..\\x.txt', 'https://ex.io/.\t./.\t./x.txt',
        'https://ex.io/a b.txt', 'https://ex.io/a\nx.txt', 'https://ex.io/a\rx.txt']
        .forEach((tdl) => expect(partiesUrl('a.example', tdl), JSON.stringify(tdl)).to.equal(null));
    });

    it('answers null where the party domain has a port, a trailing dot or is not ASCII', function() {
      expect(partiesUrl('a.example:8080', TERMS)).to.equal(null);
      expect(partiesUrl('a.example.', TERMS)).to.equal(null);
      expect(partiesUrl('пример.example', TERMS)).to.equal(null);
    });

    it('keeps a written port on the TDL host', function() {
      expect(partiesUrl('a.example', 'https://ex.io:8443/t.txt'))
        .to.equal('https://a.example/.well-known/tdl-verify/ex.io:8443/t.txt');
    });

    it('uses the parser ASCII host where the raw TDL host is not ASCII', function() {
      expect(partiesUrl('a.example', 'https://exämple.io/t.txt'))
        .to.equal('https://a.example/.well-known/tdl-verify/xn--exmple-cua.io/t.txt');
    });

    it('answers null for a TDL whose host is index.txt, the index address', function() {
      expect(partiesUrl('a.example', 'https://index.txt')).to.equal(null);
      expect(partiesUrl('a.example', 'https://index.txt/eu-ads-v1.txt')).to.equal(null);
    });
  });

  describe('parseParties', function() {
    it('reads one domain to a line, without regard to case', function() {
      expect(parseParties('a.example\nB.Example\r\nc.example')).to.deep.equal(['a.example', 'b.example', 'c.example']);
    });

    it('ignores blank lines, comments, white space and repeats', function() {
      expect(parseParties('# parties\n\n a.example # a note\na.example\n')).to.deep.equal(['a.example']);
    });

    it('ignores a line that is not a domain', function() {
      expect(parseParties('a.example\nhttps://b.example/x\nnot a domain\n<html>')).to.deep.equal(['a.example']);
    });

    it('answers an empty list for anything that is not text', function() {
      expect(parseParties(undefined)).to.deep.equal([]);
      expect(parseParties({})).to.deep.equal([]);
    });
  });

  describe('readList', function() {
    it('fetches without credentials, refusing redirects and a cached response', async function() {
      const web = fakeWeb({ [listOf('a.example')]: 'b.example' });
      await readList(listOf('a.example'), web.doFetch);
      const { signal, ...options } = web.seen[0].options;
      expect(options).to.deep.equal({ credentials: 'omit', redirect: 'error', cache: 'no-cache' });
      // The fetch carries an abort signal so the time limit can end it.
      expect(signal).to.be.an.instanceof(AbortSignal);
    });

    it('takes only status 200 as a list', async function() {
      const web = fakeWeb({ [listOf('a.example')]: 'b.example\nc.example' });
      expect(await readList(listOf('a.example'), web.doFetch)).to.deep.equal({ ok: true, domains: ['b.example', 'c.example'] });
    });

    it('treats 404 and 410 as no list', async function() {
      const web = fakeWeb({}, { status: { [listOf('gone.example')]: 410 } });
      expect(await readList(listOf('missing.example'), web.doFetch)).to.deep.equal({ none: true });
      expect(await readList(listOf('gone.example'), web.doFetch)).to.deep.equal({ none: true });
    });

    it('treats any other status as a failed fetch', async function() {
      const web = fakeWeb({}, { status: { [listOf('err.example')]: 500 } });
      expect(await readList(listOf('err.example'), web.doFetch)).to.deep.equal({ fail: true });
    });

    it('treats a request that cannot complete as a failed fetch', async function() {
      const web = fakeWeb({}, { broken: [listOf('down.example')] });
      expect(await readList(listOf('down.example'), web.doFetch)).to.deep.equal({ fail: true });
    });

    it('treats a fetch that runs out of time as a failed fetch', async function() {
      const clock = sinon.useFakeTimers();
      try {
        // A fetch that never settles, so only the time limit ends it.
        const neverSettles = () => new Promise(() => {});
        const result = readList(listOf('slow.example'), neverSettles);
        await clock.tickAsync(FETCH_TIMEOUT_SECONDS * 1000);
        expect(await result).to.deep.equal({ fail: true });
      } finally {
        clock.restore();
      }
    });
  });

  describe('indexUrl', function() {
    it('builds the index address under the well-known path', function() {
      expect(indexUrl('ssp-a.example'))
        .to.equal('https://ssp-a.example/.well-known/tdl-verify/index.txt');
    });

    it('answers null where the party domain is not a domain', function() {
      expect(indexUrl('a.example:8080')).to.equal(null);
      expect(indexUrl('not a domain')).to.equal(null);
    });
  });

  describe('parseIndex', function() {
    it('keeps the terms documents, ignoring blanks, comments and surrounding space', function() {
      const text = `# the terms documents this party supports\n  ${TERMS}  \n\n${OTHER_TERMS} # inline\n`;
      expect(parseIndex(text)).to.deep.equal([TERMS, OTHER_TERMS]);
    });

    it('ignores a line that is not a terms document with a list', function() {
      expect(parseIndex(`${TERMS}\nnot-a-tdl\nhttp://ex.io/t.txt\nhttps://index.txt`))
        .to.deep.equal([TERMS]);
    });

    it('drops repeats', function() {
      expect(parseIndex(`${TERMS}\n${TERMS}`)).to.deep.equal([TERMS]);
    });
  });

  describe('readIndex', function() {
    it('takes status 200 as the terms documents it names', async function() {
      const web = fakeWeb({ [indexOf('ssp-a.example')]: `${TERMS}\n${OTHER_TERMS}` });
      expect(await readIndex(indexOf('ssp-a.example'), web.doFetch))
        .to.deep.equal({ ok: true, tdls: [TERMS, OTHER_TERMS] });
    });

    it('treats 404 and 410 as no index', async function() {
      const web = fakeWeb({}, { status: { [indexOf('gone.example')]: 410 } });
      expect(await readIndex(indexOf('missing.example'), web.doFetch)).to.deep.equal({ none: true });
      expect(await readIndex(indexOf('gone.example'), web.doFetch)).to.deep.equal({ none: true });
    });

    it('treats any other status and a request that cannot complete as a failed fetch', async function() {
      const web = fakeWeb({}, { status: { [indexOf('err.example')]: 500 }, broken: [indexOf('down.example')] });
      expect(await readIndex(indexOf('err.example'), web.doFetch)).to.deep.equal({ fail: true });
      expect(await readIndex(indexOf('down.example'), web.doFetch)).to.deep.equal({ fail: true });
    });

    it('treats an index fetch that runs out of time as a failed fetch', async function() {
      const clock = sinon.useFakeTimers();
      try {
        // The index fetch runs under the same time limit as a list fetch.
        const neverSettles = () => new Promise(() => {});
        const result = readIndex(indexOf('slow.example'), neverSettles);
        await clock.tickAsync(FETCH_TIMEOUT_SECONDS * 1000);
        expect(await result).to.deep.equal({ fail: true });
      } finally {
        clock.restore();
      }
    });
  });

  describe('buildDictionary', function() {
    const readL = (web) => (url) => readList(url, web.doFetch);
    const readI = (web) => (url) => readIndex(url, web.doFetch);

    it('keeps a pair only where each side names the other', async function() {
      const web = fakeWeb({
        [indexOf('ssp-a.example')]: TERMS,
        [indexOf('ssp-b.example')]: TERMS,
        [listOf('ssp-a.example')]: 'publisher.example',
        [listOf('ssp-b.example')]: 'publisher.example',
        [listOf('publisher.example')]: 'ssp-a.example',
      });
      const messages = [];
      const dict = await buildDictionary({
        receivers: { bidderA: 'ssp-a.example', bidderB: 'ssp-b.example' },
        readIndex: readI(web),
        readList: readL(web),
        log: { message: (t) => messages.push(t), warn: () => {} },
      });
      expect(dict).to.deep.equal({ [TERMS]: { 'publisher.example': ['bidderA'] } });
      expect(messages).to.have.lengthOf(1);
      expect(messages[0]).to.contain('bidderB');
    });

    it('pairs a Prebid Server host the same way as a bidder', async function() {
      const web = fakeWeb({
        [indexOf('ssp-a.example')]: TERMS,
        [indexOf('pbs.example')]: TERMS,
        [listOf('ssp-a.example')]: 'publisher.example',
        [listOf('pbs.example')]: 'publisher.example',
        [listOf('publisher.example')]: 'ssp-a.example\npbs.example',
      });
      const dict = await buildDictionary({
        receivers: { bidderA: 'ssp-a.example', 's2s:pbs.example': 'pbs.example' },
        readIndex: readI(web),
        readList: readL(web),
      });
      expect(dict[TERMS]['publisher.example']).to.deep.equal(['bidderA', 's2s:pbs.example']);
    });

    it('drops a party whose list cannot be fetched, and says so', async function() {
      const web = fakeWeb({
        [indexOf('ssp-a.example')]: TERMS,
        [listOf('publisher.example')]: 'ssp-a.example',
      }, { broken: [listOf('ssp-a.example')] });
      const warnings = [];
      const dict = await buildDictionary({
        receivers: { bidderA: 'ssp-a.example' },
        readIndex: readI(web),
        readList: readL(web),
        log: { message: () => {}, warn: (t) => warnings.push(t) },
      });
      expect(dict).to.deep.equal({ [TERMS]: {} });
      expect(warnings.join(' ')).to.contain('bidderA');
    });

    it('names no party from a list that is a missing file', async function() {
      const web = fakeWeb({
        [indexOf('ssp-a.example')]: TERMS,
        [listOf('publisher.example')]: 'ssp-a.example',
      });
      const dict = await buildDictionary({
        receivers: { bidderA: 'ssp-a.example' },
        readIndex: readI(web),
        readList: readL(web),
      });
      // ssp-a.example has no list (404), so it names no publisher and has no pair.
      expect(dict).to.deep.equal({ [TERMS]: {} });
    });

    it('builds only the terms documents the receiver indexes name', async function() {
      const web = fakeWeb({
        [indexOf('ssp-a.example')]: TERMS,
        [indexOf('ssp-b.example')]: OTHER_TERMS,
        [listOf('ssp-a.example')]: 'publisher.example',
        [listOf('ssp-b.example', OTHER_TERMS)]: 'publisher.example',
        [listOf('publisher.example')]: 'ssp-a.example',
        [listOf('publisher.example', OTHER_TERMS)]: 'ssp-b.example',
      });
      const dict = await buildDictionary({
        receivers: { bidderA: 'ssp-a.example', bidderB: 'ssp-b.example' },
        readIndex: readI(web),
        readList: readL(web),
      });
      expect(dict).to.deep.equal({
        [TERMS]: { 'publisher.example': ['bidderA'] },
        [OTHER_TERMS]: { 'publisher.example': ['bidderB'] },
      });
    });

    it('drops a receiver whose index cannot be fetched, and says so', async function() {
      const web = fakeWeb({
        [listOf('publisher.example')]: 'ssp-a.example',
      }, { broken: [indexOf('ssp-a.example')] });
      const warnings = [];
      const dict = await buildDictionary({
        receivers: { bidderA: 'ssp-a.example' },
        readIndex: readI(web),
        readList: readL(web),
        log: { message: () => {}, warn: (t) => warnings.push(t) },
      });
      // The index failed, so no terms document is discovered and nothing builds.
      expect(dict).to.deep.equal({});
      expect(warnings.join(' ')).to.contain('index');
      expect(warnings.join(' ')).to.contain('bidderA');
    });
  });
});

describe('tdlCache', function() {
  const LIST = listOf('a.example');

  // A fetch whose answer and clock a test controls, so the cache can be driven
  // with no real clock, filesystem or network. The store is in memory.
  const makeCache = ({ defaultCacheSeconds } = {}) => {
    const calls = [];
    const clock = { ms: 0 };
    let responder = () => Promise.reject(new Error('no responder set'));
    const doFetch = (url, options) => {
      calls.push({ url, options });
      return responder(url, options);
    };
    const cachedFetch = createCachedFetch({
      doFetch,
      store: memoryStore(),
      now: () => clock.ms,
      ...(defaultCacheSeconds != null ? { defaultCacheSeconds } : {}),
    });
    return { calls, clock, cachedFetch, respond: (fn) => { responder = fn; } };
  };

  const ok = (body, headers) => () => Promise.resolve({ status: 200, headers, text: () => Promise.resolve(body) });
  const withStatus = (code) => () => Promise.resolve({ status: code, text: () => Promise.resolve('') });
  const rejects = () => () => Promise.reject(new Error('network'));

  it('defaults the no-headers period to 24 hours', function() {
    expect(DEFAULT_CACHE_SECONDS).to.equal(24 * 60 * 60);
  });

  it('reuses a fresh copy with no refetch', async function() {
    const c = makeCache();
    c.respond(ok('b.example'));
    expect(await readList(LIST, c.cachedFetch)).to.deep.equal({ ok: true, domains: ['b.example'] });
    c.clock.ms = 60 * 1000;
    expect(await readList(LIST, c.cachedFetch)).to.deep.equal({ ok: true, domains: ['b.example'] });
    expect(c.calls).to.have.lengthOf(1);
  });

  it('reuses a fresh copy of an index with no refetch', async function() {
    const c = makeCache();
    const INDEX = indexOf('ssp-a.example');
    c.respond(ok(TERMS));
    expect(await readIndex(INDEX, c.cachedFetch)).to.deep.equal({ ok: true, tdls: [TERMS] });
    c.clock.ms = 60 * 1000;
    expect(await readIndex(INDEX, c.cachedFetch)).to.deep.equal({ ok: true, tdls: [TERMS] });
    expect(c.calls).to.have.lengthOf(1);
  });

  it('fetches an expired copy again', async function() {
    const c = makeCache();
    c.respond(ok('b.example', { 'cache-control': 'max-age=100' }));
    expect(await readList(LIST, c.cachedFetch)).to.deep.equal({ ok: true, domains: ['b.example'] });
    c.clock.ms = 101 * 1000;
    c.respond(ok('c.example', { 'cache-control': 'max-age=100' }));
    expect(await readList(LIST, c.cachedFetch)).to.deep.equal({ ok: true, domains: ['c.example'] });
    expect(c.calls).to.have.lengthOf(2);
  });

  it('keeps copies apart by terms document and by domain', async function() {
    const c = makeCache();
    const aTerms = listOf('a.example', TERMS);
    const aOther = listOf('a.example', OTHER_TERMS);
    const bTerms = listOf('b.example', TERMS);
    const bodies = { [aTerms]: 'pa.example', [aOther]: 'pb.example', [bTerms]: 'pc.example' };
    c.respond((url) => Promise.resolve({ status: 200, text: () => Promise.resolve(bodies[url]) }));
    expect(await readList(aTerms, c.cachedFetch)).to.deep.equal({ ok: true, domains: ['pa.example'] });
    expect(await readList(aOther, c.cachedFetch)).to.deep.equal({ ok: true, domains: ['pb.example'] });
    expect(await readList(bTerms, c.cachedFetch)).to.deep.equal({ ok: true, domains: ['pc.example'] });
    expect(c.calls).to.have.lengthOf(3);
    // Each address keeps its own copy, so a repeat read of any one answers from
    // that copy alone with no further fetch.
    c.respond(rejects());
    expect(await readList(aTerms, c.cachedFetch)).to.deep.equal({ ok: true, domains: ['pa.example'] });
    expect(await readList(aOther, c.cachedFetch)).to.deep.equal({ ok: true, domains: ['pb.example'] });
    expect(await readList(bTerms, c.cachedFetch)).to.deep.equal({ ok: true, domains: ['pc.example'] });
    expect(c.calls).to.have.lengthOf(3);
  });

  it('shortens the period where a caching header gives less than 24 hours', async function() {
    const c = makeCache();
    c.respond(ok('b.example', { 'cache-control': 'max-age=100' }));
    await readList(LIST, c.cachedFetch);
    // Well under the 24 hour default, but past the 100 second header, so the copy
    // has expired and a refetch is made.
    c.clock.ms = 150 * 1000;
    c.respond(rejects());
    expect(await readList(LIST, c.cachedFetch)).to.deep.equal({ fail: true });
    expect(c.calls).to.have.lengthOf(2);
  });

  it('lengthens the period where a caching header gives more than 24 hours', async function() {
    const c = makeCache();
    c.respond(ok('b.example', { 'cache-control': `max-age=${48 * 60 * 60}` }));
    await readList(LIST, c.cachedFetch);
    // Past the 24 hour default, but still within the 48 hour header, so the copy
    // is still current and stands in with no refetch.
    c.clock.ms = 25 * 60 * 60 * 1000;
    c.respond(rejects());
    expect(await readList(LIST, c.cachedFetch)).to.deep.equal({ ok: true, domains: ['b.example'] });
    expect(c.calls).to.have.lengthOf(1);
  });

  it('applies the build option only where there are no caching headers', async function() {
    // With no caching headers, the option sets how long the copy is kept.
    const noHeaders = makeCache({ defaultCacheSeconds: 100 });
    noHeaders.respond(ok('b.example'));
    await readList(LIST, noHeaders.cachedFetch);
    noHeaders.clock.ms = 150 * 1000;
    noHeaders.respond(rejects());
    expect(await readList(LIST, noHeaders.cachedFetch)).to.deep.equal({ fail: true });
    expect(noHeaders.calls).to.have.lengthOf(2);

    // A caching header sets the period instead, so the same option does not apply.
    const withHeaders = makeCache({ defaultCacheSeconds: 100 });
    withHeaders.respond(ok('b.example', { 'cache-control': 'max-age=10000' }));
    await readList(LIST, withHeaders.cachedFetch);
    withHeaders.clock.ms = 150 * 1000;
    withHeaders.respond(rejects());
    expect(await readList(LIST, withHeaders.cachedFetch)).to.deep.equal({ ok: true, domains: ['b.example'] });
    expect(withHeaders.calls).to.have.lengthOf(1);
  });

  it('honors stale-if-error, reusing a stale copy when a refetch fails', async function() {
    const c = makeCache();
    c.respond(ok('b.example', { 'cache-control': 'max-age=100, stale-if-error=200' }));
    await readList(LIST, c.cachedFetch);
    // Past expiry but within the stale-if-error window, so a failed refetch falls
    // back to the stale copy.
    c.clock.ms = 150 * 1000;
    c.respond(rejects());
    expect(await readList(LIST, c.cachedFetch)).to.deep.equal({ ok: true, domains: ['b.example'] });
    expect(c.calls).to.have.lengthOf(2);
    // Past the stale-if-error window, so a failed refetch no longer stands in.
    c.clock.ms = 350 * 1000;
    expect(await readList(LIST, c.cachedFetch)).to.deep.equal({ fail: true });
    expect(c.calls).to.have.lengthOf(3);
  });

  it('keeps an unexpired copy in use when a refetch would fail', async function() {
    const c = makeCache();
    c.respond(ok('b.example', { 'cache-control': 'max-age=100' }));
    await readList(LIST, c.cachedFetch);
    // The copy is still current, so a read answers from it and no fetch is made,
    // whatever the next fetch would do.
    c.clock.ms = 50 * 1000;
    c.respond(rejects());
    expect(await readList(LIST, c.cachedFetch)).to.deep.equal({ ok: true, domains: ['b.example'] });
    expect(c.calls).to.have.lengthOf(1);
  });

  it('discards a copy on a 404, so a later failed fetch does not reuse it', async function() {
    const c = makeCache();
    c.respond(ok('b.example', { 'cache-control': 'max-age=100, stale-if-error=1000' }));
    await readList(LIST, c.cachedFetch);
    c.clock.ms = 150 * 1000;
    c.respond(withStatus(404));
    expect(await readList(LIST, c.cachedFetch)).to.deep.equal({ none: true });
    // The copy was discarded, so a failed fetch now names no party rather than
    // standing in with the discarded copy.
    c.respond(rejects());
    expect(await readList(LIST, c.cachedFetch)).to.deep.equal({ fail: true });
  });

  it('reads the Expires header where there is no max-age', async function() {
    const c = makeCache();
    const expires = new Date(200 * 1000).toUTCString();
    c.respond(ok('b.example', { expires }));
    await readList(LIST, c.cachedFetch);
    // Before the Expires time, so the copy stands in with no refetch.
    c.clock.ms = 150 * 1000;
    c.respond(rejects());
    expect(await readList(LIST, c.cachedFetch)).to.deep.equal({ ok: true, domains: ['b.example'] });
    expect(c.calls).to.have.lengthOf(1);
    // After the Expires time, so the copy has expired and a refetch is made.
    c.clock.ms = 250 * 1000;
    expect(await readList(LIST, c.cachedFetch)).to.deep.equal({ fail: true });
    expect(c.calls).to.have.lengthOf(2);
  });
});
