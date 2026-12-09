const path = require('path');

/**
 * prebid/no-unscoped-reads
 *
 * Stops code in modules/ and libraries/ from reading Prebid.js shared request
 * data through accessors that answer every module the same, unfiltered data.
 * A module that sends request data out of Prebid.js, to a server or to code
 * outside the bundle, is a receiver under the TDL rule. It gets request data
 * from a hand-off, or from src/tdlScope.js, which answers its own receiver's
 * version.
 */

const ROOT = path.resolve(__dirname, '../..');

// Files the rule looks at, relative to the repository root.
const CHECKED_FOLDERS = ['modules/', 'libraries/'];

// Files and folders that may read unscoped state, relative to the repository
// root. Each one is a hand-off that gives receivers their own view, or code
// that builds, prices, filters or checks the request inside the page and sends
// none of it out of Prebid.js. The rule still reports, in these files, imports
// from src/tdlControl.js and src/tdlScope.js, re-exports, and exports that
// hand unscoped state or what it reads to other files, because receivers
// import some of these files.
const EXCEPTIONS = [
  // Hand-offs. They read the shared data to give each receiver its own view.
  {
    path: 'modules/rtdModule/',
    why: 'hands auctions and events to each RTD submodule through its view'
  },
  // Code that keeps what it reads inside the page.
  {
    path: 'libraries/consentManagement/',
    why: 'waits for consent before the auction and reads only the CMP'
  },
  {
    path: 'modules/consentManagementTcf.ts',
    why: 'waits for consent before the auction and reads only the CMP'
  },
  {
    path: 'modules/consentManagementGpp.ts',
    why: 'waits for consent before the auction and reads only the CMP'
  },
  {
    path: 'modules/consentManagementUsp.ts',
    why: 'waits for consent before the auction and reads only the CMP'
  },
  {
    path: 'modules/s2sTesting.js',
    why: 'splits bidders between the page and Prebid Server, through hooks'
  },
  {
    path: 'modules/sizeMapping.js',
    why: 'filters the ad units by the page labels, through a hook'
  },
  {
    path: 'modules/storageControl.ts',
    why: 'adds storage disclosures through a hook and reads no request data'
  },
  {
    path: 'modules/currency.ts',
    why: 'converts bid prices, and fetches only the rates file'
  },
  {
    path: 'modules/priceFloors.ts',
    why: 'sets and enforces floors, and fetches only the floors file'
  },
  {
    path: 'modules/multibid/',
    why: 'limits how many bids each bidder may return to an auction'
  },
  {
    path: 'modules/sizeMappingV2.js',
    why: 'checks and filters the ad units the page sets up'
  },
  {
    path: 'modules/bidResponseFilter/',
    why: 'rejects bids against the ad unit they answer'
  },
  {
    path: 'modules/dchain.ts',
    why: 'checks the demand chain on each bid as it arrives'
  },
  {
    path: 'modules/dsaControl.js',
    why: 'rejects bids that do not meet the DSA terms of their auction'
  },
  {
    path: 'modules/rules/',
    why: 'applies the publisher rules, and fetches only the rules file'
  },
  {
    path: 'modules/adChoices.ts',
    why: 'adds the AdChoices setting, and asks the page only for preferences'
  },
  {
    path: 'modules/dataControllerModule/',
    why: 'removes data from the request before the auction starts'
  },
  {
    path: 'modules/schain.ts',
    why: 'writes each bidder its own supply chain from the bidder configs'
  },
  {
    path: 'modules/tcfControl.ts',
    why: 'enforces TCF consent and reports it as a core event'
  },
  {
    path: 'modules/_moduleMetadata.js',
    why: 'describes the installed adapters for activity controls'
  },
  {
    path: 'modules/bidViewability.js',
    why: 'finds the viewed bid and hands its bidder the bidder\'s version'
  },
  {
    path: 'modules/bidViewabilityIO.js',
    why: 'finds the viewed bid and hands its bidder the bidder\'s version'
  },
  {
    path: 'modules/instreamTracking.js',
    why: 'marks instream bids won inside the page when their media plays'
  },
  {
    path: 'libraries/weakStore/',
    why: 'keeps data for each auction for core modules, keyed by auction'
  },
  {
    path: 'libraries/boundingClientRect/',
    why: 'clears its element size cache when an auction starts'
  },
  {
    path: 'libraries/percentInView/',
    why: 'clears and warms its viewability cache around an auction'
  },
  {
    path: 'modules/debugging/',
    why: 'developer tool that mocks bids inside the page'
  }
];

// Single lines that may read unscoped state, in files the rule otherwise
// checks in full. Each names its file, relative to the repository root, and
// the line's text without its indent, and covers every report that starts on
// that line. Each line is a hand-off that gives receivers their own version,
// or a read whose result is never sent out of Prebid.js. A build-logic test
// checks that each line is found exactly once in its file, so a line that is
// changed or moved out of its file is listed again or removed.
const LINE_EXCEPTIONS = [
  {
    path: 'libraries/vastTrackers/vastTrackers.js',
    line: 'updateVast.before(addTrackersToResponse);',
    why: 'hand-off: gives each tracker the bid in its own module\'s version'
  },
  {
    path: 'modules/gptPreAuction.ts',
    line: 'getHook(\'targetingDone\').after(setPpsConfigFromTargetingSet);',
    why: 'receiver: reads the targeting it is handed in its own version'
  },
  {
    path: 'modules/magniteAnalyticsAdapter.js',
    line: 'getHook(\'callPrebidCache\').before(callPrebidCacheHook);',
    why: 'receiver: reads the bid response it is handed in its own version'
  },
  {
    path: 'modules/nativeRendering.js',
    line: 'getRenderingData.before(getRenderingDataHook);',
    why: 'receiver: reads the bid in its bidder\'s version'
  },
  {
    path: 'modules/raveltechRtdProvider.js',
    line: 'getHook(\'processBidderRequests\').before(getBidderRequestsHook(config));',
    why: 'receiver: sends its endpoint only its own version of the bid requests'
  },
  {
    path: 'modules/videoModule/index.ts',
    line: 'doRender.before(videoRenderHook);',
    why: 'receiver: hands the player its own version of the bid'
  },
  {
    path: 'modules/previousAuctionInfo/index.js',
    line: 'events.on(EVENTS.AUCTION_END, onAuctionEndHandler);',
    why: 'hand-off: keeps each bidder\'s queue from that bidder\'s version'
  },
  {
    path: 'modules/encypherRtdProvider.ts',
    line: 'startAuction.before(isolateBeforeRtd, 21);',
    why: 'copies the ad unit list in the page and sends nothing out'
  },
  {
    path: 'modules/encypherRtdProvider.ts',
    line: 'startAuction.before(closeAuctionOwnership, 19);',
    why: 'forgets the copied ad unit list and sends nothing out'
  },
  {
    path: 'modules/fpdModule/index.js',
    line: 'getHook(\'startAuction\').before(startAuctionHook, 10);',
    why: 'validates first party data in the page and sends nothing out'
  },
  {
    path: 'modules/gptPreAuction.ts',
    line: 'getHook(\'makeBidRequests\').before(makeBidRequestsHook);',
    why: 'writes the GPID onto the ad units and sends nothing out'
  },
  {
    path: 'modules/nativeRendering.js',
    line: 'getCreativeDefaultRendererSource.before(getRendererSourceHook);',
    why: 'answers the native renderer\'s own script and reads no request data'
  },
  {
    path: 'modules/previousAuctionInfo/index.js',
    line: 'startAuction.before(startAuctionHook);',
    why: 'writes each bidder\'s queue into its own fragment and reads nothing'
  },
  {
    path: 'modules/userId/index.ts',
    line: 'events.on(EVENTS.AUCTION_END, function auctionEndHandler() {',
    why: 'takes the event only as the signal to start the ID callbacks'
  },
  {
    path: 'modules/userId/index.ts',
    line: 'startAuction.before(startAuctionHook, 100); // use higher priority than dataController / rtd',
    why: 'writes the user IDs into the request and sends nothing of it out'
  },
  {
    path: 'modules/userId/index.ts',
    line: 'adapterManager.callDataDeletionRequest.before(requestDataDeletion);',
    why: 'hands each ID submodule its own config, its own ID and the page\'s arguments'
  },
  {
    path: 'modules/userId/index.ts',
    line: 'coreGetPPID.after((next) => next(getPPID()));',
    why: 'answers a PPID taken from this module\'s own version of the user IDs'
  },
  {
    path: 'modules/userId/index.ts',
    line: 'adapterManager.makeBidRequests.after(aliasEidsHook);',
    why: 'links each bid to its own bidder request\'s user IDs, already that bidder\'s'
  },
  {
    path: 'modules/userId/index.ts',
    line: 'beforeInitAuction.before(adUnitEidsHook);',
    why: 'copies user IDs onto the ad units in the page, with their terms'
  },
  {
    path: 'modules/userId/index.ts',
    line: 'const globalEids = auction.getFPD()?.global?.user?.ext?.eids ?? [];',
    why: 'copies user IDs onto the ad units in the page, with their terms'
  },
  {
    path: 'modules/userId/index.ts',
    line: '{ eids: auction.getFPD()?.bidder?.[bidderCode]?.user?.ext?.eids ?? [] }',
    why: 'copies user IDs onto the ad units in the page, with their terms'
  },
  {
    path: 'modules/userId/index.ts',
    line: 'auction.getAdUnits()',
    why: 'copies user IDs onto the ad units in the page, with their terms'
  },
  {
    path: 'modules/prebidServerBidAdapter/index.ts',
    line: 'const clientAdapter = adapterManager.getBidAdapter(bidder);',
    why: 'calls only the adapter\'s registerSyncs, with no request data'
  },
  {
    path: 'modules/ttdBidAdapter.js',
    line: 'const bidder = adapterManager.getBidAdapter(code);',
    why: 'wraps its own adapters\' callBids, which get what core hands them'
  },
  {
    path: 'libraries/pbsExtensions/processors/aliases.js',
    line: 'const bidder = am.bidderRegistry[bidderRequest.bidderCode];',
    why: 'reads only the adapter\'s skipPbsAliasing and gvlid settings'
  },
  {
    path: 'modules/bidViewability.js',
    line: 'export const getMatchingWinningBidForGPTSlot = (slot) => {',
    why: 'finds the viewed bid for the hand-off and its spec, imported by no module'
  },
  {
    path: 'modules/adlooxAdServerVideo.js',
    line: 'const heldBid = targeting.getWinningBids(options.adUnit.code)[0];',
    why: 'writes only the measured flag onto core\'s bid, and sends none of it'
  },
  {
    path: 'modules/mileRtdProvider.ts',
    line: 'const held: AdUnitLike | undefined = auctionManager.index.getAdUnit({ adUnitId: adUnit.adUnitId });',
    why: 'writes only its own late targeting onto core\'s ad unit'
  },
  {
    path: 'modules/fwsspBidAdapter.js',
    line: 'const { floor, currency } = getBidFloor(currentBidRequest, config);',
    why: 'the helper reads only floors.data.currency'
  },
  {
    path: 'modules/kubientBidAdapter.js',
    line: 'const kubientSync = kubientGetSyncInclude(config);',
    why: 'the helper reads only userSync'
  },
  {
    path: 'modules/richaudienceBidAdapter.js',
    line: 'const raiSync = raiGetSyncInclude(config);',
    why: 'the helper reads only userSync'
  },
  {
    path: 'modules/rubiconBidAdapter.js',
    line: 'deepSetValue(data, \'ext.prebid.targeting.pricegranularity\', getPriceGranularity(config));',
    why: 'the helper reads only priceGranularity and customPriceBucket'
  },
  {
    path: 'modules/hadronRtdProvider.js',
    line: 'rtdConfig.params.handleRtd(bidConfig, rtd, rtdConfig, config);',
    why: 'hands config to the publisher\'s own function from its RTD config'
  },
  {
    path: 'modules/imRtdProvider.js',
    line: 'overwriteFunction(bid, data, utils, config);',
    why: 'hands config to the publisher\'s own function from its RTD config'
  }
];

// Files that may import from src/tdlControl.js. It is the hand-off, which asks
// it for each receiver's version.
const TDL_CONTROL_USERS = [
  'modules/rtdModule/'
];

// The scoped accessors, and the names modules may import from that file.
const SCOPED_ACCESSORS = 'src/tdlScope';
const SCOPED_EXPORTS = new Set(['tdlScope']);

// Exports of src/tdlControl.js that read no request data.
const TDL_CONTROL_ALLOWED = new Set(['MODULE_NAME']);

// Core files a checked file may not re-export from, because a re-export would
// hand their accessors to modules past this rule.
const NO_REEXPORT = new Set([
  'src/auctionManager',
  'src/events',
  'src/targeting',
  'src/adapterManager',
  'src/config',
  'src/prebidGlobal',
  'src/hook',
  'src/tdlControl',
  'src/tdlScope'
]);

// The global's default name, and the names of the browser's global object it
// is read from.
const DEFAULT_GLOBAL_NAME = 'pbjs';
const GLOBAL_OBJECTS = new Set(['window', 'self', 'globalThis', 'top', 'parent']);

// How many aliases, assignments and calls the rule follows from one value.
const MAX_FOLLOW_DEPTH = 4;

// Members of the pbjs global (getGlobal()) that answer request data.
const GLOBAL_READS = new Set([
  'adUnits',
  'getUserIds',
  'getUserIdsAsEids',
  'getUserIdsAsync',
  'getUserIdsAsEidBySource',
  'getEncryptedEidsForSource',
  'refreshUserIds',
  'getEvents',
  'onEvent',
  'getBidResponses',
  'getBidResponsesForAdUnitCode',
  'getAdserverTargeting',
  'getAdserverTargetingForAdUnitCode',
  'getAdserverTargetingForAdUnitCodeStr',
  'getAllWinningBids',
  'getAllPrebidWinningBids',
  'getHighestCpmBids',
  'getNoBids',
  'getNoBidsForAdUnitCode',
  'getBidResponseByAdId',
  'getHighestUnusedBidResponseForAdUnitCode',
  'getConsentMetadata'
]);

// Config readers, on `config` or on the pbjs global.
const CONFIG_READERS = new Set([
  'getConfig',
  'readConfig',
  'getAnyConfig',
  'readAnyConfig'
]);

// Config keys that hold request data. A read of one of them, or of a path
// under one of them, answers the same data to every module.
const REQUEST_CONFIG_KEYS = new Set([
  'ortb2',
  'device',
  'app',
  'site',
  'user',
  'content'
]);

// Exports of src/events that subscribe to events or replay them.
const EVENT_READS = new Set(['on', 'listen', 'getEvents']);

// Members of adapterManager that answer other modules' adapters.
const ADAPTER_MANAGER_READS = new Set([
  'getBidAdapter',
  'getAnalyticsAdapter',
  'bidderRegistry',
  'analyticsRegistry'
]);

// Exports of src/hook that register a hook on a core function.
const HOOK_HELPERS = new Set(['setupBeforeHookFnOnce', 'wrapHook']);

// Methods of an auction object that answer its request data.
const AUCTION_READS = new Set([
  'getFPD',
  'getBidRequests',
  'getBidsReceived',
  'getAdUnits',
  'getProperties',
  'getNoBids',
  'getNonBids',
  'getWinningBids'
]);

const MESSAGES = {
  auctionManager: 'auctionManager reaches every auction\'s request data. ' +
    'Use the data handed to this module, or src/tdlScope.js.',
  event: 'events.{{name}} gives every event as core emits it. ' +
    'Use the events handed to this module, or src/tdlScope.js.',
  targeting: 'targeting.{{name}} reads every ad unit\'s targeting and bids.',
  adapterManager: 'adapterManager.{{name}} reaches other modules\' adapters.',
  config: 'config.{{name}}({{key}}) answers request data unscoped. ' +
    'Read it from the request handed to this module.',
  configSubscribe: 'config.{{name}}(callback) gives the whole config, ' +
    'request data included, unscoped.',
  configDynamic: 'config.{{name}} with a key not known here can answer ' +
    'request data unscoped. Use a literal key or src/tdlScope.js.',
  configHanded: 'config.{{name}} is handed on, which reads any key unscoped.',
  bidderConfig: 'config.getBidderConfig() with no bidder answers every ' +
    'bidder\'s config. Read only this module\'s own.',
  globalRead: 'pbjs.{{name}} answers request data for every module. ' +
    'Use src/tdlScope.js.',
  globalWhole: 'the pbjs global is handed on whole, which reaches every ' +
    'accessor on it.',
  globalsByName: 'the pbjs global is found by its name, which reaches every ' +
    'accessor on it.',
  hook: 'a core hook gets the arguments of core functions unscoped.',
  handedWhole: '{{name}} is handed on whole, which reaches every reader ' +
    'on it unscoped.',
  auction: 'auction.{{name}}() answers the auction\'s request data unscoped.',
  version: '{{name}} from src/tdlControl.js answers any receiver\'s data. ' +
    'Import tdlScope from src/tdlScope.js.',
  scopedName: '{{name}} is not a scoped accessor of src/tdlScope.js.',
  reexport: 'a re-export from {{file}} hands its accessors to modules ' +
    'unchecked.',
  exportUnscoped: 'the export {{name}} hands unscoped request data, or an ' +
    'unscoped accessor, to the files that import it.',
  dynamicImport: 'a dynamic import of {{file}} reaches its accessors ' +
    'unchecked.'
};

// Messages reported in excepted files too. The others are only collected
// there, to find exports that hand on what they read.
const REPORTED_IN_EXCEPTIONS = new Set([
  'version',
  'scopedName',
  'reexport',
  'exportUnscoped',
  'dynamicImport'
]);

// Imports that answer unscoped state as a value, as `<file>:<export>`, where
// `*` is a namespace import.
const UNSCOPED_HOLDERS = new Set([
  'src/auctionManager:auctionManager',
  'src/auctionManager:*',
  'src/events:on',
  'src/events:listen',
  'src/events:getEvents',
  'src/events:*',
  'src/targeting:targeting',
  'src/adapterManager:default',
  'src/config:config',
  'src/prebidGlobal:getGlobal',
  'src/hook:getHook'
]);

/**
 * The path of a file relative to the repository root, with / separators.
 */
function relativePath(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

/**
 * The core file an import names, as `src/<name>` with no extension, or null
 * where the import is not a file under src/.
 */
function coreFile(filename, source) {
  if (!source.startsWith('.')) {
    return null;
  }
  const rel = relativePath(path.resolve(path.dirname(filename), source));
  if (!rel.startsWith('src/')) {
    return null;
  }
  return rel.replace(/\.(js|ts|mjs)$/, '');
}

function matches(rel, prefix) {
  return rel === prefix || (prefix.endsWith('/') && rel.startsWith(prefix));
}

/**
 * The node itself, or the expression that wraps it without changing its
 * value (optional chains, await and TypeScript assertions).
 */
function outer(node) {
  let current = node;
  while (current.parent && (
    current.parent.type === 'ChainExpression' ||
    current.parent.type === 'AwaitExpression' ||
    current.parent.type === 'TSNonNullExpression' ||
    current.parent.type === 'TSAsExpression')) {
    current = current.parent;
  }
  return current;
}

/**
 * Whether a value is only checked with typeof, which reads no data.
 */
function isTypeCheck(node) {
  const value = outer(node);
  return value.parent.type === 'UnaryExpression' &&
    value.parent.operator === 'typeof';
}

function propertyName(member) {
  if (!member.computed && member.property.type === 'Identifier') {
    return member.property.name;
  }
  if (member.property.type === 'Literal') {
    return String(member.property.value);
  }
  return null;
}

function keyName(property) {
  if (!property.computed && property.key.type === 'Identifier') {
    return property.key.name;
  }
  if (property.key.type === 'Literal') {
    return String(property.key.value);
  }
  return null;
}

/**
 * The call a value is the callee of, or null.
 */
function callOf(node) {
  const value = outer(node);
  const parent = value.parent;
  if (parent && parent.type === 'CallExpression' && parent.callee === value) {
    return parent;
  }
  return null;
}

function isFunction(node) {
  return node.type === 'ArrowFunctionExpression' ||
    node.type === 'FunctionExpression';
}

function isRequestConfigKey(key) {
  return REQUEST_CONFIG_KEYS.has(key.split('.')[0]);
}

function create(context) {
  const filename = context.filename ?? context.getFilename();
  const rel = relativePath(filename);
  if (!CHECKED_FOLDERS.some(folder => rel.startsWith(folder))) {
    return {};
  }
  const excepted = EXCEPTIONS.some(exception => matches(rel, exception.path));
  const exceptedLines = new Set(LINE_EXCEPTIONS
    .filter(exception => exception.path === rel)
    .map(exception => exception.line));
  const mayUseTdlControl = TDL_CONTROL_USERS.some(prefix => matches(rel, prefix));
  const sourceCode = context.sourceCode ?? context.getSourceCode();
  // local names bound to an import from a file under src/, by name
  const coreBindings = new Map();
  // local names bound to an import from src/tdlScope.js
  const scopedBindings = new Set();
  // nodes already reported, so one read is reported once
  const reported = new Set();

  // reads found in an excepted file, which are not reported there
  const collected = [];

  function report(node, messageId, data) {
    if (reported.has(node)) {
      return;
    }
    reported.add(node);
    if (exceptedLines.size > 0 &&
      exceptedLines.has(sourceCode.lines[node.loc.start.line - 1].trim())) {
      collected.push(node);
    } else if (excepted && !REPORTED_IN_EXCEPTIONS.has(messageId)) {
      collected.push(node);
    } else {
      context.report({ node, messageId, data });
    }
  }

  function variableOf(identifier) {
    let scope = sourceCode.getScope(identifier);
    while (scope) {
      const variable = scope.set.get(identifier.name);
      if (variable) {
        return variable;
      }
      scope = scope.upper;
    }
    return null;
  }

  function readsOf(variable) {
    return variable == null
      ? []
      : variable.references
        .filter(reference => reference.isRead())
        .map(reference => reference.identifier);
  }

  /**
   * The import a name is bound to, as {file, imported}, following plain
   * aliases (`const h = getHook`), or null.
   */
  function bindingOf(identifier, depth = 0) {
    const variable = variableOf(identifier);
    if (variable == null || variable.defs.length === 0) {
      return null;
    }
    const def = variable.defs[0];
    if (def.type === 'ImportBinding') {
      return coreBindings.get(identifier.name) ?? null;
    }
    if (depth < MAX_FOLLOW_DEPTH && def.type === 'Variable' &&
      def.node.id.type === 'Identifier' && def.node.init &&
      def.node.init.type === 'Identifier') {
      return bindingOf(def.node.init, depth + 1);
    }
    return null;
  }

  /**
   * A string a node always holds: a literal, a template or a constant made of
   * them. Where only the start is known, the start, followed by null.
   */
  function staticString(node, depth = 0) {
    if (node.type === 'Literal' && typeof node.value === 'string') {
      return { text: node.value, complete: true };
    }
    if (node.type === 'TemplateLiteral') {
      let text = '';
      for (let i = 0; i < node.quasis.length; i++) {
        text += node.quasis[i].value.cooked;
        if (i < node.expressions.length) {
          const part = depth < MAX_FOLLOW_DEPTH
            ? staticString(node.expressions[i], depth + 1)
            : null;
          if (part == null || !part.complete) {
            return { text: text + (part?.text ?? ''), complete: false };
          }
          text += part.text;
        }
      }
      return { text, complete: true };
    }
    if (node.type === 'Identifier' && depth < MAX_FOLLOW_DEPTH) {
      const variable = variableOf(node);
      const def = variable?.defs[0];
      if (variable && variable.defs.length === 1 && def.type === 'Variable' &&
        def.parent.kind === 'const' && def.node.init) {
        return staticString(def.node.init, depth + 1);
      }
    }
    return null;
  }

  /**
   * Follows a value to where it is read: a member read off it, a
   * destructured name, an alias, a value it falls back to, a function that
   * returns it. `onMember(name, site)` is called for each member read, where
   * name is null for a member not known here. `onWhole(node, how)` is called
   * where the value is handed on whole ('handed') or re-exported ('export').
   */
  function follow(node, onMember, onWhole, depth = 0) {
    if (depth > MAX_FOLLOW_DEPTH) {
      return;
    }
    const next = (n) => follow(n, onMember, onWhole, depth + 1);
    const value = outer(node);
    const parent = value.parent;
    if (parent.type === 'MemberExpression' && parent.object === value) {
      onMember(propertyName(parent), parent);
    } else if (parent.type === 'VariableDeclarator' && parent.init === value) {
      if (parent.id.type === 'Identifier') {
        readsOf(variableOf(parent.id)).forEach(next);
      } else if (parent.id.type === 'ObjectPattern') {
        parent.id.properties.forEach(property => {
          if (property.type === 'RestElement') {
            onWhole(property, 'handed');
            return;
          }
          const local = property.value.type === 'AssignmentPattern'
            ? property.value.left
            : property.value;
          const reads = local.type === 'Identifier'
            ? readsOf(variableOf(local))
            : [];
          const name = keyName(property);
          if (reads.length === 0) {
            onMember(name, property);
          }
          reads.forEach(read => onMember(name, read));
        });
      }
    } else if (parent.type === 'AssignmentPattern' && parent.right === value &&
      parent.left.type === 'Identifier') {
      readsOf(variableOf(parent.left)).forEach(next);
    } else if (parent.type === 'AssignmentExpression' && parent.right === value) {
      if (parent.left.type === 'Identifier') {
        readsOf(variableOf(parent.left)).forEach(next);
      } else {
        onWhole(value, 'handed');
      }
    } else if ((parent.type === 'LogicalExpression' && parent.operator !== '&&') ||
      (parent.type === 'ConditionalExpression' && parent.test !== value)) {
      next(parent);
    } else if (parent.type === 'ArrowFunctionExpression' && parent.body === value) {
      // a function that answers the value: follow each call of it
      const declarator = parent.parent;
      if (declarator.type === 'VariableDeclarator' && declarator.init === parent &&
        declarator.id.type === 'Identifier') {
        readsOf(variableOf(declarator.id)).forEach(read => {
          const call = callOf(read);
          if (call) {
            next(call);
          } else {
            onWhole(read, 'handed');
          }
        });
      } else {
        onWhole(value, 'handed');
      }
    } else if (parent.type === 'ExportSpecifier') {
      onWhole(value, 'export');
    } else if ((parent.type === 'CallExpression' && parent.callee !== value) ||
      parent.type === 'NewExpression' ||
      parent.type === 'SpreadElement' ||
      (parent.type === 'Property' && parent.value === value) ||
      parent.type === 'ReturnStatement' ||
      parent.type === 'ArrayExpression') {
      onWhole(value, 'handed');
    }
  }

  function reportExport(node, how, file) {
    if (how === 'export') {
      report(node, 'reexport', { file: `${file}.js` });
    }
  }

  function checkConfigCall(call, name, prefix) {
    const label = prefix === 'pbjs' ? 'globalRead' : null;
    if (name === 'getBidderConfig') {
      if (call.arguments.length === 0) {
        report(call, 'bidderConfig');
      }
      return;
    }
    if (call.arguments.length === 0) {
      report(call, label ?? 'config', { name: `${name}()`, key: '' });
      return;
    }
    const first = call.arguments[0];
    if (isFunction(first)) {
      report(call, label ?? 'configSubscribe', { name: `${name}(callback)` });
      return;
    }
    const key = staticString(first);
    if (key == null || (!key.complete && !key.text.includes('.'))) {
      report(call, label ?? 'configDynamic', { name: `${name}(<key>)` });
    } else if (isRequestConfigKey(key.text)) {
      report(call, label ?? 'config', { name: `${name}(${key.text})`, key: key.text });
    }
  }

  function configMember(name, site, prefix) {
    if (!CONFIG_READERS.has(name) && name !== 'getBidderConfig') {
      return;
    }
    if (isTypeCheck(site)) {
      return;
    }
    const call = callOf(site);
    if (call) {
      checkConfigCall(call, name, prefix);
      return;
    }
    // the reader kept in a variable: check each call of it
    const value = outer(site);
    if (value.parent.type === 'VariableDeclarator' &&
      value.parent.init === value && value.parent.id.type === 'Identifier') {
      readsOf(variableOf(value.parent.id)).forEach(read => {
        const readCall = callOf(read);
        if (readCall) {
          checkConfigCall(readCall, name, prefix);
        } else {
          report(read, prefix === 'pbjs' ? 'globalRead' : 'configHanded', { name });
        }
      });
      return;
    }
    report(site, prefix === 'pbjs' ? 'globalRead' : 'configHanded', { name });
  }

  /**
   * Checks one value of the pbjs global, such as a getGlobal() call.
   */
  function checkGlobal(node) {
    follow(node, (name, site) => {
      if (isTypeCheck(site)) {
        return;
      }
      if (name == null) {
        report(site, 'globalRead', { name: '[<key>]' });
      } else if (CONFIG_READERS.has(name)) {
        configMember(name, site, 'pbjs');
      } else if (GLOBAL_READS.has(name)) {
        report(site, 'globalRead', { name });
      }
    }, (whole, how) => {
      // an export of the global is reported with the other exports
      if (how !== 'export') {
        report(whole, 'globalWhole');
      }
    });
  }

  /**
   * Checks one use of an export of a core file: a read of an imported name,
   * or a member of a namespace import.
   */
  function checkUse(file, name, site, depth = 0) {
    const onExport = (node, how) => reportExport(node, how, file);
    // an object of core's readers, handed on whole or re-exported
    const onWhole = (label) => (node, how) => how === 'export'
      ? onExport(node, how)
      : report(node, 'handedWhole', { name: label });
    switch (`${file}:${name}`) {
      case 'src/auctionManager:auctionManager':
        report(site, 'auctionManager');
        return;
      case 'src/events:on':
      case 'src/events:listen':
      case 'src/events:getEvents':
        report(site, 'event', { name });
        return;
      case 'src/targeting:targeting':
        follow(site, (member, at) => {
          if (/^get/.test(member ?? '')) {
            report(at, 'targeting', { name: member });
          }
        }, onWhole('targeting'));
        return;
      case 'src/adapterManager:default':
        follow(site, (member, at) => {
          if (ADAPTER_MANAGER_READS.has(member)) {
            report(at, 'adapterManager', { name: member });
          }
        }, onWhole('adapterManager'));
        return;
      case 'src/config:config':
        follow(site, (member, at) => configMember(member, at, 'config'),
          onWhole('config'));
        return;
      case 'src/prebidGlobal:getGlobal': {
        const call = callOf(site);
        if (call) {
          checkGlobal(call);
          return;
        }
        // getGlobal itself, aliased or handed on
        follow(site, () => {}, (node, how) => how === 'export'
          ? onExport(node, how)
          : report(node, 'globalWhole'));
        const value = outer(site);
        if (depth < MAX_FOLLOW_DEPTH && value.parent.type === 'VariableDeclarator' &&
          value.parent.id.type === 'Identifier') {
          readsOf(variableOf(value.parent.id))
            .forEach(read => checkUse(file, name, read, depth + 1));
        }
        return;
      }
      case 'src/buildOptions:getGlobalVarName': {
        const call = callOf(site);
        if (call) {
          checkGlobalName(call);
        }
        return;
      }
      case 'src/hook:setupBeforeHookFnOnce':
      case 'src/hook:wrapHook': {
        const call = callOf(site);
        if (call) {
          report(call, 'hook');
        }
        return;
      }
    }
    if (site.type === 'Identifier' && site.parent.type === 'ExportSpecifier' &&
      NO_REEXPORT.has(file)) {
      onExport(site, 'export');
    }
  }

  /**
   * Reports the global found by its name: window[getGlobalVarName()], or a
   * variable that holds the name used as a computed member.
   */
  function checkGlobalName(call) {
    const value = outer(call);
    const uses = value.parent.type === 'VariableDeclarator' &&
      value.parent.id.type === 'Identifier'
      ? readsOf(variableOf(value.parent.id))
      : [value];
    uses.forEach(use => {
      const parent = outer(use).parent;
      if (parent.type === 'MemberExpression' && parent.computed &&
        parent.property === outer(use)) {
        report(parent, 'globalsByName');
      }
    });
  }

  function checkTdlImport(specifier, file) {
    if (specifier.importKind === 'type') {
      return;
    }
    const imported = specifier.type === 'ImportSpecifier'
      ? (specifier.imported.name ?? specifier.imported.value)
      : null;
    if (file === SCOPED_ACCESSORS) {
      if (imported == null) {
        readsOf(variableOf(specifier.local)).forEach(read => {
          const member = outer(read).parent;
          const name = member.type === 'MemberExpression'
            ? propertyName(member)
            : null;
          if (!SCOPED_EXPORTS.has(name)) {
            report(read, 'scopedName', { name: name ?? '*' });
          }
        });
      } else if (!SCOPED_EXPORTS.has(imported)) {
        report(specifier, 'scopedName', { name: imported });
      }
      return;
    }
    if (mayUseTdlControl) {
      return;
    }
    if (imported != null) {
      if (!TDL_CONTROL_ALLOWED.has(imported)) {
        report(specifier, 'version', { name: imported });
      }
      return;
    }
    readsOf(variableOf(specifier.local)).forEach(read => {
      const member = outer(read).parent;
      const name = member.type === 'MemberExpression'
        ? propertyName(member)
        : null;
      if (!TDL_CONTROL_ALLOWED.has(name)) {
        report(member.type === 'MemberExpression' ? member : read, 'version', {
          name: name ?? '*'
        });
      }
    });
  }

  function checkImport(specifier, file) {
    const imported = specifier.type === 'ImportSpecifier'
      ? (specifier.imported.name ?? specifier.imported.value)
      : specifier.type === 'ImportDefaultSpecifier' ? 'default' : null;
    readsOf(variableOf(specifier.local)).forEach(read => {
      if (imported != null) {
        checkUse(file, imported, read);
      } else {
        // a namespace import: each member is the export of that name
        follow(read, (name, site) => {
          if (name != null) {
            checkUse(file, name, site);
          }
        }, (node, how) => reportExport(node, how, file));
      }
    });
  }

  /**
   * Whether a value is getHook('name'), through getHook or an alias of it.
   */
  function isGetHookCall(node) {
    if (node.type !== 'CallExpression') {
      return false;
    }
    const callee = node.callee.type === 'ChainExpression'
      ? node.callee.expression
      : node.callee;
    if (callee.type === 'Identifier') {
      const binding = bindingOf(callee);
      return binding != null && binding.file === 'src/hook' &&
        binding.imported === 'getHook';
    }
    // hook.get('name'), or getHook on a namespace import of src/hook.js
    if (callee.type === 'MemberExpression' &&
      ['get', 'getHook'].includes(propertyName(callee))) {
      const root = rootIdentifier(callee.object);
      const binding = root == null ? null : bindingOf(root);
      return binding != null && binding.file === 'src/hook';
    }
    return false;
  }

  /**
   * The identifier a member chain starts from, or null.
   */
  function rootIdentifier(node) {
    let current = node;
    while (current) {
      if (current.type === 'ChainExpression') {
        current = current.expression;
      } else if (current.type === 'MemberExpression') {
        current = current.object;
      } else if (current.type === 'Identifier') {
        return current;
      } else {
        return null;
      }
    }
    return null;
  }

  /**
   * Whether a value is a core hook: getHook('name'), an import from a file
   * under src/ or a member of one, directly or through a variable it is
   * assigned to.
   */
  function isCoreHook(node, depth) {
    if (isGetHookCall(node)) {
      return true;
    }
    const root = rootIdentifier(node);
    if (root == null) {
      return false;
    }
    const variable = variableOf(root);
    if (variable == null || variable.defs.length === 0) {
      return false;
    }
    const def = variable.defs[0];
    if (def.type === 'ImportBinding') {
      return coreBindings.has(root.name);
    }
    return depth < MAX_FOLLOW_DEPTH && def.type === 'Variable' &&
      def.node.init != null && root === node &&
      isCoreHook(def.node.init, depth + 1);
  }

  /**
   * Whether a value comes from a scoped accessor: a chain of members and
   * calls that starts at an import from src/tdlScope.js, directly or through
   * a variable it is assigned to.
   */
  function isScoped(node, depth) {
    let current = node;
    while (current) {
      if (current.type === 'ChainExpression') {
        current = current.expression;
      } else if (current.type === 'MemberExpression') {
        current = current.object;
      } else if (current.type === 'CallExpression') {
        current = current.callee;
      } else if (current.type === 'AwaitExpression') {
        current = current.argument;
      } else {
        break;
      }
    }
    if (current == null || current.type !== 'Identifier') {
      return false;
    }
    const variable = variableOf(current);
    if (variable == null || variable.defs.length === 0) {
      return false;
    }
    const def = variable.defs[0];
    if (def.type === 'ImportBinding') {
      return scopedBindings.has(current.name);
    }
    if (depth >= MAX_FOLLOW_DEPTH) {
      return false;
    }
    if (def.type === 'Parameter') {
      // a parameter whose default is scoped. A caller that passes a value of
      // its own is checked where it reads that value.
      const pattern = def.name.parent;
      return pattern.type === 'AssignmentPattern' && pattern.left === def.name &&
        isScoped(pattern.right, depth + 1);
    }
    return def.type === 'Variable' &&
      def.node.init != null && isScoped(def.node.init, depth + 1);
  }

  /**
   * Whether a value is read from an import of a file under src/, through a
   * chain of members and calls. Such a read is reported where the import is
   * used.
   */
  function isFromCore(node) {
    let current = node;
    while (current) {
      if (current.type === 'ChainExpression') {
        current = current.expression;
      } else if (current.type === 'MemberExpression') {
        current = current.object;
      } else if (current.type === 'CallExpression') {
        current = current.callee;
      } else {
        break;
      }
    }
    return current?.type === 'Identifier' && bindingOf(current) != null;
  }

  function checkReexport(node) {
    if (node.source == null || node.exportKind === 'type') {
      return;
    }
    const file = coreFile(filename, String(node.source.value).trim());
    if (file != null && NO_REEXPORT.has(file)) {
      report(node, 'reexport', { file: `${file}.js` });
    }
  }

  const imports = (program) => program.body
    .filter(node => node.type === 'ImportDeclaration' &&
      node.importKind !== 'type')
    .map(node => ({
      node,
      file: coreFile(filename, String(node.source.value).trim())
    }))
    .filter(({ file }) => file != null);

  /**
   * Whether a value is unscoped state or an unscoped accessor: an import that
   * answers it, getGlobal() or getHook(...), a reader member of one of them,
   * or a variable or fallback that holds one.
   */
  function isUnscopedValue(node, depth = 0) {
    if (node == null || depth > MAX_FOLLOW_DEPTH) {
      return false;
    }
    switch (node.type) {
      case 'ChainExpression':
        return isUnscopedValue(node.expression, depth);
      case 'AwaitExpression':
      case 'TSNonNullExpression':
      case 'TSAsExpression':
        return isUnscopedValue(node.argument ?? node.expression, depth);
      case 'LogicalExpression':
        return isUnscopedValue(node.left, depth + 1) ||
          isUnscopedValue(node.right, depth + 1);
      case 'ConditionalExpression':
        return isUnscopedValue(node.consequent, depth + 1) ||
          isUnscopedValue(node.alternate, depth + 1);
      case 'Identifier': {
        const variable = variableOf(node);
        const def = variable?.defs[0];
        if (def == null) {
          return false;
        }
        if (def.type === 'ImportBinding') {
          const binding = coreBindings.get(node.name);
          return binding != null &&
            UNSCOPED_HOLDERS.has(`${binding.file}:${binding.imported}`);
        }
        return def.type === 'Variable' && def.node.id.type === 'Identifier' &&
          isUnscopedValue(def.node.init, depth + 1);
      }
      case 'CallExpression': {
        if (node.callee.type !== 'Identifier') {
          return false;
        }
        const binding = bindingOf(node.callee);
        return binding != null && (
          (binding.file === 'src/prebidGlobal' && binding.imported === 'getGlobal') ||
          (binding.file === 'src/hook' && binding.imported === 'getHook'));
      }
      case 'MemberExpression': {
        if (!isUnscopedValue(node.object, depth + 1)) {
          return false;
        }
        const name = propertyName(node);
        return name == null || GLOBAL_READS.has(name) ||
          CONFIG_READERS.has(name) || name === 'getBidderConfig' ||
          EVENT_READS.has(name) || ADAPTER_MANAGER_READS.has(name) ||
          /^get/.test(name) || name === 'auctionManager' || name === 'index';
      }
    }
    return false;
  }

  /**
   * Whether an unscoped read collected in an excepted file is handed back by
   * an exported function: it sits in a return statement, or in an arrow
   * body that is an expression, of that function and not of a function
   * inside it. A read the code only uses itself is not handed back.
   */
  function returnsCollected(node) {
    const exported = node.type === 'VariableDeclarator' ? node.init : node;
    if (exported == null) {
      return false;
    }
    return collected.some(found => {
      if (found.range[0] < exported.range[0] || found.range[1] > exported.range[1]) {
        return false;
      }
      let returned = false;
      for (let current = found; current; current = current.parent) {
        if (isFunctionNode(current)) {
          return returned && current === exported;
        }
        if (current.type === 'ReturnStatement' ||
          (current.parent?.type === 'ArrowFunctionExpression' &&
            current.parent.body === current && current.type !== 'BlockStatement')) {
          returned = true;
        }
      }
      return false;
    });
  }

  function isFunctionNode(node) {
    return node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression';
  }

  /**
   * Reports an exported declaration whose value is unscoped, or, in an
   * excepted file, which hands back an unscoped read.
   */
  function checkExported(node, value, name) {
    if (isUnscopedValue(value) || returnsCollected(node)) {
      report(node, 'exportUnscoped', { name });
    }
  }

  function checkExports(program) {
    program.body.forEach(node => {
      if (node.type === 'ExportDefaultDeclaration') {
        const declaration = node.declaration;
        checkExported(node, declaration.type.endsWith('Declaration') ? null : declaration,
          'default');
      } else if (node.type === 'ExportNamedDeclaration' && node.source == null &&
        node.exportKind !== 'type') {
        const declaration = node.declaration;
        if (declaration?.type === 'VariableDeclaration') {
          declaration.declarations.forEach(declarator => checkExported(
            declarator, declarator.init, sourceCode.getText(declarator.id)));
        } else if (declaration != null) {
          checkExported(declaration, null, declaration.id?.name ?? 'default');
        }
        node.specifiers.forEach(specifier => {
          const variable = variableOf(specifier.local);
          const def = variable?.defs[0];
          if (def == null || def.type === 'ImportBinding') {
            // an import handed on is a re-export, checked with the import
            return;
          }
          const name = specifier.exported.name ?? specifier.exported.value;
          if (def.type === 'Variable') {
            checkExported(def.node, def.node.init, name);
          } else {
            checkExported(def.node, null, name);
          }
        });
      }
    });
  }

  function checkDynamicImport(node, source) {
    if (source?.type !== 'Literal' || typeof source.value !== 'string') {
      return;
    }
    const file = coreFile(filename, source.value.trim());
    if (file != null && file !== SCOPED_ACCESSORS && NO_REEXPORT.has(file)) {
      report(node, 'dynamicImport', { file: `${file}.js` });
    }
  }

  return {
    Program(program) {
      const found = imports(program);
      found.forEach(({ node, file }) => node.specifiers
        .filter(specifier => specifier.importKind !== 'type')
        .forEach(specifier => {
          if (file === SCOPED_ACCESSORS) {
            scopedBindings.add(specifier.local.name);
          } else {
            coreBindings.set(specifier.local.name, {
              file,
              imported: specifier.type === 'ImportSpecifier'
                ? (specifier.imported.name ?? specifier.imported.value)
                : specifier.type === 'ImportDefaultSpecifier' ? 'default' : '*'
            });
          }
        }));
      found.forEach(({ node, file }) => node.specifiers.forEach(specifier => {
        if (file === 'src/tdlControl' || file === SCOPED_ACCESSORS) {
          checkTdlImport(specifier, file);
        } else if (specifier.importKind !== 'type') {
          checkImport(specifier, file);
        }
      }));
    },
    'Program:exit': checkExports,
    ExportNamedDeclaration: checkReexport,
    ExportAllDeclaration: checkReexport,
    ImportExpression(node) {
      checkDynamicImport(node, node.source);
    },
    CallExpression(call) {
      if (call.callee.type === 'Identifier' && call.callee.name === 'require') {
        checkDynamicImport(call, call.arguments[0]);
      }
      const callee = call.callee.type === 'ChainExpression'
        ? call.callee.expression
        : call.callee;
      if (callee.type !== 'MemberExpression') {
        return;
      }
      const name = propertyName(callee);
      if (name === 'before' || name === 'after') {
        // getHook('name').before(...), or a hook imported from core
        if (isCoreHook(callee.object, 0)) {
          report(call, 'hook');
        }
      } else if (AUCTION_READS.has(name)) {
        // Any object that answers these reads is taken for an auction, whatever
        // its name, unless it comes from src/tdlScope.js. A read through an
        // import of core, such as auctionManager, is reported where the import
        // is used.
        if (!isScoped(callee.object, 0) && !isFromCore(callee.object)) {
          report(call, 'auction', { name });
        }
      }
    },
    MemberExpression(member) {
      if (propertyName(member) === '_pbjsGlobals') {
        report(member, 'globalsByName');
      }
      // the global under its default name, such as window.pbjs, read as the
      // global from getGlobal() is
      if (propertyName(member) === DEFAULT_GLOBAL_NAME &&
        member.object.type === 'Identifier' &&
        GLOBAL_OBJECTS.has(member.object.name) &&
        !(variableOf(member.object)?.defs.length > 0) && !isTypeCheck(member)) {
        checkGlobal(member);
      }
    }
  };
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallows module reads of shared request data through ' +
        'accessors that are not scoped to the module'
    },
    schema: [],
    messages: MESSAGES
  },
  create,
  EXCEPTIONS,
  LINE_EXCEPTIONS,
  SCOPED_ACCESSORS,
  SCOPED_EXPORTS
};
