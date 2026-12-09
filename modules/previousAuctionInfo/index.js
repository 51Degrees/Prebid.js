import { EVENTS } from '../../src/constants.js';
import { config } from '../../src/config.js';
import * as events from '../../src/events.js';
import { deepSetValue } from '../../src/utils.js';
import { startAuction } from '../../src/prebid.js';
import { tdlScope } from '../../src/tdlScope.js';
import { MODULE_TYPE_BIDDER, MODULE_TYPE_PREBID } from '../../src/activities/modules.js';
export const CONFIG_NS = 'previousAuctionInfo';
// Its own reads, of the winning bids it marks as rendered.
const reads = tdlScope(MODULE_TYPE_PREBID, CONFIG_NS);
// Each bidder's reads. What a bidder is sent about an auction is made from
// that bidder's own version of the auction.
const bidderReads = new Map();
function readsOf(bidder) {
  if (!bidderReads.has(bidder)) {
    bidderReads.set(bidder, tdlScope(MODULE_TYPE_BIDDER, bidder));
  }
  return bidderReads.get(bidder);
}
export let previousAuctionInfoEnabled = false;
let enabledBidders = [];
let maxQueueLength = 10;
let handlersAttached = false;

export let auctionState = {};

export function resetPreviousAuctionInfo() {
  previousAuctionInfoEnabled = false;
  enabledBidders = [];
  auctionState = {};
  deinitHandlers();
}

function initPreviousAuctionInfo() {
  config.getConfig('previousAuctionInfo', ({ [CONFIG_NS]: config = {} }) => {
    if (!config?.enabled) {
      resetPreviousAuctionInfo();
      return;
    }

    if (config?.bidders) { enabledBidders = config.bidders; }
    if (config?.maxQueueLength) { maxQueueLength = config.maxQueueLength; }

    previousAuctionInfoEnabled = true;
    initHandlers();
  });
}

export const initHandlers = () => {
  if (!handlersAttached) {
    events.on(EVENTS.AUCTION_END, onAuctionEndHandler);
    reads.events.on(EVENTS.BID_WON, onBidWonHandler);
    startAuction.before(startAuctionHook);
    handlersAttached = true;
  }
};

const deinitHandlers = () => {
  if (handlersAttached) {
    events.off(EVENTS.AUCTION_END, onAuctionEndHandler);
    reads.events.off(EVENTS.BID_WON, onBidWonHandler);
    startAuction.getHooks({ hook: startAuctionHook }).remove();
    handlersAttached = false;
  }
};

/**
 * Keeps, for each enabled bidder in the auction, what that bidder is later
 * sent about it, read from the bidder's own version of the auction. The
 * versions of one auction end share one pass over it.
 */
export const onAuctionEndHandler = (auctionDetails) => {
  try {
    const bidders = (auctionDetails?.bidderRequests || [])
      .map(bidderRequest => bidderRequest?.bidderCode)
      .filter((bidder, i, all) => bidder != null && all.indexOf(bidder) === i)
      .filter(bidder => enabledBidders.length === 0 || enabledBidders.includes(bidder));
    bidders.forEach(bidder => {
      const version = readsOf(bidder).versionOf(auctionDetails);
      if (version !== undefined) {
        keepForBidder(bidder, version);
      }
    });
  } catch (error) {}
};

// Adds one bidder's entries for an auction to its queue, from the bidder's
// version of the auction.
function keepForBidder(bidderCode, auctionDetails) {
  const receivedBidsMap = {};
  const rejectedBidsMap = {};
  const highestBidsByAdUnitCode = {};

  if (auctionDetails.bidsReceived?.length) {
    auctionDetails.bidsReceived.forEach((bid) => {
      receivedBidsMap[bid.requestId] = bid;
      if (!highestBidsByAdUnitCode[bid.adUnitCode] || bid.cpm > highestBidsByAdUnitCode[bid.adUnitCode].cpm) {
        highestBidsByAdUnitCode[bid.adUnitCode] = bid;
      }
    });
  }

  if (auctionDetails.bidsRejected?.length) {
    auctionDetails.bidsRejected.forEach(bidRejected => {
      rejectedBidsMap[bidRejected.requestId] = bidRejected;
    });
  }

  (auctionDetails.bidderRequests || [])
    .filter(bidderRequest => bidderRequest?.bidderCode === bidderCode)
    .forEach(bidderRequest => {
      auctionState[bidderCode] = auctionState[bidderCode] || [];

      bidderRequest.bids.forEach(bid => {
        const previousAuctionInfoPayload = {
          bidderRequestId: bidderRequest.bidderRequestId,
          bidId: bid.bidId,
          rendered: 0,
          source: 'pbjs',
          adUnitCode: bid.adUnitCode,
          highestBidCpm: highestBidsByAdUnitCode[bid.adUnitCode]?.cpm || null,
          highestBidCurrency: highestBidsByAdUnitCode[bid.adUnitCode]?.currency || null,
          bidderCpm: receivedBidsMap[bid.bidId]?.cpm || null,
          bidderOriginalCpm: receivedBidsMap[bid.bidId]?.originalCpm || null,
          bidderCurrency: receivedBidsMap[bid.bidId]?.currency || null,
          bidderOriginalCurrency: receivedBidsMap[bid.bidId]?.originalCurrency || null,
          rejectionReason: rejectedBidsMap[bid.bidId]?.rejectionReason || null,
          timestamp: auctionDetails.timestamp,
          transactionId: bid.transactionId, // this field gets removed before injecting previous auction info into the bid stream
        };

        if (auctionState[bidderCode].length >= maxQueueLength) {
          auctionState[bidderCode].shift();
        }

        auctionState[bidderCode].push(previousAuctionInfoPayload);
      });
    });
}

export const onBidWonHandler = (winningBid) => {
  const winningTid = winningBid.transactionId;

  Object.values(auctionState).flat().forEach(prevAuctPayload => {
    if (prevAuctPayload.transactionId === winningTid) {
      prevAuctPayload.rendered = 1;
    }
  });
};

export function startAuctionHook(next, req) {
  const bidders = enabledBidders.length ? enabledBidders : Object.keys(auctionState);
  bidders
    .filter(bidder => auctionState[bidder]?.length)
    .forEach(bidder => {
      auctionState[bidder].forEach(payload => { delete payload.transactionId; });
      deepSetValue(req.ortb2Fragments, `bidder.${bidder}.ext.prebid.previousauctioninfo`, auctionState[bidder]);
      delete auctionState[bidder];
    });
  next.call(this, req);
}

initPreviousAuctionInfo();
