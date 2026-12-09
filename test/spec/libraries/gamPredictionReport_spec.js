import { expect } from 'chai';
import sinon from 'sinon';
import * as events from 'src/events.js';
import * as utils from 'src/utils.js';
import { gamPredictionReport } from '../../../libraries/intentIqUtils/gamPredictionReport.js';
import 'src/prebid.js';
import { tdlScope } from 'src/tdlScope.js';
import { tdlControl, tdlControlFactory } from 'src/tdlControl.js';
import { MODULE_TYPE_ANALYTICS } from 'src/activities/modules.js';

describe('gamPredictionReport', function () {
  let getEventsStub;
  let logErrorStub;

  beforeEach(() => {
    getEventsStub = sinon.stub(events, 'getEvents').returns([]);
    logErrorStub = sinon.stub(utils, 'logError');
  });

  afterEach(() => {
    getEventsStub.restore();
    logErrorStub.restore();
  });

  function runWithSlot(slot, sendData, reads = events) {
    let handler;
    const gamObjectReference = {
      cmd: [],
      pubads: () => ({
        addEventListener: (eventName, callback) => {
          handler = callback;
        }
      })
    };

    gamPredictionReport(gamObjectReference, sendData, reads);
    gamObjectReference.cmd.forEach((fn) => fn());
    handler({ isEmpty: false, slot });
  }

  it('reads the event history through the reads the caller gives it', () => {
    const reads = { getEvents: sinon.stub().returns([]) };
    let handler;
    const gamObjectReference = {
      cmd: [],
      pubads: () => ({ addEventListener: (eventName, callback) => { handler = callback; } })
    };
    gamPredictionReport(gamObjectReference, sinon.spy(), reads);
    gamObjectReference.cmd.forEach((fn) => fn());
    handler({
      isEmpty: false,
      slot: {
        getSlotElementId: () => 'slot',
        getAdUnitPath: () => '/1/slot',
        getConfig: () => ({ targeting: {} }),
        getTargetingMap: () => ({}),
        getTargetingKeys: () => [],
        getTargeting: () => [],
      }
    });
    sinon.assert.called(reads.getEvents);
    sinon.assert.notCalled(getEventsStub);
  });

  it('reads the auction end events in the version of the caller', () => {
    const TERMS = 'https://terms.example/gam/1.txt';
    const rule = tdlControlFactory({
      dictionary: { [TERMS]: { 'publisher.example': ['analytics:paired'] } },
      pageDomain: () => 'www.publisher.example',
      deny: () => ({}),
      hostsForBidder: () => [],
    });
    const viewFor = sinon.stub(tdlControl, 'versionFor').callsFake(rule.versionFor);
    const bid = { bidder: 'test', adUnitCode: 'div-9', cpm: 1, currency: 'USD', ext: { tdl: [TERMS] } };
    getEventsStub.returns([{
      eventType: 'auctionEnd',
      args: { auctionId: 'auction', adUnitCodes: ['div-9'], bidsReceived: [bid] }
    }]);
    const slot = {
      getConfig: sinon.stub().withArgs('targeting').returns({ targeting: { hb_bidder: ['test'] } }),
      getSlotElementId: () => 'div-9',
      getAdUnitPath: () => '/9'
    };
    const paired = sinon.spy();
    const unpaired = sinon.spy();
    try {
      runWithSlot(slot, paired, tdlScope(MODULE_TYPE_ANALYTICS, 'paired').pbjs);
      runWithSlot(slot, unpaired, tdlScope(MODULE_TYPE_ANALYTICS, 'unpaired').pbjs);
    } finally {
      viewFor.restore();
    }
    expect(paired.firstCall.args[0].cpm).to.equal(1.01);
    expect(unpaired.firstCall.args[0]).to.not.have.property('cpm');
    expect(bid.ext.tdl).to.eql([TERMS]);
  });

  it('reads targeting from slot.getConfig targeting wrapper', () => {
    const sendData = sinon.spy();
    const slot = {
      getConfig: sinon.stub().withArgs('targeting').returns({ targeting: { hb_bidder: ['test'] } }),
      getTargetingKeys: sinon.stub().throws(new Error('deprecated')),
      getTargeting: sinon.stub().throws(new Error('deprecated')),
      getSlotElementId: () => 'div-1',
      getAdUnitPath: () => '/123'
    };

    runWithSlot(slot, sendData);

    expect(sendData.calledOnce).to.equal(true);
    expect(sendData.firstCall.args[0].bidderCode).to.equal('test');
  });

  it('reads targeting from legacy slot.getTargeting APIs when getConfig is missing', () => {
    const sendData = sinon.spy();
    const slot = {
      getTargetingKeys: sinon.stub().returns(['hb_bidder']),
      getTargeting: sinon.stub().withArgs('hb_bidder').returns(['legacy']),
      getSlotElementId: () => 'div-3',
      getAdUnitPath: () => '/789'
    };

    runWithSlot(slot, sendData);

    expect(sendData.calledOnce).to.equal(true);
    expect(sendData.firstCall.args[0].bidderCode).to.equal('legacy');
    expect(slot.getTargetingKeys.calledOnce).to.equal(true);
    expect(slot.getTargeting.calledOnce).to.equal(true);
  });

  it('logs and recovers when legacy targeting APIs throw', () => {
    const sendData = sinon.spy();
    const slot = {
      getTargetingKeys: sinon.stub().throws(new Error('legacy broken')),
      getTargeting: sinon.stub(),
      getSlotElementId: () => 'div-5',
      getAdUnitPath: () => '/202'
    };

    runWithSlot(slot, sendData);

    expect(sendData.calledOnce).to.equal(true);
    expect(sendData.firstCall.args[0].bidderCode).to.equal(null);
    expect(logErrorStub.called).to.equal(true);
    expect(logErrorStub.firstCall.args[0]).to.match(/Failed to get slot targeting/);
  });
});
