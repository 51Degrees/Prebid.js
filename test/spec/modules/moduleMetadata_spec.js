import { expect } from 'chai';
import {
  analyticsMetadata,
  bidderMetadata,
  rtdMetadata,
  uidMetadata,
} from 'modules/_moduleMetadata.js';
import adapterManager from 'src/adapterManager.js';
import { registerBidder } from 'src/adapters/bidderFactory.js';
import { GDPR_GVLIDS, VENDORLESS_GVLID } from 'src/consentHandler.js';
import { MODULE_TYPE_RTD, MODULE_TYPE_UID } from 'src/activities/modules.js';

// A bidder spec with the functions registerBidder needs.
function bidderSpec(fields) {
  return {
    isBidRequestValid: () => true,
    buildRequests: () => [],
    interpretResponse: () => [],
    ...fields,
  };
}

// The metadata for the given bidder codes only, so bidders other specs
// register do not show.
function bidders(...codes) {
  return bidderMetadata(Object.fromEntries(codes.map((code) => [code, adapterManager.bidderRegistry[code]])));
}

describe('module metadata', function () {
  describe('bidders', function () {
    before(function () {
      registerBidder(bidderSpec({
        code: 'mmDomainBidder',
        gvlid: 1101,
        domain: 'bidder.example',
        disclosureURL: 'https://bidder.example/disclosure.json',
        aliases: [
          { code: 'mmDomainAliasOwn', gvlid: 1102, domain: 'alias.example' },
          { code: 'mmDomainAliasNone', gvlid: 1103 },
          'mmDomainAliasPlain',
        ],
      }));
      registerBidder(bidderSpec({ code: 'mmNoDomainBidder', gvlid: 1104 }));
      registerBidder(bidderSpec({ code: 'mmVendorlessBidder', gvlid: VENDORLESS_GVLID, domain: 'vendorless.example' }));
    });

    it('collects a bidder domain beside its gvlid', function () {
      expect(bidders('mmDomainBidder')).to.deep.equal({
        mmDomainBidder: {
          aliasOf: null,
          gvlid: 1101,
          domain: 'bidder.example',
          disclosureURL: 'https://bidder.example/disclosure.json',
        },
      });
    });

    it('collects null for a bidder with no domain, with its gvlid as before', function () {
      expect(bidders('mmNoDomainBidder')).to.deep.equal({
        mmNoDomainBidder: { aliasOf: null, gvlid: 1104, domain: null, disclosureURL: null },
      });
    });

    it('collects the gvlid and domain each alias names, not the original bidder\'s', function () {
      expect(bidders('mmDomainAliasOwn', 'mmDomainAliasNone', 'mmDomainAliasPlain')).to.deep.equal({
        mmDomainAliasOwn: {
          aliasOf: 'mmDomainBidder',
          gvlid: 1102,
          domain: 'alias.example',
          disclosureURL: 'https://bidder.example/disclosure.json',
        },
        mmDomainAliasNone: {
          aliasOf: 'mmDomainBidder',
          gvlid: 1103,
          domain: null,
          disclosureURL: 'https://bidder.example/disclosure.json',
        },
        mmDomainAliasPlain: {
          aliasOf: 'mmDomainBidder',
          gvlid: null,
          domain: null,
          disclosureURL: 'https://bidder.example/disclosure.json',
        },
      });
    });

    it('collects a vendorless gvlid as null, as before, beside the domain', function () {
      expect(bidders('mmVendorlessBidder').mmVendorlessBidder).to.deep.include({ gvlid: null, domain: 'vendorless.example' });
    });

    it('gives a run time alias only the domain it is given', function () {
      adapterManager.aliasBidAdapter('mmDomainBidder', 'mmRuntimeAliasNone');
      adapterManager.aliasBidAdapter('mmDomainBidder', 'mmRuntimeAliasOwn', { domain: 'runtime.example' });
      expect(adapterManager.bidderRegistry.mmRuntimeAliasNone.getSpec().domain).to.equal(undefined);
      expect(adapterManager.bidderRegistry.mmRuntimeAliasOwn.getSpec().domain).to.equal('runtime.example');
    });
  });

  describe('analytics adapters', function () {
    before(function () {
      adapterManager.registerAnalyticsAdapter({
        adapter: { enableAnalytics() {} },
        code: 'mmDomainAnalytics',
        gvlid: 1201,
        domain: 'analytics.example',
      });
      adapterManager.registerAnalyticsAdapter({
        adapter: { enableAnalytics() {}, domain: 'adapter.example' },
        code: 'mmAdapterDomainAnalytics',
        gvlid: 1202,
      });
      adapterManager.registerAnalyticsAdapter({
        adapter: { enableAnalytics() {}, disclosureURL: 'https://analytics.example/d.json' },
        code: 'mmNoDomainAnalytics',
        gvlid: 1203,
      });
    });

    function analytics(...codes) {
      return analyticsMetadata(Object.fromEntries(codes.map((code) => [code, adapterManager.analyticsRegistry[code]])));
    }

    it('collects the domain given at registration beside the gvlid', function () {
      expect(analytics('mmDomainAnalytics')).to.deep.equal({
        mmDomainAnalytics: { gvlid: 1201, domain: 'analytics.example', disclosureURL: undefined },
      });
    });

    it('collects the domain on the adapter', function () {
      expect(analytics('mmAdapterDomainAnalytics').mmAdapterDomainAnalytics).to.deep.include({ gvlid: 1202, domain: 'adapter.example' });
    });

    it('collects null for an adapter with no domain, with its gvlid as before', function () {
      expect(analytics('mmNoDomainAnalytics')).to.deep.equal({
        mmNoDomainAnalytics: { gvlid: 1203, domain: null, disclosureURL: 'https://analytics.example/d.json' },
      });
    });
  });

  describe('RTD submodules', function () {
    before(function () {
      GDPR_GVLIDS.register(MODULE_TYPE_RTD, 'mmDomainRtd', 1301);
      GDPR_GVLIDS.register(MODULE_TYPE_RTD, 'mmNoDomainRtd', 1302);
    });

    it('collects a submodule domain beside its gvlid, and null where it has none', function () {
      expect(rtdMetadata({
        mmDomainRtd: { name: 'mmDomainRtd', gvlid: 1301, domain: 'rtd.example', disclosureURL: 'https://rtd.example/d.json' },
        mmNoDomainRtd: { name: 'mmNoDomainRtd', gvlid: 1302 },
      })).to.deep.equal({
        mmDomainRtd: { gvlid: 1301, domain: 'rtd.example', disclosureURL: 'https://rtd.example/d.json' },
        mmNoDomainRtd: { gvlid: 1302, domain: null, disclosureURL: null },
      });
    });
  });

  describe('user ID submodules', function () {
    before(function () {
      GDPR_GVLIDS.register(MODULE_TYPE_UID, 'mmDomainId', 1401);
      GDPR_GVLIDS.register(MODULE_TYPE_UID, 'mmNoDomainId', 1402);
    });

    it('collects a submodule domain beside its gvlid, for its alias too, and null where it has none', function () {
      expect(uidMetadata({
        mmDomainId: { name: 'mmDomainId', aliasName: 'mmDomainIdAlias', gvlid: 1401, domain: 'id.example' },
        mmNoDomainId: { name: 'mmNoDomainId', gvlid: 1402 },
      })).to.deep.equal({
        mmDomainId: { gvlid: 1401, domain: 'id.example', disclosureURL: null, aliasOf: null },
        mmDomainIdAlias: { gvlid: 1401, domain: 'id.example', disclosureURL: null, aliasOf: 'mmDomainId' },
        mmNoDomainId: { gvlid: 1402, domain: null, disclosureURL: null, aliasOf: null },
      });
    });
  });
});
