import { tdlControl, tdlControlFactory } from 'src/tdlControl.js';

// Terms the test publisher has agreed with no module, so every element that
// names them is withheld from every module that reads it.
export const UNPAIRED_TERMS = 'https://terms.example/unpaired/1.txt';

/**
 * Puts a TDL rule in force for the length of the sandbox under which the
 * publisher has no pairs.
 *
 * @param {Object} sandbox the sinon sandbox the test restores
 */
export function withUnpairedRule(sandbox) {
  const rule = tdlControlFactory({
    dictionary: { [UNPAIRED_TERMS]: { 'publisher.example': [] } },
    pageDomain: () => 'www.publisher.example',
    deny: () => ({}),
    hostsForBidder: () => [],
  });
  sandbox.stub(tdlControl, 'versionFor').callsFake(rule.versionFor);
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
