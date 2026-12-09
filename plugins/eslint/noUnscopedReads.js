const path = require('path');

/**
 * prebid/no-unscoped-reads
 *
 * Stops code in modules/ and libraries/ from reading Prebid.js shared request
 * data through accessors that answer every module the same, unfiltered data.
 * A module that needs request data gets it from a hand-off, or from a scoped
 * accessor that answers its own receiver's version. Scoped accessors are not
 * listed here, so any export not named below is allowed.
 */

const ROOT = path.resolve(__dirname, '../..');

// Files the rule looks at, relative to the repository root.
const CHECKED_FOLDERS = ['modules/', 'libraries/'];

// Files and folders the rule does not look at, relative to the repository
// root. Each one either is the hand-off that gives receivers their own
// version, builds the request data core hands out, or is not a receiver and
// keeps what it reads inside Prebid.js. None of them is a bidder, an analytics
// adapter, an RTD submodule or a user ID submodule.
const EXCEPTIONS = [
  // Hand-offs. They read the shared data to give each receiver its own view.
  {
    path: 'libraries/analyticsAdapter/',
    why: 'hands every event to each analytics adapter through its view'
  },
  {
    path: 'modules/rtdModule/',
    why: 'hands auctions and events to each RTD submodule through its view'
  },
  {
    path: 'modules/fpdModule/',
    why: 'hands the first party data fragments to the FPD submodules'
  },
  // Core features that build, price, filter or check the request. They are
  // not receivers, and what they read goes back into the auction.
  {
    path: 'modules/userId/',
    why: 'makes the user IDs that the user ID getters answer'
  },
  {
    path: 'libraries/consentManagement/',
    why: 'waits for consent before the auction, through a requestBids hook'
  },
  {
    path: 'modules/consentManagementTcf.ts',
    why: 'waits for consent before the auction, through a requestBids hook'
  },
  {
    path: 'modules/consentManagementGpp.ts',
    why: 'waits for consent before the auction, through a requestBids hook'
  },
  {
    path: 'modules/consentManagementUsp.ts',
    why: 'waits for consent before the auction, through a requestBids hook'
  },
  {
    path: 'modules/s2sTesting.js',
    why: 'splits bidders between the page and Prebid Server, through a hook'
  },
  {
    path: 'modules/sizeMapping.js',
    why: 'filters the ad units by the page labels, through a hook'
  },
  {
    path: 'modules/storageControl.ts',
    why: 'adds storage disclosures, through a hook, and reads no request data'
  },
  {
    path: 'modules/currency.ts',
    why: 'converts bid prices and loads rates when an auction starts'
  },
  {
    path: 'modules/priceFloors.ts',
    why: 'sets and enforces floors on the ad units and bids of an auction'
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
    why: 'applies the publisher rules to an auction and its bids'
  },
  {
    path: 'modules/adChoices.ts',
    why: 'adds the AdChoices setting to the request, through a hook'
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
    path: 'modules/gptPreAuction.ts',
    why: 'adds GPT slot data to the request and reads the targeting it set'
  },
  {
    path: 'modules/tcfControl.ts',
    why: 'enforces TCF consent and reports what it enforced'
  },
  {
    path: 'modules/_moduleMetadata.js',
    why: 'describes the installed adapters for activity controls'
  },
  {
    path: 'modules/nativeRendering.js',
    why: 'renders a native bid with its own ad unit'
  },
  {
    path: 'modules/bidViewability.js',
    why: 'marks a winning bid viewable when its slot is seen'
  },
  {
    path: 'modules/bidViewabilityIO.js',
    why: 'marks a rendered bid viewable when its element is seen'
  },
  {
    path: 'modules/instreamTracking.js',
    why: 'marks instream bids delivered when their media plays'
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
  // Developer tools. The page installs them to inspect everything.
  {
    path: 'modules/debugging/',
    why: 'developer tool the page installs to inspect and change auctions'
  },
  {
    path: 'modules/devtoolsMcp/',
    why: 'developer tool the page installs to inspect auctions'
  }
];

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

// The core file that holds the scoped accessors. Every export of it is
// allowed, and the rule never reports an import from it.
const SCOPED_ACCESSORS = 'src/tdlScope';

// How many variable assignments the rule follows back to a scoped accessor.
const MAX_ASSIGNMENT_DEPTH = 3;

// Exports of src/tdlControl that answer any receiver's version of data. Only
// src/tdlScope.js calls them, with the module's own type and name, so a
// module cannot ask for another receiver's version.
const VERSION_READS = new Set(['versionFor', 'viewFor', 'tdlControl']);

// Exports of src/events that subscribe to events or replay them.
const EVENT_READS = new Set(['on', 'listen', 'getEvents']);

// Members of adapterManager that answer other modules' adapters.
const ADAPTER_MANAGER_READS = new Set([
  'getBidAdapter',
  'getAnalyticsAdapter',
  'bidderRegistry',
  'analyticsRegistry'
]);

// Methods of an auction object that answer its request data.
const AUCTION_READS = new Set([
  'getFPD',
  'getBidRequests',
  'getBidsReceived',
  'getAdUnits',
  'getProperties',
  'getNoBids'
]);

const MESSAGES = {
  auctionManager: 'auctionManager reaches every auction\'s request data. ' +
    'Use the data handed to this module, or a scoped accessor.',
  event: 'events.{{name}} gives every event as core emits it. ' +
    'Use the events handed to this module, or a scoped accessor.',
  targeting: 'targeting.{{name}} reads every ad unit\'s targeting and bids.',
  adapterManager: 'adapterManager.{{name}} reaches other modules\' adapters.',
  config: 'config.{{name}}({{key}}) answers request data unscoped. ' +
    'Read it from the request handed to this module.',
  bidderConfig: 'config.getBidderConfig() with no bidder answers every ' +
    'bidder\'s config. Read only this module\'s own.',
  globalRead: 'pbjs.{{name}} answers request data for every module. ' +
    'Use a scoped accessor.',
  globalWhole: 'the pbjs global is handed on whole, which reaches every ' +
    'accessor on it.',
  version: '{{name}} from src/tdlControl.js answers any receiver\'s ' +
    'version. Import the scoped accessors from src/tdlScope.js.',
  globalsByName: 'window._pbjsGlobals reaches every pbjs global by name.',
  hook: 'a core hook gets the arguments of core functions unscoped.',
  auction: 'auction.{{name}}() answers the auction\'s request data unscoped.'
};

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

function isChecked(rel) {
  return CHECKED_FOLDERS.some(folder => rel.startsWith(folder)) &&
    !EXCEPTIONS.some(exception => rel === exception.path ||
      (exception.path.endsWith('/') && rel.startsWith(exception.path)));
}

/**
 * The node itself, or the expression that wraps it without changing its
 * value (optional chains and TypeScript assertions).
 */
function outer(node) {
  let current = node;
  while (current.parent && (
    current.parent.type === 'ChainExpression' ||
    current.parent.type === 'TSNonNullExpression' ||
    current.parent.type === 'TSAsExpression')) {
    current = current.parent;
  }
  return current;
}

/**
 * Whether a member is only checked with typeof, which reads no data.
 */
function isTypeCheck(member) {
  const value = outer(member);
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

/**
 * The member read off a node, as {name, member}, or null where the node is
 * not the object of a member expression.
 */
function memberOf(node) {
  const value = outer(node);
  const parent = value.parent;
  if (parent && parent.type === 'MemberExpression' && parent.object === value) {
    return { name: propertyName(parent), member: parent };
  }
  return null;
}

/**
 * The call a member expression is the callee of, or null.
 */
function callOf(member) {
  const value = outer(member);
  const parent = value.parent;
  if (parent && parent.type === 'CallExpression' && parent.callee === value) {
    return parent;
  }
  return null;
}

/**
 * The config key a reader is called with, as written, or undefined where it
 * is called with no argument, or null where the key is not a string literal.
 */
function configKey(call) {
  if (call.arguments.length === 0) {
    return undefined;
  }
  const arg = call.arguments[0];
  if (arg.type === 'Literal' && typeof arg.value === 'string') {
    return arg.value;
  }
  if (arg.type === 'TemplateLiteral' && arg.expressions.length === 0) {
    return arg.quasis[0].value.cooked;
  }
  return null;
}

function isRequestConfigKey(key) {
  return typeof key === 'string' &&
    REQUEST_CONFIG_KEYS.has(key.split('.')[0]);
}

function create(context) {
  const filename = context.filename ?? context.getFilename();
  const rel = relativePath(filename);
  if (!isChecked(rel)) {
    return {};
  }
  const sourceCode = context.sourceCode ?? context.getSourceCode();
  // local names bound to an import from a file under src/
  const coreBindings = new Set();
  // local names bound to an import from src/tdlScope.js
  const scopedBindings = new Set();
  // nodes already reported, so one read is reported once
  const reported = new Set();

  function report(node, messageId, data) {
    if (reported.has(node)) {
      return;
    }
    reported.add(node);
    context.report({ node, messageId, data });
  }

  function referencesOf(declarator) {
    return sourceCode.getDeclaredVariables(declarator)
      .flatMap(variable => variable.references)
      .filter(reference => reference.isRead());
  }

  function checkConfigRead(member, name, prefix) {
    const call = callOf(member);
    if (call == null) {
      return;
    }
    if (CONFIG_READERS.has(name)) {
      const key = configKey(call);
      if (key === undefined || isRequestConfigKey(key)) {
        report(call, prefix === 'pbjs' ? 'globalRead' : 'config', {
          name: prefix === 'pbjs' ? `${name}(${key ?? ''})` : name,
          key: key ?? ''
        });
      }
    } else if (name === 'getBidderConfig' && call.arguments.length === 0) {
      report(call, 'bidderConfig');
    }
  }

  /**
   * Checks one use of the pbjs global: a getGlobal() call, or a read of a
   * variable that holds it.
   */
  function checkGlobal(node) {
    const read = memberOf(node);
    if (read && isTypeCheck(read.member)) {
      return;
    }
    if (read) {
      if (read.name === 'getConfig' || read.name === 'readConfig') {
        checkConfigRead(read.member, read.name, 'pbjs');
      } else if (GLOBAL_READS.has(read.name)) {
        report(read.member, 'globalRead', { name: read.name });
      }
      return;
    }
    const value = outer(node);
    const parent = value.parent;
    if (parent.type === 'VariableDeclarator' && parent.init === value &&
      parent.id.type === 'Identifier') {
      referencesOf(parent).forEach(ref => checkGlobal(ref.identifier));
      return;
    }
    if (parent.type === 'AssignmentPattern' && parent.right === value &&
      parent.left.type === 'Identifier') {
      const variable = variableOf(parent.left);
      (variable ? variable.references : [])
        .filter(reference => reference.isRead())
        .forEach(ref => checkGlobal(ref.identifier));
      return;
    }
    if ((parent.type === 'CallExpression' && parent.callee !== value) ||
      parent.type === 'NewExpression' ||
      (parent.type === 'Property' && parent.value === value) ||
      (parent.type === 'AssignmentExpression' && parent.right === value) ||
      parent.type === 'ReturnStatement' ||
      parent.type === 'ArrayExpression') {
      report(value, 'globalWhole');
    }
  }

  function checkImport(specifier, file) {
    const imported = specifier.type === 'ImportSpecifier'
      ? (specifier.imported.name ?? specifier.imported.value)
      : null;
    const namespace = specifier.type !== 'ImportSpecifier';
    referencesOf(specifier).forEach(({ identifier }) => {
      const read = memberOf(identifier);
      switch (file) {
        case SCOPED_ACCESSORS:
          break;
        case 'src/tdlControl':
          if (VERSION_READS.has(imported)) {
            report(identifier, 'version', { name: imported });
          } else if (namespace && read && VERSION_READS.has(read.name)) {
            report(read.member, 'version', { name: read.name });
          }
          break;
        case 'src/auctionManager':
          if (imported === 'auctionManager') {
            report(identifier, 'auctionManager');
          }
          break;
        case 'src/events':
          if (namespace && read && EVENT_READS.has(read.name)) {
            report(read.member, 'event', { name: read.name });
          } else if (!namespace && EVENT_READS.has(imported)) {
            report(identifier, 'event', { name: imported });
          }
          break;
        case 'src/targeting':
          if (read && /^get/.test(read.name ?? '')) {
            report(read.member, 'targeting', { name: read.name });
          }
          break;
        case 'src/adapterManager':
          if (read && ADAPTER_MANAGER_READS.has(read.name)) {
            report(read.member, 'adapterManager', { name: read.name });
          }
          break;
        case 'src/config':
          if (read) {
            checkConfigRead(read.member, read.name, 'config');
          }
          break;
        case 'src/prebidGlobal':
          if (imported === 'getGlobal') {
            const call = outer(identifier).parent;
            if (call.type === 'CallExpression' && call.callee === outer(identifier)) {
              checkGlobal(call);
            } else {
              report(identifier, 'globalWhole');
            }
          }
          break;
      }
    });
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

  function isGetHookCall(node) {
    return node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      node.callee.name === 'getHook' &&
      coreBindings.has('getHook');
  }

  return {
    Program(program) {
      program.body
        .filter(node => node.type === 'ImportDeclaration' &&
          node.importKind !== 'type')
        .forEach(node => {
          const file = coreFile(filename, String(node.source.value).trim());
          if (file === SCOPED_ACCESSORS) {
            node.specifiers.forEach(specifier =>
              scopedBindings.add(specifier.local.name));
          }
          if (file == null || file === SCOPED_ACCESSORS) {
            return;
          }
          node.specifiers
            .filter(specifier => specifier.importKind !== 'type')
            .forEach(specifier => {
              coreBindings.add(specifier.local.name);
              checkImport(specifier, file);
            });
        });
    },
    CallExpression(call) {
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
        const object = sourceCode.getText(callee.object);
        if (/auction/i.test(object) && object !== 'auctionManager' &&
          !isScoped(callee.object, 0)) {
          report(call, 'auction', { name });
        }
      }
    },
    MemberExpression(member) {
      if (propertyName(member) === '_pbjsGlobals') {
        report(member, 'globalsByName');
      }
    }
  };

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
    return depth < MAX_ASSIGNMENT_DEPTH && def.type === 'Variable' &&
      def.node.init != null && isScoped(def.node.init, depth + 1);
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
    return depth < MAX_ASSIGNMENT_DEPTH && def.type === 'Variable' &&
      def.node.init != null && root === node &&
      isCoreHook(def.node.init, depth + 1);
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
  SCOPED_ACCESSORS
};
