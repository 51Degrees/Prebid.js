import { expect } from 'chai';
import { describe, it } from 'mocha';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as tdlVerify from '../../metadata/tdlVerify.mjs';
import { metadataFor } from '../../metadata/compileMetadata.mjs';

const {
  SERVER_HOSTS,
  buildTdlDictionary,
  readModuleComponents,
  receiverDomains,
  receiverKey,
} = tdlVerify;

// Collects reasons the way the step's log would write them.
function recordingLog() {
  const warnings = [];
  const messages = [];
  return {
    warnings,
    messages,
    log: {
      warn: (text) => warnings.push(text),
      message: (text) => messages.push(text),
    },
  };
}

// Components shaped as in metadata/modules/*.json.
const COMPONENTS = [
  { componentType: 'bidder', componentName: 'exBidder', aliasOf: null, gvlid: 1, domain: 'bidder.example', disclosureURL: null },
  { componentType: 'analytics', componentName: 'exAnalytics', gvlid: 2, domain: 'analytics.example', disclosureURL: null },
  { componentType: 'rtd', componentName: 'exRtd', gvlid: 3, domain: 'rtd.example', disclosureURL: null },
  { componentType: 'userId', componentName: 'exId', aliasOf: null, gvlid: 4, domain: 'id.example', disclosureURL: null },
  { componentType: 'bidder', componentName: 'noDomainBidder', aliasOf: null, gvlid: 5, domain: null, disclosureURL: null },
  { componentType: 'rtd', componentName: 'olderRtd', gvlid: null, disclosureURL: null },
];

describe('tdlVerify receivers from module metadata', () => {
  describe('receiverKey', () => {
    it('keys each component type by the receiver keys', () => {
      expect(receiverKey('bidder', 'exBidder')).to.equal('exBidder');
      expect(receiverKey('analytics', 'exAnalytics')).to.equal('analytics:exAnalytics');
      expect(receiverKey('rtd', 'exRtd')).to.equal('rtd:exRtd');
      expect(receiverKey('userId', 'exId')).to.equal('userId:exId');
    });

    it('has no key for a component type that is not a receiver', () => {
      expect(receiverKey('prebid', 'core')).to.equal(null);
      expect(receiverKey('toString', 'x')).to.equal(null);
    });
  });

  describe('receiverDomains', () => {
    it('puts a bidder, an analytics adapter, an RTD submodule and a user ID submodule with a domain under their keys', () => {
      const { log, warnings } = recordingLog();
      expect(receiverDomains({ components: COMPONENTS, log })).to.deep.equal({
        'exBidder': 'bidder.example',
        'analytics:exAnalytics': 'analytics.example',
        'rtd:exRtd': 'rtd.example',
        'userId:exId': 'id.example',
      });
      expect(warnings).to.deep.equal([]);
    });

    it('leaves out a component with no domain', () => {
      const domains = receiverDomains({ components: COMPONENTS, log: recordingLog().log });
      expect(domains).to.not.have.property('noDomainBidder');
      expect(domains).to.not.have.property('rtd:olderRtd');
    });

    it('lower cases a domain', () => {
      const components = [{ componentType: 'bidder', componentName: 'b', domain: 'Bidder.Example' }];
      expect(receiverDomains({ components, log: recordingLog().log })).to.deep.equal({ b: 'bidder.example' });
    });

    [
      ['a word with no dot', 'localhost'],
      ['a URL', 'https://bidder.example'],
      ['a domain with a path', 'bidder.example/terms'],
      ['a domain with a port', 'bidder.example:443'],
      ['a domain with white space', ' bidder.example'],
      ['a domain with a trailing dot', 'bidder.example.'],
      ['an empty string', ''],
      ['a number', 42],
      ['an object', { host: 'bidder.example' }],
    ].forEach(([what, domain]) => {
      it(`ignores ${what} with its reason logged`, () => {
        const { log, warnings } = recordingLog();
        const components = [
          { componentType: 'userId', componentName: 'badId', domain },
          { componentType: 'bidder', componentName: 'exBidder', domain: 'bidder.example' },
        ];
        expect(receiverDomains({ components, log })).to.deep.equal({ exBidder: 'bidder.example' });
        expect(warnings).to.deep.equal([
          `userId:badId names ${JSON.stringify(domain)} as its domain, which is not a domain name, so it is ignored`,
        ]);
      });
    });

    it('keeps the first of two different domains for one key, with the reason logged', () => {
      const { log, warnings } = recordingLog();
      const components = [
        { componentType: 'bidder', componentName: 'b', domain: 'one.example' },
        { componentType: 'bidder', componentName: 'b', domain: 'two.example' },
        { componentType: 'bidder', componentName: 'b', domain: 'ONE.example' },
      ];
      expect(receiverDomains({ components, log })).to.deep.equal({ b: 'one.example' });
      expect(warnings).to.deep.equal(['b names both one.example and two.example as its domain, so two.example is ignored']);
    });
  });

  describe('readModuleComponents', () => {
    let dir;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'tdl-verify-metadata-'));
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('reads the components of every module metadata file', () => {
      writeFileSync(join(dir, 'exBidAdapter.json'), JSON.stringify({ NOTICE: 'x', disclosures: {}, components: [COMPONENTS[0]] }));
      writeFileSync(join(dir, 'exRtdProvider.json'), JSON.stringify({ components: [COMPONENTS[2]] }));
      writeFileSync(join(dir, 'notes.txt'), 'not metadata');
      expect(readModuleComponents(dir)).to.deep.equal([COMPONENTS[0], COMPONENTS[2]]);
    });

    it('reads the committed module metadata by default', () => {
      const components = readModuleComponents();
      expect(components.length).to.be.greaterThan(0);
      components.forEach((component) => expect(component).to.have.property('componentType'));
    });
  });

  describe('buildTdlDictionary', () => {
    it('reads receivers from the module metadata, with the Prebid Server hosts', async () => {
      const seen = [];
      const doFetch = (url) => {
        seen.push(url);
        return Promise.resolve({ status: 404, text: () => Promise.resolve('') });
      };
      await buildTdlDictionary({ components: COMPONENTS, doFetch, log: recordingLog().log });
      expect(seen.sort()).to.deep.equal([
        'https://analytics.example/.well-known/tdl-verify/index.txt',
        'https://bidder.example/.well-known/tdl-verify/index.txt',
        'https://id.example/.well-known/tdl-verify/index.txt',
        'https://rtd.example/.well-known/tdl-verify/index.txt',
      ]);
      expect(SERVER_HOSTS).to.deep.equal({});
    });

    it('takes receivers given to it in place of the module metadata', async () => {
      const seen = [];
      const doFetch = (url) => {
        seen.push(url);
        return Promise.resolve({ status: 404, text: () => Promise.resolve('') });
      };
      await buildTdlDictionary({ receivers: { 's2s:pbs.example': 'pbs.example' }, components: COMPONENTS, doFetch, log: recordingLog().log });
      expect(seen).to.deep.equal(['https://pbs.example/.well-known/tdl-verify/index.txt']);
    });

    it('has no BIDDER_DOMAINS table', () => {
      expect(tdlVerify).to.not.have.property('BIDDER_DOMAINS');
    });
  });
});

describe('compileMetadata module metadata', () => {
  it('carries each component domain into the module metadata beside its gvlid', async () => {
    // No gvlid and no disclosure address, so nothing is fetched.
    const metas = [
      { componentType: 'bidder', componentName: 'exBidder', aliasOf: null, gvlid: null, domain: 'bidder.example', disclosureURL: null },
      { componentType: 'rtd', componentName: 'exRtd', gvlid: null, domain: null, disclosureURL: null },
    ];
    const result = await metadataFor('exBidAdapter', metas, false);
    expect(result.components).to.deep.equal([
      { componentType: 'bidder', componentName: 'exBidder', aliasOf: null, gvlid: null, domain: 'bidder.example', disclosureURL: null },
      { componentType: 'rtd', componentName: 'exRtd', gvlid: null, domain: null, disclosureURL: null },
    ]);
  });
});
