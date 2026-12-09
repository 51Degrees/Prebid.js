// A bidder that reads shared request data only through src/tdlScope.js.
// Linted by noUnscopedReads_spec.mjs as modules/scopedBidAdapter.js.
import { tdlScope } from '../src/tdlScope.js';
import { MODULE_TYPE_BIDDER } from '../src/activities/modules.js';

const BIDDER_CODE = 'scoped';
const scope = tdlScope(MODULE_TYPE_BIDDER, BIDDER_CODE);

export function buildRequest(bid) {
  const device = scope.config.getConfig('device');
  const everyConfig = scope.config.getBidderConfig();
  const ids = scope.pbjs.getUserIdsAsEids();
  const adUnits = scope.pbjs.adUnits;
  const auction = scope.auctionManager.index.getAuction(bid);
  const fpd = auction.getFPD();
  const requests = auction.getBidRequests();
  const winners = scope.targeting.getWinningBids();
  scope.events.on('bidWon', () => {});
  return { device, everyConfig, ids, adUnits, fpd, requests, winners };
}
