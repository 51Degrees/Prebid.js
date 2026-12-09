import { install } from './devtoolsMcp.ts';

// eslint-disable-next-line prebid/no-unscoped-reads -- NOT DONE, read not yet moved to tdlScope
window._pbjsGlobals.forEach((name) => {
  if (window[name] && window[name]._installDevtoolsMcp === true) {
    window[name]._installDevtoolsMcp = install;
  }
});
