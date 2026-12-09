import {
  FETCH_TIMEOUT_SECONDS,
  WELL_KNOWN_PATH,
  buildDictionary,
  parseParties,
  partiesUrl,
  readList,
} from 'libraries/tdlParties/tdlReader.js';

const TERMS = 'https://m4ow.uk/mtm/2.txt';
const listOf = (domain, terms = TERMS) => `https://${domain}${WELL_KNOWN_PATH}${terms.replace('https://', '')}`;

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

  describe('buildDictionary', function() {
    const read = (web) => (url) => readList(url, web.doFetch);

    it('keeps a pair only where each side names the other', async function() {
      const web = fakeWeb({
        [listOf('ssp-a.example')]: 'publisher.example',
        [listOf('ssp-b.example')]: 'publisher.example',
        [listOf('publisher.example')]: 'ssp-a.example',
      });
      const messages = [];
      const dict = await buildDictionary({
        tdls: [TERMS],
        receivers: { bidderA: 'ssp-a.example', bidderB: 'ssp-b.example' },
        read: read(web),
        log: { message: (t) => messages.push(t), warn: () => {} },
      });
      expect(dict).to.deep.equal({ [TERMS]: { 'publisher.example': ['bidderA'] } });
      expect(messages).to.have.lengthOf(1);
      expect(messages[0]).to.contain('bidderB');
    });

    it('pairs a Prebid Server host the same way as a bidder', async function() {
      const web = fakeWeb({
        [listOf('ssp-a.example')]: 'publisher.example',
        [listOf('pbs.example')]: 'publisher.example',
        [listOf('publisher.example')]: 'ssp-a.example\npbs.example',
      });
      const dict = await buildDictionary({
        tdls: [TERMS],
        receivers: { bidderA: 'ssp-a.example', 's2s:pbs.example': 'pbs.example' },
        read: read(web),
      });
      expect(dict[TERMS]['publisher.example']).to.deep.equal(['bidderA', 's2s:pbs.example']);
    });

    it('drops a party whose list cannot be fetched, and says so', async function() {
      const web = fakeWeb({
        [listOf('publisher.example')]: 'ssp-a.example',
      }, { broken: [listOf('ssp-a.example')] });
      const warnings = [];
      const dict = await buildDictionary({
        tdls: [TERMS],
        receivers: { bidderA: 'ssp-a.example' },
        read: read(web),
        log: { message: () => {}, warn: (t) => warnings.push(t) },
      });
      expect(dict).to.deep.equal({ [TERMS]: {} });
      expect(warnings.join(' ')).to.contain('bidderA');
    });

    it('names no party from a list that is a missing file', async function() {
      const web = fakeWeb({ [listOf('publisher.example')]: 'ssp-a.example' });
      const dict = await buildDictionary({
        tdls: [TERMS],
        receivers: { bidderA: 'ssp-a.example' },
        read: read(web),
      });
      // ssp-a.example has no list (404), so it names no publisher and has no pair.
      expect(dict).to.deep.equal({ [TERMS]: {} });
    });
  });
});
