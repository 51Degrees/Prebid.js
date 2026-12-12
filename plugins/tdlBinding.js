const { relPath, isInDirectory, TEST_DIR, getFreeName, getModuleName, getMetadata, PREBID_ROOT } = require('./utils.js');
const t = require('@babel/core').types;
const osPath = require('path');
const fs = require('fs');

/**
 * Binds a module's reads of shared request data to the module, at build time,
 * so that each read gives the module its own version under the TDL rule with
 * no change to the module's source. It follows `callerContext.js`.
 *
 * In a file under `modules/` or `libraries/`, an import such as
 *
 *   import { config } from '../src/config.js';
 *
 * becomes
 *
 *   import { config as __config0 } from '../src/config.js';
 *   import { bindReads as __bindReads0 } from '../src/tdlBinding.js';
 *   const __tdlReads0 = __bindReads0({"components": [["bidder", "example"]]});
 *   const config = __tdlReads0.config;
 *
 * The receivers come from the module's metadata, as for `callerContext.js`,
 * with the aliases of one party read as the first of them. A module with no
 * metadata is `prebid:<module>`, and a file under `libraries/`
 * reads as the bidder core is running (see `src/tdlBinding.js`). Core (`src/`)
 * and the tests are left as they are, and so is a file that imports
 * `src/tdlScope.js` or `src/tdlControl.js`, because it hands data on to other
 * modules and gives each its own version itself.
 */

// The shared objects, by the file that exports them, and for each export the
// view that takes its place. `*` is a namespace import.
const SHARED = {
  'src/config.js': { config: 'config' },
  'src/events.js': { '*': 'events', on: 'events.on', off: 'events.off', listen: 'events.listen', getEvents: 'events.getEvents' },
  'src/auctionManager.js': { auctionManager: 'auctionManager' },
  'src/targeting.js': { targeting: 'targeting' },
  'src/prebidGlobal.js': { getGlobal: 'getGlobal' },
};
const SELF_SCOPED = ['src/tdlScope.js', 'src/tdlControl.js'];
// The methods of core's hooks a module registers, finds and takes off its hook
// functions with.
const HOOK_METHODS = ['before', 'after', 'getHooks'];
const BINDING = 'src/tdlBinding.js';

const MODULES_DIR = osPath.join(PREBID_ROOT, 'modules');
const LIBRARIES_DIR = osPath.join(PREBID_ROOT, 'libraries');

// The module a file under `modules/` belongs to: its own name where
// `getModuleName` gives one, and otherwise the folder it is in.
function moduleOf(filename) {
  return getModuleName(filename) ?? osPath.relative(MODULES_DIR, filename).split(osPath.sep)[0];
}

/**
 * The receivers a file's reads are bound to, or null for a file that is left
 * as it is.
 */
function receiversOf(filename) {
  if (isInDirectory(filename, TEST_DIR)) return null;
  if (isInDirectory(filename, LIBRARIES_DIR)) {
    const library = osPath.relative(LIBRARIES_DIR, filename).split(osPath.sep)[0];
    return PREBID_JS.libraries.includes(library) ? null : { library: true };
  }
  if (!isInDirectory(filename, MODULES_DIR)) return null;
  const moduleName = moduleOf(filename);
  const metadata = getMetadata(moduleName);
  if (metadata != null && metadata.components.length > 0) {
    return receiversOfComponents(metadata.components);
  }
  if (AD_SERVER_MODULES[moduleName] != null) return { components: [AD_SERVER_MODULES[moduleName]] };
  return PREBID_JS.modules.includes(moduleName) ? null : { components: [['prebid', moduleName]] };
}

/**
 * The receivers of a module's components. Components of one type that declare
 * the same domain, or none, are aliases of one party, which the dictionary
 * pairs alike, so the module reads as its first component. Components that
 * differ in type or in domain each keep their place, and the module reads as
 * the bidder core is running where that is one of them (see
 * `src/tdlBinding.js`).
 */
function receiversOfComponents(components) {
  const receivers = components.map(({ componentType, componentName }) => [componentType, componentName]);
  const [first] = components;
  const oneParty = components.every(({ componentType, domain }) =>
    componentType === first.componentType && (domain ?? null) === (first.domain ?? null));
  return { components: oneParty ? receivers.slice(0, 1) : receivers };
}

// Prebid.js's own modules and shared libraries that send no request data out
// of Prebid.js. They work only in the page, for the publisher, so like core
// their reads are not bound and their hooks see the data as core does, and
// what they hand a receiver after core's filtering point is that receiver's
// version. Each was checked for
// ajax, fetch, sendBeacon, pixels, iframes, scripts and messages it sends, and
// a shared library takes the class of the modules that use it. rtdModule,
// userId and videoModule hand each receiver its own version themselves, so the
// plugin leaves them as they are. gptPreAuction, which hands user data
// segments to GPT, and the percentInView and vastTrackers libraries, which
// vendor modules use, are receivers, and so is any module or library not
// listed here.
// The modules that build what Prebid.js hands an ad server, such as its
// address for a video ad, which read as that ad server, the receiver core
// hands GPT's targeting to (`AD_SERVER` in `src/tdlControl.js`).
const AD_SERVER_MODULES = {
  gamAdServerVideo: ['adserver', 'gam'],
};

const PREBID_JS = {
  modules: [
    '_moduleMetadata', 'adChoices', 'bidResponseFilter', 'consentManagementGcm', 'consentManagementGpp',
    'consentManagementTcf', 'consentManagementUsp', 'currency', 'dataControllerModule', 'dchain', 'debugging',
    'dsaControl', 'fpdModule', 'multibid', 'nativeRendering', 'previousAuctionInfo', 'priceFloors', 'rules',
    's2sTesting', 'safeRendering', 'schain', 'sizeMapping', 'sizeMappingV2', 'storageControl',
  ],
  libraries: ['consentManagement'],
};

// Whether a file's hooks on core functions are bound: a module that is a party
// from its metadata, and any other module or library that isn't one of
// Prebid.js's own above, failing closed.
function bindsHooks(receivers, filename) {
  if (receivers.library) {
    const library = osPath.relative(LIBRARIES_DIR, filename).split(osPath.sep)[0];
    return !PREBID_JS.libraries.includes(library);
  }
  return receivers.components.every(([moduleType, moduleName]) =>
    moduleType !== 'prebid' || !PREBID_JS.modules.includes(moduleName));
}

// A module's own spec, test/spec/modules/<name>_spec.js, binds its getGlobal
// as the module does where the module hands the global object itself to code
// outside it, so that the global the spec reads is the same object the module
// hands on. Nothing else in a spec is bound, and a spec is bound only where
// its module file is bound itself.
const SPEC_MODULES_DIR = osPath.join(TEST_DIR, 'spec', 'modules');
const SPEC_SHARED = { 'src/prebidGlobal.js': { getGlobal: 'getGlobal' } };

function moduleFileOf(filename) {
  const rel = osPath.relative(SPEC_MODULES_DIR, filename);
  const match = /^([^/\\]+)_spec\.(js|ts|mjs)$/.exec(rel);
  if (match == null) return null;
  const name = match[1];
  return [`${name}.js`, `${name}.ts`, `${name}/index.js`, `${name}/index.ts`]
    .map((candidate) => osPath.join(MODULES_DIR, candidate))
    .find((candidate) => fs.existsSync(candidate)) ?? null;
}

function importsSelfScoped(filename) {
  const text = fs.readFileSync(filename, 'utf8');
  return SELF_SCOPED.some((file) => text.includes(file.replace(/\.js$/, '')));
}

// Whether a module hands the global object itself on, as a value: a bare
// getGlobal() call that is an object property's value, the right side of an
// assignment to a member, a call argument, a return value or an array item.
const handsGlobalOn = (() => {
  const cache = {};
  return function (filename) {
    if (!cache.hasOwnProperty(filename)) {
      const { parse } = require('@babel/parser');
      const traverse = require('@babel/traverse').default;
      const ast = parse(fs.readFileSync(filename, 'utf8'), { sourceType: 'module', plugins: ['typescript', 'jsx'] });
      const locals = new Set();
      ast.program.body.forEach((node) => {
        if (node.type === 'ImportDeclaration' && /prebidGlobal(\.js|\.ts)?$/.test(node.source.value)) {
          node.specifiers.forEach((s) => { if (s.imported?.name === 'getGlobal') locals.add(s.local.name); });
        }
      });
      let handed = false;
      traverse(ast, {
        CallExpression(path) {
          if (handed || path.node.callee.type !== 'Identifier' || !locals.has(path.node.callee.name)) return;
          let at = path;
          while (['TSAsExpression', 'ParenthesizedExpression', 'TSNonNullExpression'].includes(at.parent.type)) at = at.parentPath;
          const parent = at.parent;
          handed = (parent.type === 'ObjectProperty' && parent.value === at.node) ||
            (parent.type === 'AssignmentExpression' && parent.right === at.node && parent.left.type === 'MemberExpression') ||
            ((parent.type === 'CallExpression' || parent.type === 'NewExpression') && parent.arguments.includes(at.node)) ||
            parent.type === 'ReturnStatement' || parent.type === 'ArrayExpression';
        }
      });
      cache[filename] = handed;
    }
    return cache[filename];
  };
})();

/**
 * The receivers a module's own spec binds its hooks to, `x.before(fn)`,
 * `x.after(fn)` and `x.getHooks({hook})`, or null where the file is not a
 * module's own spec or its module does not hook core functions as a party.
 * Core holds the module's hook functions wrapped for its receiver, so the
 * spec finds them by the functions the module gave only through the same
 * binding, and a hook the spec adds is handed what the module's hook is
 * handed.
 */
/**
 * The receivers a module's own spec binds its getGlobal to, or null where the
 * file is not a module's own spec, its module is not bound, or its module
 * does not hand the global object itself on.
 */
function specHookReceiversOf(filename) {
  const moduleFile = moduleFileOf(filename);
  if (moduleFile == null || importsSelfScoped(moduleFile)) return null;
  const receivers = receiversOf(moduleFile);
  return receivers != null && bindsHooks(receivers, moduleFile) && /\.(before|after|getHooks)\(/.test(fs.readFileSync(moduleFile, 'utf8')) ? receivers : null;
}

function specReceiversOf(filename) {
  const moduleFile = moduleFileOf(filename);
  if (moduleFile == null || importsSelfScoped(moduleFile) || !handsGlobalOn(moduleFile)) return null;
  return receiversOf(moduleFile);
}

module.exports = function (api) {
  return {
    visitor: {
      // On exit, so that pbjsGlobals has already pointed every import at its
      // built `.js` file.
      Program: { exit(program, state) {
        const filename = state.filename;
        const moduleReceivers = receiversOf(filename);
        const specGlobal = moduleReceivers == null ? specReceiversOf(filename) : null;
        const specHooks = moduleReceivers == null ? specHookReceiversOf(filename) : null;
        const receivers = moduleReceivers ?? specGlobal ?? specHooks;
        if (receivers == null) return;
        const shared = moduleReceivers != null ? SHARED : specGlobal != null ? SPEC_SHARED : {};
        const hookMethods = moduleReceivers != null ? (bindsHooks(moduleReceivers, filename) ? HOOK_METHODS : [])
          : specHooks != null ? HOOK_METHODS : [];
        const relFilename = osPath.relative(PREBID_ROOT, filename);
        const imports = program.get('body').filter((path) => path.isImportDeclaration());
        if (imports.some((path) => path.node.source.value.endsWith('.ts'))) {
          throw new Error('tdlBinding must run after pbjsGlobals');
        }
        // A spec imports core by its bare path, as in 'src/prebidGlobal.js'.
        const sourceOf = (path) => Object.keys(SHARED).concat(SELF_SCOPED)
          .find((file) => path.node.source.value === relPath(filename, file) || path.node.source.value === file);
        if (imports.some((path) => SELF_SCOPED.includes(sourceOf(path)))) return;

        // A module that is a party hooks core functions as its receiver.
        let hooks = null;
        if (hookMethods.length > 0) {
          program.traverse({
            CallExpression(path) {
              const callee = path.node.callee;
              if (!t.isMemberExpression(callee) || callee.computed || !t.isIdentifier(callee.property) ||
                !hookMethods.includes(callee.property.name)) return;
              hooks = hooks ?? getFreeName(program, '__tdlHooks');
              path.replaceWith(t.callExpression(t.identifier(hooks),
                [callee.object, t.stringLiteral(callee.property.name), ...path.node.arguments]));
            }
          });
        }

        const replaced = [];
        imports.forEach((path) => {
          const file = sourceOf(path);
          if (file == null || !shared[file] || path.node.importKind === 'type') return;
          path.node.specifiers.forEach((specifier) => {
            if (specifier.importKind === 'type') return;
            let view;
            if (t.isImportNamespaceSpecifier(specifier)) {
              view = shared[file]['*'];
              if (view == null) {
                console.warn(`WARNING: '${relFilename}' imports * from '${file}', so its reads of it are not bound to the module and get no version under the TDL rule.`);
                return;
              }
            } else if (t.isImportSpecifier(specifier)) {
              view = shared[file][specifier.imported.name ?? specifier.imported.value];
            } else {
              console.warn(`WARNING: '${relFilename}' imports the default export of '${file}', so its reads of it are not bound to the module and get no version under the TDL rule.`);
              return;
            }
            if (view == null) return;
            const local = specifier.local.name;
            specifier.local.name = getFreeName(path, `__${local}`);
            replaced.push([local, view]);
          });
        });
        if (replaced.length === 0 && hooks == null) return;

        const statements = [];
        if (replaced.length > 0) {
          const bindReads = getFreeName(program, '__bindReads');
          const reads = getFreeName(program, '__tdlReads');
          statements.push(
            `import { bindReads as ${bindReads} } from '${relPath(filename, BINDING)}';`,
            `const ${reads} = ${bindReads}(${JSON.stringify(receivers)});`,
            ...replaced.map(([local, view]) => `const ${local} = ${reads}.${view};`),
          );
        }
        if (hooks != null) {
          const bindHooks = getFreeName(program, '__bindHooks');
          statements.push(
            `import { bindHooks as ${bindHooks} } from '${relPath(filename, BINDING)}';`,
            `const ${hooks} = ${bindHooks}(${JSON.stringify(receivers)});`,
          );
        }
        const nodes = api.parseSync(statements.join('\n'), { sourceType: 'module', configFile: false, babelrc: false }).program.body;
        if (imports.length > 0) {
          imports[imports.length - 1].insertAfter(nodes);
        } else {
          program.unshiftContainer('body', nodes);
        }
      } }
    }
  };
};

module.exports.receiversOf = receiversOf;
module.exports.receiversOfComponents = receiversOfComponents;
module.exports.specReceiversOf = specReceiversOf;
module.exports.specHookReceiversOf = specHookReceiversOf;
module.exports.bindsHooks = bindsHooks;
module.exports.PREBID_JS = PREBID_JS;
