import { install } from './devtoolsMcp.ts';

// eslint-disable-next-line prebid/no-unscoped-reads -- finds each global only to answer core's install sentinel, and reads no request data
window._pbjsGlobals.forEach((name) => {
  if (window[name] && window[name]._installDevtoolsMcp === true) {
    window[name]._installDevtoolsMcp = install;
  }
});
