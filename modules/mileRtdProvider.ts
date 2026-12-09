/**
 * Thin Mile RTD client.
 * Pulls pre-hashed targeting values from runtime global and merges them into
 * ad unit adserver targeting.
 */
import { submodule } from '../src/hook.js';
import { loadExternalScript } from '../src/adloader.js';
import { MODULE_TYPE_RTD } from '../src/activities/modules.js';
import { logError, logInfo } from '../src/utils.js';
import type { Bid } from '../src/bidfactory.ts';
import type { AllConsentData } from '../src/consentHandler.ts';
import type { RTDProviderConfig, RtdProviderSpec } from './rtdModule/spec.ts';
import { tdlScope } from '../src/tdlScope.js';
import { auctionManager } from '../src/auctionManager.js';

type ModuleParams = {
  runtimeScriptUrl?: string;
  runtimeGlobalName?: string;
};

declare module './rtdModule/spec' {
  interface ProviderConfig {
    mile: {
      params?: ModuleParams;
    };
  }
}

type TargetingValue = string | number | boolean | Array<string | number | boolean>;
type TargetingByAdUnit = Record<string, TargetingValue>;
type RuntimeContext = {
  mode: 'auctionInit' | 'bidResponse';
  bidResponse?: Bid;
};

type AuctionSnapshot = {
  adUnitCodes: string[];
  [key: string]: unknown;
};

type AuctionDetails = AuctionSnapshot & {
  adUnits: unknown[];
  bidderRequests: unknown[];
  bidsReceived: unknown[];
};

type AuctionLike = {
  getAdUnitCodes?: () => string[];
  getAdUnits?: () => unknown[];
  getBidRequests?: () => unknown[];
  getBidsReceived?: () => unknown[];
};

type AdUnitLike = {
  code?: string;
  adUnitId?: string;
  ortb2Imp?: {
    ext?: {
      gpid?: string;
      data?: {
        pbadslot?: string;
      };
    };
  };
  adserverTargeting?: Record<string, TargetingValue>;
};

type MileRuntimeEngine = {
  getMileTargetingByAdUnit: (
    auctionSnapshot: AuctionSnapshot,
    context: RuntimeContext
  ) => TargetingByAdUnit | null | Promise<TargetingByAdUnit | null>;
};

type ExtractAuctionSnapshot = (auctionDetails: AuctionDetails) => AuctionSnapshot;

type MileRuntimeUtils = {
  extractAuctionSnapshot?: ExtractAuctionSnapshot;
};
type MileRtdProviderSpec = RtdProviderSpec<'mile'> & {
  onAuctionInitEvent?: (auctionDetails: Partial<AuctionDetails>) => void;
  onBidResponseEvent?: (
    bidResponse: Partial<Bid>,
    config: RTDProviderConfig<'mile'>,
    userConsent: AllConsentData
  ) => void;
};

const MODULE_NAME = 'realTimeData';
const SUBMODULE_NAME = 'mile';
// Reads of the shared request data, in this submodule's own version.
const reads = tdlScope(MODULE_TYPE_RTD, SUBMODULE_NAME);
const TARGETING_KEY = 'mile_rtd';
const LOG_PREFIX = '[mileRtdProvider]';
const DEFAULT_ENGINE_GLOBAL = 'mileRtdRuntime';

let moduleParams: ModuleParams = {};
// The targeting each auction's ad units get, by auction ID and ad unit code.
// The RTD module writes it onto the auction's own ad units at auction end,
// through getTargetingData. The ad units this submodule reads can be copies
// where they hold data it may not have, so a write to them can miss the
// auction.
const targetingByAuction = new Map<string, Record<string, Record<string, TargetingValue>>>();
// The auctions whose targeting the RTD module has already taken. Targeting for
// one of them that arrives later is written onto its ad units here.
const endedAuctions = new Set<string>();
reads.auctionManager.onExpiry((auction: { getAuctionId?: () => string }) => {
  const auctionId = auction?.getAuctionId?.();
  if (auctionId != null) {
    endedAuctions.delete(auctionId);
    targetingByAuction.delete(auctionId);
  }
});
let engineLoadPromise: Promise<boolean> | null = null;

function isRuntimeEngine(value: unknown): value is MileRuntimeEngine {
  return !!value && typeof (value as MileRuntimeEngine).getMileTargetingByAdUnit === 'function';
}

function getRuntimeEngine(): MileRuntimeEngine | null {
  const globalName = moduleParams.runtimeGlobalName || DEFAULT_ENGINE_GLOBAL;
  const runtimeEngine = (window as unknown as Record<string, unknown>)?.[globalName];
  return isRuntimeEngine(runtimeEngine) ? runtimeEngine : null;
}

export function loadRuntimeScript(): Promise<boolean> {
  if (engineLoadPromise) return engineLoadPromise;
  const runtimeScriptUrl = moduleParams.runtimeScriptUrl;
  if (!runtimeScriptUrl) return Promise.resolve(false);

  engineLoadPromise = new Promise<boolean>((resolve) => {
    loadExternalScript(runtimeScriptUrl, MODULE_TYPE_RTD, SUBMODULE_NAME, () => {
      logInfo(LOG_PREFIX, 'runtime script loaded', runtimeScriptUrl);
      resolve(true);
    }, undefined, undefined);
  }).catch((error: unknown) => {
    logError(LOG_PREFIX, 'unable to load runtime script', error);
    engineLoadPromise = null;
    return false;
  });
  return engineLoadPromise;
}

export function getTargetingFromRuntime(
  auctionSnapshot: AuctionSnapshot,
  context: RuntimeContext = { mode: 'auctionInit' }
): Promise<TargetingByAdUnit | null> {
  const runtimeEngine = getRuntimeEngine();
  if (!runtimeEngine) {
    logInfo(LOG_PREFIX, 'runtime engine missing getMileTargetingByAdUnit()');
    return Promise.resolve(null);
  }
  try {
    return Promise.resolve(runtimeEngine.getMileTargetingByAdUnit(auctionSnapshot, context));
  } catch (error: unknown) {
    logError(LOG_PREFIX, 'runtime engine failed while computing targeting', error);
    return Promise.resolve(null);
  }
}

function getAdUnitTargetingValue(adUnit: AdUnitLike, targetingByAdUnit: TargetingByAdUnit): TargetingValue | null {
  const targetingIdentifiers = [
    adUnit.code,
    adUnit.ortb2Imp?.ext?.gpid,
    adUnit.ortb2Imp?.ext?.data?.pbadslot,
  ];

  for (const identifier of targetingIdentifiers) {
    if (identifier != null && targetingByAdUnit[identifier] != null) {
      return targetingByAdUnit[identifier];
    }
  }

  return null;
}

export function setAdUnitTargeting(
  targetingByAdUnit: TargetingByAdUnit,
  adUnits: AdUnitLike[] = []
): boolean {
  if (!adUnits.length) {
    logInfo(LOG_PREFIX, 'auction ad units are unavailable, skipping adserver targeting');
    return false;
  }

  let appliedTargeting = false;
  adUnits.forEach((adUnit) => {
    const targetingValue = getAdUnitTargetingValue(adUnit, targetingByAdUnit);
    if (targetingValue == null) return;

    adUnit.adserverTargeting = Object.assign(adUnit.adserverTargeting || {}, {
      [TARGETING_KEY]: targetingValue,
    });
    appliedTargeting = true;
  });

  return appliedTargeting;
}

// The details of the auction the query finds, read in this submodule's version.
function buildAuctionDetailsFromAuction(query: { auctionId?: string }): AuctionDetails {
  const auction: AuctionLike | undefined = reads.auctionManager.index.getAuction(query);
  return {
    adUnitCodes: auction?.getAdUnitCodes?.() || [],
    adUnits: auction?.getAdUnits?.() || [],
    bidderRequests: auction?.getBidRequests?.() || [],
    bidsReceived: auction?.getBidsReceived?.() || [],
  };
}

function extractAuctionSnapshot(auctionDetails: AuctionDetails): AuctionSnapshot {
  const extractSnapshot = ((window as unknown as { mileRtdRuntimeUtils?: MileRuntimeUtils }).mileRtdRuntimeUtils)?.extractAuctionSnapshot;
  if (typeof extractSnapshot === 'function') {
    return extractSnapshot(auctionDetails);
  }
  return { adUnitCodes: auctionDetails.adUnitCodes || [] };
}

function keepTargeting(
  auctionId: string | undefined,
  targetingByAdUnit: TargetingByAdUnit,
  adUnits: AdUnitLike[]
): void {
  if (auctionId == null) return;
  const kept = targetingByAuction.get(auctionId) || {};
  adUnits.forEach((adUnit) => {
    const targetingValue = getAdUnitTargetingValue(adUnit, targetingByAdUnit);
    if (adUnit.code != null && targetingValue != null) {
      kept[adUnit.code] = { [TARGETING_KEY]: targetingValue };
    }
  });
  targetingByAuction.set(auctionId, kept);
}

// Writes targeting that arrives after the auction has ended onto the
// auction's own ad units, which the targeting module reads when the page sets
// targeting. The ad units this submodule reads can be copies, so each is found
// by its ID. Only this submodule's own targeting is written, and nothing read
// from core's ad unit is used or sent.
function writeLateTargeting(targetingByAdUnit: TargetingByAdUnit, adUnits: AdUnitLike[]): void {
  adUnits.forEach((adUnit) => {
    const targetingValue = getAdUnitTargetingValue(adUnit, targetingByAdUnit);
    if (targetingValue == null || adUnit.adUnitId == null) return;
    const held: AdUnitLike | undefined = auctionManager.index.getAdUnit({ adUnitId: adUnit.adUnitId });
    if (held != null && held !== adUnit) {
      held.adserverTargeting = Object.assign(held.adserverTargeting || {}, { [TARGETING_KEY]: targetingValue });
    }
  });
}

function applyRuntimeTargeting(
  auctionSnapshot: AuctionSnapshot,
  context: RuntimeContext,
  adUnits: AdUnitLike[] = [],
  auctionId?: string
): Promise<void> {
  return getTargetingFromRuntime(auctionSnapshot, context).then((targetingByAdUnit) => {
    if (targetingByAdUnit && Object.keys(targetingByAdUnit).length > 0) {
      setAdUnitTargeting(targetingByAdUnit, adUnits);
      if (auctionId != null && endedAuctions.has(auctionId)) {
        writeLateTargeting(targetingByAdUnit, adUnits);
      } else {
        keepTargeting(auctionId, targetingByAdUnit, adUnits);
      }
    }
  });
}

/**
 * The targeting kept for the auction's ad units, which the RTD module writes
 * onto the auction's own ad units.
 */
export function getTargetingData(
  adUnitCodes: string[],
  _config?: unknown,
  _userConsent?: unknown,
  auction?: { auctionId?: string }
): Record<string, Record<string, TargetingValue>> {
  const auctionId = auction?.auctionId;
  const kept = (auctionId != null && targetingByAuction.get(auctionId)) || {};
  if (auctionId != null) {
    targetingByAuction.delete(auctionId);
    endedAuctions.add(auctionId);
  }
  const targeting: Record<string, Record<string, TargetingValue>> = {};
  (adUnitCodes || []).forEach((code) => {
    if (kept[code]) targeting[code] = kept[code];
  });
  return targeting;
}

export function onAuctionInitEvent(auctionDetails: Partial<AuctionDetails> & { auctionId?: string } = {}): void {
  const auctionId = auctionDetails.adUnitCodes?.length
    ? auctionDetails.auctionId
    : reads.auctionManager.getLastAuctionId();
  const snapshotDetails = auctionDetails.adUnitCodes?.length
    ? (auctionDetails as AuctionDetails)
    : buildAuctionDetailsFromAuction({ auctionId });
  if (!snapshotDetails.adUnitCodes?.length) return;
  const auctionSnapshot = extractAuctionSnapshot(snapshotDetails);
  applyRuntimeTargeting(auctionSnapshot, { mode: 'auctionInit' }, snapshotDetails.adUnits as AdUnitLike[], auctionId);
}

export function onBidResponseEvent(
  bidResponse: Partial<Bid>,
  _config: RTDProviderConfig<'mile'>,
  _userConsent: AllConsentData,
  auctionDetailsOverride?: Partial<AuctionDetails>
): void {
  const adUnitCode = bidResponse?.adUnitCode;
  if (!adUnitCode) return;
  const auctionDetails = auctionDetailsOverride || buildAuctionDetailsFromAuction(bidResponse);
  const auctionSnapshot = extractAuctionSnapshot(auctionDetails as AuctionDetails);
  if (!auctionSnapshot.adUnitCodes?.includes(adUnitCode)) {
    auctionSnapshot.adUnitCodes = [...(auctionSnapshot.adUnitCodes || []), adUnitCode];
  }
  applyRuntimeTargeting(
    auctionSnapshot,
    { mode: 'bidResponse', bidResponse: bidResponse as Bid },
    auctionDetails.adUnits as AdUnitLike[],
    bidResponse.auctionId
  );
}

export function init(moduleConfig: RTDProviderConfig<'mile'>): boolean {
  moduleParams = moduleConfig?.params || {};
  if (moduleParams.runtimeScriptUrl) {
    loadRuntimeScript();
  } else {
    logInfo(LOG_PREFIX, 'runtimeScriptUrl not provided; runtime script will not load');
  }
  return true;
}

export const mileRtdSubmodule: MileRtdProviderSpec = {
  name: SUBMODULE_NAME,
  init,
  onAuctionInitEvent,
  getTargetingData,
  onBidResponseEvent: (bidResponse, config, userConsent) => onBidResponseEvent(bidResponse, config, userConsent),
};

export const __testing__ = {
  setModuleParams(params?: ModuleParams): void {
    moduleParams = params || {};
    engineLoadPromise = null;
  },
};

submodule(MODULE_NAME, mileRtdSubmodule);
