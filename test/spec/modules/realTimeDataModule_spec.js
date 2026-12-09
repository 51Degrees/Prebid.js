import * as rtdModule from 'modules/rtdModule/index.js';
import { config } from 'src/config.js';
import * as sinon from 'sinon';
import { EVENTS } from '../../../src/constants.js';
import * as events from '../../../src/events.js';
import 'src/prebid.js';
import { attachRealTimeDataProvider, detachRealTimeDataProvider, onDataDeletionRequest } from 'modules/rtdModule/index.js';
import { submodule } from 'src/hook.js';
import * as utils from 'src/utils.js';
import { GDPR_GVLIDS } from '../../../src/consentHandler.js';
import { MODULE_TYPE_RTD } from '../../../src/activities/modules.js';
import { registerActivityControl } from '../../../src/activities/rules.js';
import { ACTIVITY_ENRICH_UFPD, ACTIVITY_TRANSMIT_EIDS } from '../../../src/activities/activities.js';
import { tdlControl, tdlControlFactory } from '../../../src/tdlControl.js';

describe('Real time module', function () {
  let eventHandlers;
  let sandbox;
  let validSM, validSMWait, invalidSM, failureSM, nonConfSM, conf;
  let getBidRequestDataStub;

  function mockEmitEvent(event, ...args) {
    (eventHandlers[event] || []).forEach((h) => h(...args));
  }

  before(() => {
    eventHandlers = {};
    sandbox = sinon.createSandbox();
    getBidRequestDataStub = sinon.stub();

    sandbox.stub(events, 'on').callsFake((event, handler) => {
      if (!eventHandlers.hasOwnProperty(event)) {
        eventHandlers[event] = [];
      }
      eventHandlers[event].push(handler);
    });
  });

  after(() => {
    sandbox.restore();
  });

  beforeEach(() => {
    validSM = {
      name: 'validSM',
      init: () => { return true; },
      getTargetingData: (adUnitsCodes) => {
        return { 'ad2': { 'key': 'validSM' } };
      },
      getBidRequestData: getBidRequestDataStub
    };

    validSMWait = {
      name: 'validSMWait',
      init: () => { return true; },
      getTargetingData: (adUnitsCodes) => {
        return { 'ad1': { 'key': 'validSMWait' } };
      },
      getBidRequestData: getBidRequestDataStub
    };

    invalidSM = {
      name: 'invalidSM'
    };

    failureSM = {
      name: 'failureSM',
      init: () => { return false; }
    };

    nonConfSM = {
      name: 'nonConfSM',
      init: () => { return true; }
    };

    conf = {
      'realTimeData': {
        'auctionDelay': 100,
        dataProviders: [
          {
            'name': 'validSMWait',
            'waitForIt': true,
          },
          {
            'name': 'validSM',
            'waitForIt': false,
          },
          {
            'name': 'invalidSM'
          },
          {
            'name': 'failureSM'
          }]
      }
    };
  });

  describe('GVL IDs', () => {
    beforeEach(() => {
      sinon.stub(GDPR_GVLIDS, 'register');
    });

    afterEach(() => {
      GDPR_GVLIDS.register.restore();
    });

    it('are registered when RTD module is registered', () => {
      const mod = { name: 'mockRtd', gvlid: 123 };
      try {
        attachRealTimeDataProvider(mod);
        sinon.assert.calledWith(GDPR_GVLIDS.register, MODULE_TYPE_RTD, 'mockRtd', 123);
      } finally {
        detachRealTimeDataProvider(mod);
      }
    });
  });

  describe('', () => {
    let PROVIDERS, rules;

    beforeEach(function () {
      PROVIDERS = [validSM, invalidSM, failureSM, nonConfSM, validSMWait];
      PROVIDERS.forEach((provider) => rtdModule.attachRealTimeDataProvider(provider));
      rtdModule.init(config);
      config.setConfig(conf);
      rules = [
        registerActivityControl(ACTIVITY_TRANSMIT_EIDS, 'test', (params) => {
          return { allow: false };
        }),
        registerActivityControl(ACTIVITY_ENRICH_UFPD, 'test', (params) => {
          return { allow: false };
        })
      ];
    });

    afterEach(function () {
      PROVIDERS.forEach((provider) => rtdModule.detachRealTimeDataProvider(provider));
      config.resetConfig();
      rules.forEach(rule => rule());
    });

    it('should use only valid modules', function () {
      expect(rtdModule.subModules).to.eql([validSMWait, validSM]);
    });

    it('should be able to modify bid request', function (done) {
      const request = { bidRequest: {} };
      getBidRequestDataStub.callsFake((req) => {
        req.foo = 'bar';
      });
      rtdModule.setBidRequestsData(() => {
        assert(getBidRequestDataStub.calledTwice);
        assert(getBidRequestDataStub.calledWith(sinon.match({ bidRequest: {} })));
        expect(request.foo).to.eql('bar');
        done();
      }, request);
    });

    it('should apply guard to modules, but not affect ortb2Fragments otherwise', (done) => {
      const ortb2Fragments = {
        global: {
          user: {
            eids: ['id']
          }
        },
        bidder: {
          bidderA: {
            user: {
              eids: ['bid']
            }
          }
        }
      };
      const request = { ortb2Fragments };
      getBidRequestDataStub.callsFake((req) => {
        expect(req.ortb2Fragments.global.user.eids).to.not.exist;
        expect(req.ortb2Fragments.bidder.bidderA.eids).to.not.exist;
        req.ortb2Fragments.global.user.yob = 123;
        req.ortb2Fragments.bidder.bidderB = {
          user: {
            yob: 123
          }
        };
      });
      rtdModule.setBidRequestsData(() => {
        expect(request.ortb2Fragments.global.user.eids).to.eql(['id']);
        expect(request.ortb2Fragments.bidder.bidderB?.user?.yob).to.not.exist;
        done();
      }, request);
    });

    it('sould place targeting on adUnits', function (done) {
      const auction = {
        adUnitCodes: ['ad1', 'ad2'],
        adUnits: [
          {
            code: 'ad1'
          },
          {
            code: 'ad2',
            adserverTargeting: { preKey: 'preValue' }
          }
        ]
      };

      const expectedAdUnits = [
        {
          code: 'ad1',
          adserverTargeting: { key: 'validSMWait' }
        },
        {
          code: 'ad2',
          adserverTargeting: {
            preKey: 'preValue',
            key: 'validSM'
          }
        }
      ];

      const adUnits = rtdModule.getAdUnitTargeting(auction);
      assert.deepEqual(expectedAdUnits, adUnits);
      done();
    });

    it('should isolate targeting from different submodules', () => {
      const auction = {
        adUnitCodes: ['ad1', 'ad2'],
        adUnits: [
          {
            code: 'ad1'
          },
          {
            code: 'ad2',
          }
        ]
      };
      validSM.getTargetingData = (adUnits) => {
        const targeting = { 'module1': 'targeting' };
        return {
          ad1: targeting,
          ad2: targeting
        };
      };

      rtdModule.getAdUnitTargeting(auction);
      expect(auction.adUnits[0].adserverTargeting).to.eql({
        module1: 'targeting',
        key: 'validSMWait'
      });
      expect(auction.adUnits[1].adserverTargeting).to.eql({
        module1: 'targeting'
      });
    });

    it('should still place targeting from the other submodules when one throws', () => {
      const auction = {
        adUnitCodes: ['ad1', 'ad2'],
        adUnits: [
          {
            code: 'ad1'
          },
          {
            code: 'ad2',
          }
        ]
      };
      validSMWait.getTargetingData = () => {
        throw new Error('this provider is broken');
      };

      expect(() => rtdModule.getAdUnitTargeting(auction)).to.not.throw();
      expect(auction.adUnits[1].adserverTargeting).to.eql({ key: 'validSM' });
    });

    describe('setBidRequestData', () => {
      let withWait, withoutWait;

      function runSetBidRequestData() {
        return new Promise((resolve) => {
          rtdModule.setBidRequestsData(resolve, { bidRequest: {} });
        });
      }

      beforeEach(() => {
        withWait = {
          submod: validSMWait,
          cbTime: 0,
          cbRan: false
        };
        withoutWait = {
          submod: validSM,
          cbTime: 0,
          cbRan: false
        };

        [withWait, withoutWait].forEach((c) => {
          c.submod.getBidRequestData = sinon.stub().callsFake((_, cb) => {
            setTimeout(() => {
              c.cbRan = true;
              cb();
            }, c.cbTime);
          });
        });
      });

      it('should allow non-priority submodules to run synchronously', () => {
        withWait.cbTime = withoutWait.cbTime = 0;
        return runSetBidRequestData().then(() => {
          expect(withWait.cbRan).to.be.true;
          expect(withoutWait.cbRan).to.be.true;
        });
      });

      it('should not wait for non-priority submodules if priority ones complete first', () => {
        withWait.cbTime = 10;
        withoutWait.cbTime = 100;
        return runSetBidRequestData().then(() => {
          expect(withWait.cbRan).to.be.true;
          expect(withoutWait.cbRan).to.be.false;
        });
      });

      it('should not let a priority submodule release the auction early by invoking its own callback more than once', () => {
        const doubleCalling = {
          name: 'doubleCallingSM',
          config: { waitForIt: true },
          getBidRequestData: sinon.stub().callsFake((_, cb) => {
            cb();
            cb(); // buggy (or adversarial) submodule invoking its own callback twice
          })
        };
        withWait.cbTime = 20;
        rtdModule.subModules.push(doubleCalling);

        return runSetBidRequestData().then(() => {
          // the second callback must only ever clear doubleCallingSM's own slot; it must not
          // also release the auction on validSMWait's behalf
          expect(withWait.cbRan).to.be.true;
        });
      });

      it('should run the submodules that follow one that throws', () => {
        const throwing = {
          name: 'throwingSM',
          config: { waitForIt: false },
          getBidRequestData: sinon.stub().throws(new Error('this provider is broken'))
        };
        rtdModule.subModules.unshift(throwing);

        return runSetBidRequestData().then(() => {
          expect(withWait.cbRan).to.be.true;
          expect(withoutWait.cbRan).to.be.true;
        });
      });

      it('should not hold the auction for a priority submodule that throws', () => {
        const throwing = {
          name: 'throwingPrioritySM',
          config: { waitForIt: true },
          getBidRequestData: sinon.stub().throws(new Error('this provider is broken'))
        };
        // the only submodule left, so nothing else can release the auction on its behalf
        rtdModule.subModules.splice(0, rtdModule.subModules.length, throwing);

        // a provider that threw will never call its callback, so the auction has to be released
        // without waiting out the whole 100ms auctionDelay
        const released = runSetBidRequestData().then(() => 'released');
        const waitedOut = new Promise((resolve) => setTimeout(() => resolve('waited out'), 90));

        return Promise.race([released, waitedOut]).then((outcome) => {
          expect(outcome).to.equal('released');
        });
      });
    });
  });

  describe('event', () => {
    const TEST_EVENTS = {
      [EVENTS.AUCTION_INIT]: 'onAuctionInitEvent',
      [EVENTS.AUCTION_END]: 'onAuctionEndEvent',
      [EVENTS.BID_RESPONSE]: 'onBidResponseEvent',
      [EVENTS.BID_REQUESTED]: 'onBidRequestEvent'
    };
    const conf = {
      'realTimeData': {
        dataProviders: [
          {
            'name': 'tp1',
          },
          {
            'name': 'tp2',
          }
        ]
      }
    };
    let providers;

    function eventHandlingProvider(name) {
      const provider = {
        name: name,
        init: () => true,
      };
      Object.values(TEST_EVENTS).forEach((ev) => provider[ev] = sinon.spy());
      return provider;
    }

    beforeEach(() => {
      providers = [eventHandlingProvider('tp1'), eventHandlingProvider('tp2')];
      providers.forEach((provider) => rtdModule.attachRealTimeDataProvider(provider));
      rtdModule.init(config);
      config.setConfig(conf);
    });

    afterEach(() => {
      providers.forEach((provider) => rtdModule.detachRealTimeDataProvider(provider));
      config.resetConfig();
    });

    it('should set targeting for auctionEnd', () => {
      providers.forEach(p => p.getTargetingData = sinon.spy());
      const auction = {
        adUnitCodes: ['a1'],
        adUnits: [{ code: 'a1' }]
      };
      mockEmitEvent(EVENTS.AUCTION_END, auction);
      providers.forEach(p => {
        expect(p.getTargetingData.calledWith(auction.adUnitCodes)).to.be.true;
      });
    });

    Object.entries(TEST_EVENTS).forEach(([event, hook]) => {
      it(`'${event}' should be propagated to providers through '${hook}'`, () => {
        const eventArg = {};
        mockEmitEvent(event, eventArg);
        providers.forEach((provider) => {
          const providerConf = conf.realTimeData.dataProviders.find((cfg) => cfg.name === provider.name);
          expect(provider[hook].called).to.be.true;
          expect(provider[hook].args).to.have.length(1);
          expect(provider[hook].args[0]).to.include.members([eventArg, providerConf]);
        });
      });

      it(`${event} should not fail to propagate elsewhere if a provider throws in its event handler`, () => {
        providers[0][hook] = function () { throw new Error(); };
        mockEmitEvent(event);
        expect(providers[1][hook].called).to.be.true;
      });
    });
  });

  describe('data deletion requests', () => {
    let detach = () => null;

    function mkRtdModule(name) {
      const mod = {
        name,
        init: () => true,
        onDataDeletionRequest: sinon.stub()
      };
      attachRealTimeDataProvider(mod);
      detach = ((orig) => function () {
        orig();
        detachRealTimeDataProvider(mod);
      })(detach);
      return mod;
    }
    let sm1, sm2, cfg1, cfg2;
    beforeEach(() => {
      sm1 = mkRtdModule('mockMod1');
      sm2 = mkRtdModule('mockMod2');
      cfg1 = {
        name: 'mockMod1',
        i: 0
      };
      cfg2 = {
        name: 'mockMod2',
        i: 1
      };
      rtdModule.init(config);
      config.setConfig({
        realTimeData: {
          dataProviders: [cfg1, cfg2],
        }
      });
    });
    afterEach(() => {
      detach();
      config.resetConfig();
    });

    it('calls onDataDeletionRequest on submodules', () => {
      const next = sinon.stub();
      onDataDeletionRequest(next, { a: 0 });
      sinon.assert.calledWith(next, { a: 0 });
      sinon.assert.calledWith(sm1.onDataDeletionRequest, cfg1);
      sinon.assert.calledWith(sm2.onDataDeletionRequest, cfg2);
    });

    describe('does not choke if onDataDeletionRequest', () => {
      Object.entries({
        'is missing': () => { delete sm1.onDataDeletionRequest; },
        'throws': () => { sm1.onDataDeletionRequest.throws(new Error()); }
      }).forEach(([t, setup]) => {
        it(t, () => {
          setup();
          onDataDeletionRequest(sinon.stub());
          sinon.assert.calledWith(sm2.onDataDeletionRequest, cfg2);
        });
      });
    });
  });

  describe('provider registration', () => {
    let attached;

    function mockProvider(name, initResponse = true) {
      return {
        name,
        init: sinon.stub().returns(initResponse),
        getBidRequestData: sinon.stub().callsFake((req, done) => done())
      };
    }

    function attach(provider) {
      rtdModule.attachRealTimeDataProvider(provider);
      attached.push(provider);
      return provider;
    }

    function configure(...providerConfigs) {
      rtdModule.init(config);
      config.setConfig({
        realTimeData: {
          dataProviders: providerConfigs.map((cfg) => typeof cfg === 'string' ? { name: cfg } : cfg)
        }
      });
    }

    beforeEach(() => {
      attached = [];
    });

    afterEach(() => {
      attached.forEach((provider) => rtdModule.detachRealTimeDataProvider(provider));
      config.resetConfig();
      // `dataProviders` is kept in module scope and is not cleared by resetConfig; blank it out
      // so that it does not leak into unrelated tests
      configure();
      config.resetConfig();
    });

    describe('activates a provider that registers', () => {
      it('before configuration', () => {
        const provider = attach(mockProvider('beforeConfig'));
        configure('beforeConfig');
        sinon.assert.called(provider.init);
        expect(rtdModule.subModules).to.include(provider);
      });

      it('after configuration', () => {
        configure('afterConfig');
        const provider = attach(mockProvider('afterConfig'));
        sinon.assert.called(provider.init);
        expect(rtdModule.subModules).to.include(provider);
      });
    });

    it('passes the provider its configuration when it registers after configuration', () => {
      const cfg = { name: 'lateWithConfig', params: { key: 'value' } };
      configure(cfg);
      const provider = attach(mockProvider('lateWithConfig'));
      sinon.assert.calledWith(provider.init, cfg);
      expect(provider.config).to.eql(cfg);
    });

    it('runs a provider that registered after configuration on the next auction', (done) => {
      configure('lateForAuction');
      const provider = attach(mockProvider('lateForAuction'));
      rtdModule.setBidRequestsData(() => {
        sinon.assert.called(provider.getBidRequestData);
        done();
      }, { bidRequest: {} });
    });

    it('keeps providers in configuration order when one registers late', () => {
      const first = attach(mockProvider('first'));
      configure('first', 'second');
      const second = attach(mockProvider('second'));
      expect(rtdModule.subModules).to.eql([first, second]);
    });

    it('does not re-initialize providers when another one registers late', () => {
      const early = attach(mockProvider('early'));
      configure('early', 'late');
      sinon.assert.calledOnce(early.init);
      attach(mockProvider('late'));
      sinon.assert.calledOnce(early.init);
    });

    it('does not activate or retry a provider whose init fails', () => {
      configure('failing', 'other');
      const failing = attach(mockProvider('failing', false));
      expect(rtdModule.subModules).to.not.include(failing);
      sinon.assert.calledOnce(failing.init);
      attach(mockProvider('other'));
      sinon.assert.calledOnce(failing.init);
    });

    it('does not let a provider that throws in init keep the others from initializing', () => {
      const throwing = attach(mockProvider('throwing'));
      throwing.init.throws(new Error('this provider is broken'));
      const other = attach(mockProvider('other'));
      configure('throwing', 'other');
      expect(rtdModule.subModules).to.not.include(throwing);
      expect(rtdModule.subModules).to.include(other);
    });

    it('does not activate a provider that is registered but not configured', () => {
      configure('configured');
      const unconfigured = attach(mockProvider('unconfigured'));
      sinon.assert.notCalled(unconfigured.init);
      expect(rtdModule.subModules).to.not.include(unconfigured);
    });

    it('ignores a second registration under the same name', () => {
      configure('dupe');
      const first = attach(mockProvider('dupe'));
      const second = attach(mockProvider('dupe'));
      sinon.assert.notCalled(second.init);
      expect(rtdModule.subModules).to.eql([first]);
    });

    it('re-initializes a provider that is registered again after detaching', () => {
      configure('reattach');
      const provider = mockProvider('reattach');
      rtdModule.attachRealTimeDataProvider(provider);
      rtdModule.detachRealTimeDataProvider(provider);
      expect(rtdModule.subModules).to.not.include(provider);
      attach(provider);
      sinon.assert.calledTwice(provider.init);
      expect(rtdModule.subModules).to.include(provider);
    });

    describe('logging', () => {
      let logInfoStub;

      beforeEach(() => {
        logInfoStub = sinon.stub(utils, 'logInfo');
      });

      afterEach(() => {
        logInfoStub.restore();
      });

      function messages(prefix) {
        return logInfoStub.args
          .map(([msg]) => msg)
          .filter((msg) => typeof msg === 'string' && msg.startsWith(prefix));
      }

      const announcements = () => messages('Real time data module enabled');
      const enablements = () => messages('Real time data module: enabling submodule');

      describe('announces the enabled submodules once', () => {
        it('listing the providers that registered before configuration', () => {
          attach(mockProvider('one'));
          attach(mockProvider('two'));
          configure('one', 'two');
          expect(announcements()).to.have.length(1);
          expect(announcements()[0]).to.contain('one').and.to.contain('two');
        });

        it('without repeating it for each provider that registers after configuration', () => {
          configure('one', 'two');
          attach(mockProvider('one'));
          attach(mockProvider('two'));
          expect(announcements()).to.have.length(1);
          expect(announcements()[0]).to.not.contain('one');
          expect(announcements()[0]).to.not.contain('two');
        });
      });

      describe('announces each provider enabled after configuration', () => {
        it('as it is enabled, rather than in configuration order', () => {
          configure('one', 'two');
          attach(mockProvider('two'));
          attach(mockProvider('one'));
          expect(enablements()).to.eql([
            'Real time data module: enabling submodule two',
            'Real time data module: enabling submodule one'
          ]);
        });

        it('only once per provider', () => {
          configure('one', 'two');
          attach(mockProvider('one'));
          attach(mockProvider('two'));
          expect(enablements().filter((msg) => msg.endsWith('one'))).to.have.length(1);
        });

        it('but not for providers already enabled at configuration time', () => {
          attach(mockProvider('one'));
          configure('one');
          expect(enablements()).to.be.empty;
        });

        it('but not for a provider whose init fails', () => {
          configure('failing');
          attach(mockProvider('failing', false));
          expect(enablements()).to.be.empty;
        });

        it('but not for a provider that is not configured', () => {
          configure('configured');
          attach(mockProvider('unconfigured'));
          expect(enablements()).to.be.empty;
        });
      });
    });

    it('installs a provider submitted through `submodule` after hooks are ready', () => {
      configure('viaSubmodule');
      const provider = mockProvider('viaSubmodule');
      submodule('realTimeData', provider);
      attached.push(provider);
      expect(rtdModule.subModules).to.include(provider);
    });
  });

  describe('TDL control', () => {
    const TERMS = 'https://m4ow.uk/mtm/2.txt';
    const HOOKS = {
      [EVENTS.AUCTION_INIT]: 'onAuctionInitEvent',
      [EVENTS.AUCTION_END]: 'onAuctionEndEvent',
      [EVENTS.BID_RESPONSE]: 'onBidResponseEvent',
      [EVENTS.BID_REQUESTED]: 'onBidRequestEvent',
      [EVENTS.BID_ACCEPTED]: 'onBidAcceptedEvent',
    };
    let tdlSandbox, paired, unpaired;

    function provider(name) {
      const sm = { name, init: () => true, seen: {} };
      Object.values(HOOKS).forEach((hook) => {
        sm[hook] = (args) => { sm.seen[hook] = args; };
      });
      return sm;
    }

    beforeEach(() => {
      tdlSandbox = sinon.createSandbox();
      const rule = tdlControlFactory({
        dictionary: { [TERMS]: { 'publisher.example': ['analytics:paired', 'rtd:paired'] } },
        pageDomain: () => 'publisher.example',
      });
      tdlSandbox.stub(tdlControl, 'versionFor').callsFake(rule.versionFor);
      paired = provider('paired');
      unpaired = provider('unpaired');
      [paired, unpaired].forEach((sm) => rtdModule.attachRealTimeDataProvider(sm));
      rtdModule.init(config);
      config.setConfig({ realTimeData: { dataProviders: [{ name: 'paired' }, { name: 'unpaired' }] } });
    });

    afterEach(() => {
      [paired, unpaired].forEach((sm) => rtdModule.detachRealTimeDataProvider(sm));
      config.resetConfig();
      tdlSandbox.restore();
    });

    const labeled = (source) => ({ source, uids: [{ id: source }], ext: { tdl: [TERMS] } });
    const plain = (source) => ({ source, uids: [{ id: source }] });

    describe('event hooks', () => {
      Object.entries(HOOKS).forEach(([event, hook]) => {
        it(`'${hook}' gives the paired submodule the labeled element and the unpaired one a view without it`, () => {
          const eid = plain('plain.example');
          const tagged = labeled('labeled.example');
          const args = { auctionId: 'a', ortb2: { user: { eids: [eid, tagged] } } };
          mockEmitEvent(event, args);
          expect(paired.seen[hook]).to.equal(args);
          expect(unpaired.seen[hook]).to.not.equal(args);
          expect(unpaired.seen[hook].ortb2.user.eids).to.eql([eid]);
          expect(unpaired.seen[hook].ortb2.user.eids[0]).to.equal(eid);
          expect(args.ortb2.user.eids).to.eql([eid, tagged]);
        });

        it(`'${hook}' gives every submodule the very same payload when nothing names terms`, () => {
          const args = { auctionId: 'a', ortb2: { user: { eids: [plain('plain.example')] } } };
          mockEmitEvent(event, args);
          expect(paired.seen[hook]).to.equal(args);
          expect(unpaired.seen[hook]).to.equal(args);
        });
      });

      it('lets an unpaired submodule change what is off the path to the left out element, but not its copies', () => {
        const tagged = labeled('labeled.example');
        const args = {
          bids: [{ params: { placement: 1 } }],
          ortb2: { site: { page: 'p' }, user: { eids: [tagged] } },
        };
        unpaired.onBidRequestEvent = (view) => {
          view.bids[0].params.placement = 2; // same object as the real one
          view.ortb2.site.page = 'changed'; // same object as the real one
          view.ortb2.user.eids.push(plain('mine.example')); // a copy
          view.ortb2.user.keywords = 'k'; // a copy
          view.added = true; // a copy
        };
        mockEmitEvent(EVENTS.BID_REQUESTED, args);
        expect(args.bids[0].params.placement).to.equal(2);
        expect(args.ortb2.site.page).to.equal('changed');
        expect(args.ortb2.user.eids).to.eql([tagged]);
        expect(args.ortb2.user.keywords).to.not.exist;
        expect(args.added).to.not.exist;
      });

      it('lets a paired submodule change the real payload', () => {
        const args = { ortb2: { user: { eids: [labeled('labeled.example')] } } };
        paired.onBidRequestEvent = (view) => {
          view.ortb2.user.eids.push(plain('mine.example'));
          view.added = true;
        };
        mockEmitEvent(EVENTS.BID_REQUESTED, args);
        expect(args.ortb2.user.eids).to.have.length(2);
        expect(args.added).to.be.true;
      });
    });

    describe('getTargetingData', () => {
      let auctions;
      beforeEach(() => {
        auctions = {};
        [paired, unpaired].forEach((sm) => {
          sm.getTargetingData = (codes, cfg, consent, auction) => {
            auctions[sm.name] = auction;
            return { a1: { [sm.name]: 'yes' } };
          };
        });
      });

      it('gives each submodule its own view of the auction, and targets the real ad units', () => {
        const seg = { id: 's1', ext: { tdl: [TERMS] } };
        const auction = {
          adUnitCodes: ['a1'],
          adUnits: [{ code: 'a1', ortb2Imp: { ext: { data: { segment: [seg] } } } }],
        };
        const adUnits = auction.adUnits;
        const result = rtdModule.getAdUnitTargeting(auction);
        expect(auctions.paired).to.equal(auction);
        expect(auctions.unpaired).to.not.equal(auction);
        expect(auctions.unpaired.adUnits[0].ortb2Imp.ext.data.segment).to.eql([]);
        expect(auction.adUnits[0].ortb2Imp.ext.data.segment).to.eql([seg]);
        expect(result).to.equal(adUnits);
        expect(auction.adUnits[0].adserverTargeting).to.eql({ paired: 'yes', unpaired: 'yes' });
      });

      it('gives each submodule the very same auction when nothing names terms', () => {
        const auction = { adUnitCodes: ['a1'], adUnits: [{ code: 'a1' }] };
        rtdModule.getAdUnitTargeting(auction);
        expect(auctions.paired).to.equal(auction);
        expect(auctions.unpaired).to.equal(auction);
      });
    });
  });

  describe('TDL control in setBidRequestsData', () => {
    const TERMS = 'https://m4ow.uk/mtm/2.txt';
    let tdlSandbox, paired, unpaired;

    // Drives the getBidRequestData hook and resolves once core proceeds, which is
    // after every collected scope has been merged back into the real request.
    function runHook(reqBidsConfigObj) {
      return new Promise((resolve) => {
        rtdModule.setBidRequestsData(() => resolve(reqBidsConfigObj), reqBidsConfigObj);
      });
    }

    beforeEach(() => {
      tdlSandbox = sinon.createSandbox();
      // rtd:paired is listed for the publisher, rtd:unpaired is not, so a labeled
      // element reaches the paired submodule but is left out of the unpaired one.
      const rule = tdlControlFactory({
        dictionary: { [TERMS]: { 'publisher.example': ['rtd:paired'] } },
        pageDomain: () => 'publisher.example',
      });
      tdlSandbox.stub(tdlControl, 'writeScopeFor').callsFake(rule.writeScopeFor);
      paired = { name: 'paired', init: () => true, getBidRequestData: (req, done) => done() };
      unpaired = { name: 'unpaired', init: () => true, getBidRequestData: (req, done) => done() };
      [paired, unpaired].forEach((sm) => rtdModule.attachRealTimeDataProvider(sm));
      rtdModule.init(config);
      // paired is configured first, so it hands off before unpaired.
      config.setConfig({ realTimeData: { dataProviders: [{ name: 'paired' }, { name: 'unpaired' }] } });
    });

    afterEach(() => {
      [paired, unpaired].forEach((sm) => rtdModule.detachRealTimeDataProvider(sm));
      config.resetConfig();
      tdlSandbox.restore();
    });

    it('gives an unpaired submodule adUnits with the hidden element removed, which it cannot expose', async () => {
      const seg = { seg: 1, tdl: [TERMS] };
      const reqBidsConfigObj = {
        adUnits: [{ code: 'slot', ortb2Imp: { ext: { data: seg } } }],
        ortb2Fragments: { global: {}, bidder: {} },
      };
      let seenByUnpaired = 'unset';
      unpaired.getBidRequestData = (req, done) => {
        seenByUnpaired = req.adUnits[0].ortb2Imp.ext.data;
        // writing an object that names the same terms must not bring the hidden one back
        req.adUnits[0].ortb2Imp.ext.mine = { tdl: [TERMS], note: 'x' };
        done();
      };
      await runHook(reqBidsConfigObj);
      expect(seenByUnpaired).to.not.exist;
      // the hidden element survives in the real adUnits
      expect(reqBidsConfigObj.adUnits[0].ortb2Imp.ext.data).to.eql(seg);
      // the unpaired submodule's own write is applied
      expect(reqBidsConfigObj.adUnits[0].ortb2Imp.ext.mine).to.eql({ tdl: [TERMS], note: 'x' });
    });

    it('lets a paired submodule write to the real fragments and keeps hidden elements after the hook', async () => {
      const hidden = { seg: 1, tdl: [TERMS] };
      const reqBidsConfigObj = {
        adUnits: [],
        ortb2Fragments: { global: { site: { ext: { data: hidden } } }, bidder: {} },
      };
      paired.getBidRequestData = (req, done) => {
        // a write a paired submodule makes on an unprotected path reaches the real fragments
        req.ortb2Fragments.global.site.name = 'paired-site';
        done();
      };
      await runHook(reqBidsConfigObj);
      expect(reqBidsConfigObj.ortb2Fragments.global.site.name).to.equal('paired-site');
      // the hidden element is still in the real fragments after the hook completes
      expect(reqBidsConfigObj.ortb2Fragments.global.site.ext.data).to.eql(hidden);
    });

    it('does not give a later unpaired submodule a labeled element an earlier paired submodule added', async () => {
      const reqBidsConfigObj = {
        adUnits: [{ code: 'slot', ortb2Imp: { ext: {} } }],
        ortb2Fragments: { global: {}, bidder: {} },
      };
      let unpairedSaw = 'unset';
      paired.getBidRequestData = (req, done) => {
        // paired may have the terms, so it adds a labeled element to the shared adUnits
        req.adUnits[0].ortb2Imp.ext.data = { seg: 9, tdl: [TERMS] };
        done();
      };
      unpaired.getBidRequestData = (req, done) => {
        unpairedSaw = req.adUnits[0].ortb2Imp.ext.data;
        done();
      };
      await runHook(reqBidsConfigObj);
      // the labeled element the paired submodule added in the same hand-off must not reach the unpaired one
      expect(unpairedSaw).to.not.exist;
      // but it is present in the real adUnits
      expect(reqBidsConfigObj.adUnits[0].ortb2Imp.ext.data).to.eql({ seg: 9, tdl: [TERMS] });
    });
  });
});
