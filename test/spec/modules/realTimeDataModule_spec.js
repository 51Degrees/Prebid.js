import { loadExternalScript, loadExternalScriptStub } from 'test/mocks/adloaderStub.js';
import * as hook from '../../../src/hook.js';
import * as activityRules from '../../../src/activities/rules.js';
import { __TEST__ as panxo } from '../../../modules/panxoRtdProvider.js';
import * as rtdModule from 'modules/rtdModule/index.js';
import { config } from 'src/config.js';
import * as sinon from 'sinon';
import { EVENTS } from '../../../src/constants.js';
import * as events from '../../../src/events.js';
import 'src/prebid.js';
import { attachRealTimeDataProvider, detachRealTimeDataProvider, onDataDeletionRequest } from 'modules/rtdModule/index.js';
import { submodule } from 'src/hook.js';
import * as utils from 'src/utils.js';
import { GDPR_ACPIDS, GDPR_GVLIDS } from '../../../src/consentHandler.js';
import { MODULE_TYPE_RTD } from '../../../src/activities/modules.js';
import { registerActivityControl } from '../../../src/activities/rules.js';
import { ACTIVITY_ENRICH_UFPD, ACTIVITY_TRANSMIT_EIDS } from '../../../src/activities/activities.js';
import { tdlControl, tdlControlFactory } from '../../../src/tdlControl.js';
import { coreObjectOf, isLiveView } from '../../../src/tdlLiveView.js';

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
      getBidRequestData: sinon.stub(),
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

    it('registers Additional Consent provider IDs', () => {
      const mod = { name: 'mockAcpRtd', acpId: 321 };
      sinon.stub(GDPR_ACPIDS, 'register');
      try {
        attachRealTimeDataProvider(mod);
        sinon.assert.calledWith(GDPR_ACPIDS.register, MODULE_TYPE_RTD, 'mockAcpRtd', 321);
      } finally {
        GDPR_ACPIDS.register.restore();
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
        assert(getBidRequestDataStub.calledOnce);
        assert(getBidRequestDataStub.calledWith(sinon.match({ bidRequest: {} })));
        expect(request.foo).to.eql('bar');
        done();
      }, request);
    });

    [
      {
        scope: 'global',
        set(request, val) {
          request.ortb2Fragments.global = val;
        },
        get(request) {
          return request.ortb2Fragments.global;
        }
      },
      {
        scope: 'bidder',
        set(request, val) {
          request.ortb2Fragments.bidder = {
            mockBidder: val
          };
        },
        get(request) {
          return request.ortb2Fragments.bidder.mockBidder;
        }
      },
    ].forEach(({ scope, set, get }) => {
      describe(`ortb2Fragments.${scope}`, () => {
        let request;
        beforeEach(() => {
          request = {
            ortb2Fragments: {}
          };
          set(request, { foo: 'bar' });
        });

        it('can be assigned into', (done) => {
          let complete = false;
          getBidRequestDataStub.callsFake((req) => {
            set(req, { test: 1 });
            complete = true;
          });
          rtdModule.setBidRequestsData(() => {
            expect(get(request)).to.eql({
              foo: 'bar',
              test: 1
            });
            expect(complete).to.be.true;
            done();
          }, request);
        });

        it('has arrays replaced, not merged, by assignment', (done) => {
          set(request, { site: { cat: ['b'] } });
          getBidRequestDataStub.callsFake((req) => {
            set(req, { site: { cat: ['a'] } });
          });
          rtdModule.setBidRequestsData(() => {
            expect(get(request)).to.eql({ site: { cat: ['a'] } });
            done();
          }, request);
        });

        it('does not assign what the guard protects', (done) => {
          // ACTIVITY_ENRICH_UFPD is denied for these tests
          set(request, { user: { data: ['b'] } });
          getBidRequestDataStub.callsFake((req) => {
            set(req, { user: { data: ['a'] }, site: { id: 1 } });
          });
          rtdModule.setBidRequestsData(() => {
            expect(get(request)).to.eql({ user: { data: ['b'] }, site: { id: 1 } });
            done();
          }, request);
        });

        it('can be assigned into through ortb2Fragments', (done) => {
          set(request, { site: { cat: ['b'] } });
          getBidRequestDataStub.callsFake((req) => {
            const value = { ortb2Fragments: {} };
            set(value, { site: { cat: ['a'] } });
            req.ortb2Fragments = value.ortb2Fragments;
          });
          rtdModule.setBidRequestsData(() => {
            expect(get(request)).to.eql({ site: { cat: ['a'] } });
            done();
          }, request);
        });

        [null, ['value']].forEach(value => {
          it(`ignores assignment of ${JSON.stringify(value)}`, (done) => {
            let complete = false;
            getBidRequestDataStub.callsFake((req) => {
              req.ortb2Fragments[scope] = value;
              complete = true;
            });
            rtdModule.setBidRequestsData(() => {
              expect(get(request)).to.eql({ foo: 'bar' });
              expect(complete).to.be.true;
              done();
            }, request);
          });
        });

        it('can be assigned to itself', (done) => {
          let complete = false;
          getBidRequestDataStub.callsFake((req) => {
            set(req, get(req));
            complete = true;
          });
          rtdModule.setBidRequestsData(() => {
            expect(get(request)).to.eql({
              foo: 'bar',
            });
            expect(complete).to.be.true;
            done();
          }, request);
        });
      });
    });

    describe('bidder-specific ortb2', () => {
      it('can be set on a new bidder', (done) => {
        const request = { ortb2Fragments: { bidder: {} } };
        getBidRequestDataStub.callsFake((req) => {
          utils.deepSetValue(req, 'ortb2Fragments.bidder.mockBidder.foo', 'bar');
        });
        rtdModule.setBidRequestsData(() => {
          expect(request.ortb2Fragments.bidder.mockBidder).to.eql({ foo: 'bar' });
          done();
        }, request);
      });

      it('can be set on an existing bidder without replacing its data with guarded views', (done) => {
        const user = { foo: 'bar' };
        const request = { ortb2Fragments: { bidder: { mockBidder: { user } } } };
        getBidRequestDataStub.callsFake((req) => {
          utils.deepSetValue(req, 'ortb2Fragments.bidder.mockBidder.user.ext.data.test', 1);
        });
        rtdModule.setBidRequestsData(() => {
          const bidderData = request.ortb2Fragments.bidder.mockBidder;
          expect(bidderData.user).to.equal(user);
          expect(bidderData).to.eql({ user: { foo: 'bar', ext: { data: { test: 1 } } } });
          expect(() => structuredClone(request.ortb2Fragments.bidder)).to.not.throw();
          done();
        }, request);
      });

      it('keeps writes made through a view held while another submodule creates the bidder', (done) => {
        const request = { ortb2Fragments: { bidder: {} } };
        let held;
        validSMWait.getBidRequestData = (req, callback) => {
          held = req.ortb2Fragments.bidder.mockBidder;
          callback();
        };
        getBidRequestDataStub.callsFake((req) => {
          utils.deepSetValue(req, 'ortb2Fragments.bidder.mockBidder.b', 2);
          held.a = 1;
        });
        rtdModule.setBidRequestsData(() => {
          expect(request.ortb2Fragments.bidder.mockBidder).to.eql({ a: 1, b: 2 });
          expect(held.b).to.equal(2);
          done();
        }, request);
      });

      describe('prototype properties', () => {
        const PROTO = '__proto__';

        afterEach(() => {
          delete Object.prototype.polluted;
        });

        it('refuses to set __proto__ as a bidder', (done) => {
          const request = { ortb2Fragments: { bidder: {} } };
          let error;
          getBidRequestDataStub.callsFake((req) => {
            try {
              req.ortb2Fragments.bidder[PROTO] = { polluted: true };
            } catch (e) {
              error = e;
            }
          });
          rtdModule.setBidRequestsData(() => {
            expect(error).to.be.instanceOf(TypeError);
            expect(Object.getPrototypeOf(request.ortb2Fragments.bidder)).to.equal(Object.prototype);
            expect(({}).polluted).to.not.exist;
            done();
          }, request);
        });

        it('does not treat inherited properties as bidders', (done) => {
          const request = { ortb2Fragments: { bidder: { mockBidder: {} } } };
          let result;
          getBidRequestDataStub.callsFake((req) => {
            const bidder = req.ortb2Fragments.bidder;
            result = [bidder.hasOwnProperty('mockBidder'), bidder.hasOwnProperty('other'), String(bidder)];
          });
          rtdModule.setBidRequestsData(() => {
            expect(result).to.eql([true, false, '[object Object]']);
            expect(Object.keys(request.ortb2Fragments.bidder)).to.eql(['mockBidder']);
            done();
          }, request);
        });

        it('ignores __proto__ keys in assigned bidder data', (done) => {
          const request = { ortb2Fragments: { bidder: {} } };
          getBidRequestDataStub.callsFake((req) => {
            req.ortb2Fragments.bidder.mockBidder = JSON.parse('{"__proto__": {"polluted": true}, "site": {"id": "x"}}');
          });
          rtdModule.setBidRequestsData(() => {
            const bidderData = request.ortb2Fragments.bidder.mockBidder;
            expect(Object.getPrototypeOf(bidderData)).to.equal(Object.prototype);
            expect(bidderData.polluted).to.not.exist;
            expect(bidderData).to.eql({ site: { id: 'x' } });
            done();
          }, request);
        });
      });

      [null, 'value'].forEach(value => {
        it(`is not created by assigning ${JSON.stringify(value)}`, (done) => {
          const request = { ortb2Fragments: { bidder: {} } };
          let complete = false;
          getBidRequestDataStub.callsFake((req) => {
            req.ortb2Fragments.bidder.mockBidder = value;
            complete = true;
          });
          rtdModule.setBidRequestsData(() => {
            expect(complete).to.be.true;
            expect(request.ortb2Fragments.bidder).to.eql({});
            done();
          }, request);
        });
      });

      it('is not created by reads', (done) => {
        const request = { ortb2Fragments: { bidder: {} } };
        getBidRequestDataStub.callsFake((req) => {
          Object.assign({}, req.ortb2Fragments.bidder.mockBidder);
          JSON.stringify(req.ortb2Fragments.bidder);
        });
        rtdModule.setBidRequestsData(() => {
          expect(Object.keys(request.ortb2Fragments.bidder)).to.eql([]);
          done();
        }, request);
      });

      it('is not created by assigning it to itself', (done) => {
        const request = { ortb2Fragments: { bidder: {} } };
        getBidRequestDataStub.callsFake((req) => {
          req.ortb2Fragments.bidder.mockBidder = req.ortb2Fragments.bidder.mockBidder || {};
        });
        rtdModule.setBidRequestsData(() => {
          expect(Object.keys(request.ortb2Fragments.bidder)).to.eql([]);
          done();
        }, request);
      });

      Object.entries({
        'another bidder': (fragments) => { fragments.bidder.other = fragments.bidder.mockBidder; },
        'another bidder through spread': (fragments) => { fragments.bidder.other = { ...fragments.bidder.mockBidder }; },
        'global': (fragments) => { fragments.global.user = fragments.bidder.mockBidder.user; },
      }).forEach(([t, copy]) => {
        it(`can be copied to ${t} without sharing data`, (done) => {
          const user = { foo: 'bar' };
          const request = { ortb2Fragments: { global: {}, bidder: { mockBidder: { user } } } };
          getBidRequestDataStub.callsFake((req) => copy(req.ortb2Fragments));
          rtdModule.setBidRequestsData(() => {
            const copied = request.ortb2Fragments.bidder.other?.user ?? request.ortb2Fragments.global.user;
            expect(copied).to.eql({ foo: 'bar' });
            expect(copied).to.not.equal(user);
            expect(() => structuredClone(request.ortb2Fragments)).to.not.throw();
            done();
          }, request);
        });
      });

      it('are kept when assigning ortb2Fragments.bidder without them', (done) => {
        const request = { ortb2Fragments: { bidder: { mockBidder: { site: { id: 1 } } } } };
        getBidRequestDataStub.callsFake((req) => {
          req.ortb2Fragments.bidder = { other: { site: { id: 2 } } };
        });
        rtdModule.setBidRequestsData(() => {
          expect(request.ortb2Fragments.bidder).to.eql({ mockBidder: { site: { id: 1 } }, other: { site: { id: 2 } } });
          done();
        }, request);
      });

      [
        ['an existing bidder', { mockBidder: { site: { id: 1 } } }],
        ['a missing bidder', {}],
      ].forEach(([t, bidder]) => {
        it(`keeps writes through views of ${t} held across a delete`, (done) => {
          const request = { ortb2Fragments: { bidder } };
          getBidRequestDataStub.callsFake((req) => {
            const held = req.ortb2Fragments.bidder.mockBidder;
            delete req.ortb2Fragments.bidder.mockBidder;
            const again = req.ortb2Fragments.bidder.mockBidder;
            held.site = { id: 2 };
            again.device = { w: 1 };
          });
          rtdModule.setBidRequestsData(() => {
            expect(request.ortb2Fragments.bidder).to.eql({ mockBidder: { site: { id: 2 }, device: { w: 1 } } });
            done();
          }, request);
        });
      });

      it('have their contents deleted, except for what the guard protects', (done) => {
        // ACTIVITY_ENRICH_UFPD is denied for these tests
        const request = {
          ortb2Fragments: {
            bidder: {
              mockBidder: { site: { id: 1 } },
              protectedBidder: { site: { id: 1 }, user: { data: ['b'] } }
            }
          }
        };
        getBidRequestDataStub.callsFake((req) => {
          delete req.ortb2Fragments.bidder.mockBidder;
          delete req.ortb2Fragments.bidder.protectedBidder;
        });
        rtdModule.setBidRequestsData(() => {
          expect(request.ortb2Fragments.bidder).to.eql({ mockBidder: {}, protectedBidder: { user: { data: ['b'] } } });
          done();
        }, request);
      });

      it('can be created by assigning ortb2Fragments.bidder', (done) => {
        const request = { ortb2Fragments: { bidder: {} } };
        getBidRequestDataStub.callsFake((req) => {
          req.ortb2Fragments.bidder = { mockBidder: { site: { ext: { data: { test: 1 } } } } };
        });
        rtdModule.setBidRequestsData(() => {
          expect(request.ortb2Fragments.bidder).to.eql({ mockBidder: { site: { ext: { data: { test: 1 } } } } });
          done();
        }, request);
      });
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
        expect(req.ortb2Fragments.bidder.bidderA.user.eids).to.not.exist;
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

    it('should place targeting on adUnits', function (done) {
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
          expect(isLiveView(provider[hook].args[0][0])).to.be.true;
          expect(provider[hook].args[0].map(coreObjectOf)).to.include.members([eventArg, providerConf]);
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
      tdlSandbox.stub(tdlControl, 'writeScopeFor').callsFake(rule.writeScopeFor);
      tdlSandbox.stub(tdlControl, 'keptScopeFor').callsFake(rule.keptScopeFor);
      tdlSandbox.stub(tdlControl, 'liveScopeFor').callsFake(rule.liveScopeFor);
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

    // A labeled element is seen in each event's first test, so from then on
    // each submodule is handed its own copy of a bid or a bidder request,
    // which nothing written to the payload later reaches, and its live view of
    // an auction, which leaves out whenever it is read what it may not have.
    const AUCTION_EVENTS = [EVENTS.AUCTION_INIT, EVENTS.AUCTION_END];
    describe('event hooks', () => {
      Object.entries(HOOKS).forEach(([event, hook]) => {
        const kept = !AUCTION_EVENTS.includes(event);
        it(`'${hook}' gives the paired submodule the labeled element and the unpaired one a view without it`, () => {
          const eid = plain('plain.example');
          const tagged = labeled('labeled.example');
          const args = { auctionId: 'a', ortb2: { user: { eids: [eid, tagged] } } };
          mockEmitEvent(event, args);
          expect(paired.seen[hook]).to.not.equal(args);
          expect(paired.seen[hook]).to.eql(args);
          expect(unpaired.seen[hook]).to.not.equal(args);
          expect(unpaired.seen[hook].ortb2.user.eids).to.eql([eid]);
          expect(unpaired.seen[hook].ortb2.user.eids[0]).to.not.equal(eid);
          expect(args.ortb2.user.eids).to.eql([eid, tagged]);
          if (!kept) {
            // A live view of core's payload, which leaves out a labeled element
            // written after the hand-off.
            expect(isLiveView(paired.seen[hook])).to.equal(true);
            expect(coreObjectOf(paired.seen[hook])).to.equal(args);
            expect(coreObjectOf(unpaired.seen[hook].ortb2.user.eids[0])).to.equal(eid);
            const later = labeled('later.example');
            args.ortb2.user.eids.push(later);
            expect(unpaired.seen[hook].ortb2.user.eids).to.eql([eid]);
            expect(paired.seen[hook].ortb2.user.eids).to.eql([eid, tagged, later]);
          }
        });

        it(`'${hook}' gives every submodule ${kept ? 'its own copy of' : 'its live view of'} the payload when nothing names terms`, () => {
          const args = { auctionId: 'a', ortb2: { user: { eids: [plain('plain.example')] } } };
          mockEmitEvent(event, args);
          expect(paired.seen[hook]).to.not.equal(args);
          expect(unpaired.seen[hook]).to.not.equal(args);
          expect(paired.seen[hook]).to.eql(args);
          expect(unpaired.seen[hook]).to.eql(args);
          if (!kept) {
            expect(coreObjectOf(paired.seen[hook])).to.equal(args);
            expect(coreObjectOf(unpaired.seen[hook])).to.equal(args);
          }
        });
      });

      it('takes back what an unpaired submodule writes to the parts it can see, and keeps the left out element', () => {
        const tagged = labeled('labeled.example');
        const args = {
          bids: [{ params: { placement: 1 } }],
          ortb2: { site: { page: 'p' }, user: { eids: [tagged] } },
        };
        unpaired.onBidRequestEvent = (view) => {
          view.bids[0].params.placement = 2; // same object as the real one
          view.ortb2.site.page = 'changed'; // same object as the real one
          view.ortb2.user.eids.push(plain('mine.example')); // a copy, merged back
          view.ortb2.user.keywords = 'k'; // a copy, merged back
          view.added = true; // a copy, merged back
        };
        mockEmitEvent(EVENTS.BID_REQUESTED, args);
        expect(args.bids[0].params.placement).to.equal(2);
        expect(args.ortb2.site.page).to.equal('changed');
        expect(args.ortb2.user.eids).to.eql([tagged, plain('mine.example')]);
        expect(args.ortb2.user.keywords).to.equal('k');
        expect(args.added).to.equal(true);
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
        // Once a label has been seen, each is a live view of core's auction.
        expect(coreObjectOf(auctions.paired)).to.equal(auction);
        expect(auctions.paired.adUnits[0].ortb2Imp.ext.data.segment).to.eql([seg]);
        expect(auctions.unpaired).to.not.equal(auction);
        expect(auctions.unpaired.adUnits[0].ortb2Imp.ext.data.segment).to.eql([]);
        expect(auction.adUnits[0].ortb2Imp.ext.data.segment).to.eql([seg]);
        expect(result).to.equal(adUnits);
        expect(auction.adUnits[0].adserverTargeting).to.eql({ paired: 'yes', unpaired: 'yes' });
      });

      it('gives each submodule its live view of the auction when nothing names terms, once a label has been seen', () => {
        const auction = { adUnitCodes: ['a1'], adUnits: [{ code: 'a1' }] };
        rtdModule.getAdUnitTargeting(auction);
        expect(isLiveView(auctions.paired)).to.equal(true);
        expect(coreObjectOf(auctions.paired)).to.equal(auction);
        expect(coreObjectOf(auctions.unpaired)).to.equal(auction);
        expect(auctions.unpaired).to.eql(auction);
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
      tdlSandbox.stub(tdlControl, 'keptScopeFor').callsFake(rule.keptScopeFor);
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

describe('Panxo enrichment at the RTD core release boundary', () => {
  let sandbox;
  let clock;
  let provider;
  let deliver;
  let previous;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    clock = sandbox.useFakeTimers();
    const wnd = { panxo_release: { connect: (_api, callback) => { deliver = callback; } } };
    sandbox.stub(utils, 'getWindowSelf').returns(wnd);
    sandbox.stub(utils, 'generateUUID').returns('release');
    sandbox.stub(activityRules, 'isActivityAllowed').returns(true);
    loadExternalScriptStub.callsFake(loadExternalScript);
    const registration = sandbox.stub(hook, 'submodule');
    panxo.main();
    provider = registration.lastCall.args[1];
    provider.init({ params: { siteId: 'a1b2c3d4e5f67890' } }, {});
    clock.tick(0);
    panxo.onImplLoaded();
    previous = rtdModule.subModules.splice(0);
  });

  afterEach(() => {
    provider.onDataDeletionRequest();
    rtdModule.subModules.splice(0, rtdModule.subModules.length, ...previous);
    sandbox.restore();
  });

  function start(preceding, panxoWait = false) {
    // A waiting preceding provider gives core a 100ms budget. It spends 20ms
    // synchronously before Panxo receives the request and the same timeout.
    let listener;
    rtdModule.init({ getConfig: (_key, callback) => { listener = callback; return () => {}; } });
    listener({ realTimeData: { auctionDelay: 100, dataProviders: [] } });
    rtdModule.subModules.push({ name: 'slow', config: { waitForIt: true }, getBidRequestData: preceding },
      { ...provider, config: { waitForIt: panxoWait } });
    const req = { ortb2Fragments: { global: {}, bidder: {} } };
    const released = sandbox.spy();
    rtdModule.setBidRequestsData(released, req);
    return { req, released };
  }

  it('never enriches at 110ms after core releases at 100ms, with a slower preceding provider', () => {
    const { req, released } = start(() => clock.tick(20));
    clock.tick(80);
    expect(released.calledOnce).to.be.true;
    // Deliver at 110ms, before the old Panxo-relative timer at 120ms.
    clock.tick(10);
    deliver({ type: 'signal', data: { site: { ai: true } } });
    expect(req.ortb2Fragments.global).to.deep.equal({});
    clock.tick(100);
    expect(released.calledOnce).to.be.true;
  });

  it('never enriches after early release when Panxo is not a waiting provider', () => {
    const { req, released } = start((_req, done) => { clock.tick(20); done(); });
    clock.tick(1);
    expect(released.calledOnce).to.be.true;
    deliver({ type: 'signal', data: { site: { ai: true } } });
    expect(req.ortb2Fragments.global).to.deep.equal({});
  });

  it('does not write asynchronously when an older core supplies no lifecycle state', () => {
    const req = { ortb2Fragments: { global: {}, bidder: {} } };
    const done = sandbox.spy();
    provider.getBidRequestData(req, done, {}, {}, 100);
    deliver({ type: 'signal', data: { site: { ai: true } } });
    expect(done.calledOnce).to.be.true;
    expect(req.ortb2Fragments.global).to.deep.equal({});
    const cached = { ortb2Fragments: { global: {}, bidder: {} } };
    provider.getBidRequestData(cached, sandbox.spy(), {}, {}, 100);
    expect(cached.ortb2Fragments.global.site.ext.data.panxo).to.deep.equal({ ai: true });
  });

  it('still enriches while the same core auction is waiting', () => {
    const { req, released } = start(() => clock.tick(20), true);
    clock.tick(50);
    deliver({ type: 'signal', data: { site: { ai: true } } });
    expect(released.notCalled).to.be.true;
    expect(req.ortb2Fragments.global.site.ext.data.panxo).to.deep.equal({ ai: true });
  });
});
