const { relPath, isInDirectory, TEST_DIR, getFreeName, getModuleName, getMetadata, PREBID_ROOT } = require('./utils.js');
const t = require('@babel/core').types;
const osPath = require('path');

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
  if (isInDirectory(filename, LIBRARIES_DIR)) return { library: true };
  if (!isInDirectory(filename, MODULES_DIR)) return null;
  const moduleName = moduleOf(filename);
  const metadata = getMetadata(moduleName);
  if (metadata != null && metadata.components.length > 0) {
    return receiversOfComponents(metadata.components);
  }
  return { components: [['prebid', moduleName]] };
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

module.exports = function (api) {
  return {
    visitor: {
      // On exit, so that pbjsGlobals has already pointed every import at its
      // built `.js` file.
      Program: { exit(program, state) {
        const filename = state.filename;
        const receivers = receiversOf(filename);
        if (receivers == null) return;
        const relFilename = osPath.relative(PREBID_ROOT, filename);
        const imports = program.get('body').filter((path) => path.isImportDeclaration());
        if (imports.some((path) => path.node.source.value.endsWith('.ts'))) {
          throw new Error('tdlBinding must run after pbjsGlobals');
        }
        const sourceOf = (path) => Object.keys(SHARED).concat(SELF_SCOPED)
          .find((file) => path.node.source.value === relPath(filename, file));
        if (imports.some((path) => SELF_SCOPED.includes(sourceOf(path)))) return;

        const replaced = [];
        imports.forEach((path) => {
          const file = sourceOf(path);
          if (file == null || !SHARED[file] || path.node.importKind === 'type') return;
          path.node.specifiers.forEach((specifier) => {
            if (specifier.importKind === 'type') return;
            let view;
            if (t.isImportNamespaceSpecifier(specifier)) {
              view = SHARED[file]['*'];
              if (view == null) {
                console.warn(`WARNING: '${relFilename}' imports * from '${file}', so its reads of it are not bound to the module and get no version under the TDL rule.`);
                return;
              }
            } else if (t.isImportSpecifier(specifier)) {
              view = SHARED[file][specifier.imported.name ?? specifier.imported.value];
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
        if (replaced.length === 0) return;

        const bindReads = getFreeName(program, '__bindReads');
        const reads = getFreeName(program, '__tdlReads');
        const statements = [
          `import { bindReads as ${bindReads} } from '${relPath(filename, BINDING)}';`,
          `const ${reads} = ${bindReads}(${JSON.stringify(receivers)});`,
        ].concat(replaced.map(([local, view]) => `const ${local} = ${reads}.${view};`));
        const nodes = api.parseSync(statements.join('\n'), { sourceType: 'module', configFile: false, babelrc: false }).program.body;
        imports[imports.length - 1].insertAfter(nodes);
      } }
    }
  };
};

module.exports.receiversOf = receiversOf;
module.exports.receiversOfComponents = receiversOfComponents;
