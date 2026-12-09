/* eslint prebid/validate-imports: 0 */

import { tdlScope } from '../../src/tdlScope.js';
import { MODULE_TYPE_PREBID } from '../../src/activities/modules.js';
import { getBufferedTTL, getEffectiveMinBidCacheTTL } from '../../src/bidTTL.js';
import { isBidUsable } from '../../src/targeting/filters.js';
import { getGlobalVarName, shouldDefineGlobal } from '../../src/buildOptions.js';
import { install } from './devtoolsMcp.ts';

export type { ToolDefinition, ToolGroup, DevToolsHandlers, RegisteredInstance, DevToolsDeps } from './devtoolsMcp.ts';
export { makeDevTools, getPrebidDevTools, installPrebidDevTools } from './devtoolsMcp.ts';

// The tools answer callers outside Prebid.js, so they read this module's own
// version of the auctions, events and configuration.
const reads = tdlScope(MODULE_TYPE_PREBID, 'devtoolsMcp');

install({
  auctionManager: reads.auctionManager,
  getGlobal: () => reads.pbjs,
  getBufferedTTL,
  getEffectiveMinBidCacheTTL,
  isBidUsable,
  getGlobalVarName,
  shouldDefineGlobal,
});
