import { tdlControl, tdlControlFactory } from 'src/tdlControl.js';
import { getGlobal } from 'src/prebidGlobal.js';

// Terms the test publisher has agreed only with the receivers a test names,
// so every element that names them is withheld from every other module.
export const UNPAIRED_TERMS = 'https://terms.example/unpaired/1.txt';

/**
 * Puts a TDL rule in force for the length of the sandbox under which the
 * publisher is paired, for UNPAIRED_TERMS, with the receivers given and no
 * others.
 *
 * @param {Object} sandbox the sinon sandbox the test restores
 * @param {string[]} [receivers] receiver codes such as 'analytics:agma'
 */
export function withRule(sandbox, receivers = []) {
  const rule = tdlControlFactory({
    dictionary: { [UNPAIRED_TERMS]: { 'publisher.example': receivers } },
    pageDomain: () => 'www.publisher.example',
    deny: () => ({}),
    hostsForBidder: () => [],
  });
  sandbox.stub(tdlControl, 'versionFor').callsFake(rule.versionFor);
  sandbox.stub(tdlControl, 'liveScopeFor').callsFake(rule.liveScopeFor);
  sandbox.stub(tdlControl, 'liveViewFor').callsFake(rule.liveViewFor);
  sandbox.stub(tdlControl, 'liveResolveFor').callsFake(rule.liveResolveFor);
}

/**
 * Puts a TDL rule in force for the length of the sandbox under which the
 * publisher has no pairs.
 *
 * @param {Object} sandbox the sinon sandbox the test restores
 */
export function withUnpairedRule(sandbox) {
  withRule(sandbox, []);
}

/**
 * A copy of an object that names the unpaired terms.
 *
 * @param {Object} data the object to label
 * @returns {Object} the labeled copy
 */
export function labeled(data) {
  return { ...data, ext: { ...(data.ext || {}), tdl: [UNPAIRED_TERMS] } };
}

/**
 * Gives a call or property of the pbjs global a test value for the length of
 * the sandbox, whether or not the global has it in this test run.
 *
 * @param {Object} sandbox the sinon sandbox the test restores
 * @param {string} name the call or property
 * @param {*} value its value for the test
 */
export function onGlobal(sandbox, name, value) {
  const pbjs = getGlobal();
  if (Object.prototype.hasOwnProperty.call(pbjs, name)) {
    sandbox.replace(pbjs, name, value);
  } else {
    sandbox.define(pbjs, name, value);
  }
}
