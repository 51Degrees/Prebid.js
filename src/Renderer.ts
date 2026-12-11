import { loadExternalScript } from './adloader.js';
import {
  logError, logWarn, logMessage
} from './utils.js';
import { getGlobal } from './prebidGlobal.js';
import { MODULE_TYPE_PREBID } from './activities/modules.js';
import { defer, PbPromise } from './utils/promise.js';
import type { AdUnitCode, Identifier } from './types/common.d.ts';

const pbjsInstance = getGlobal();
const moduleCode = 'outstream';

export interface RendererConfig {
  /**
   * Returns the document the bid should be rendered into, given the bid, the document the bid was
   * requested from, and the document rendering was requested in.
   */
  documentResolver?: (bid: any, sourceDocument: Document, renderDocument: Document) => Document;
  [key: string]: unknown;
}

export interface RendererOptions {
  /**
   * URL of the external script that provides the render function.
   */
  url?: string;
  /**
   * Renderer configuration, passed through to the external script.
   */
  config?: RendererConfig;
  id?: Identifier;
  /**
   * Called once the external script is loaded; defaults to processing the command queue.
   */
  callback?: () => void;
  /**
   * True if the external script is already available, in which case commands run immediately.
   */
  loaded?: boolean;
  adUnitCode?: AdUnitCode;
  /**
   * True to render without waiting for the external script.
   */
  renderNow?: boolean;
  /** Whether this renderer requires a VAST URL instead of inline XML. */
  requiresVastUrl?: boolean;
}

type RenderFn = (...args: any[]) => void;

/**
 * A Renderer stores some functions which are used to render a particular Bid.
 * These are used in Outstream Video Bids, returned on the Bid by the adapter, and will
 * be used to render that bid unless the Publisher overrides them.
 */
export class Renderer {
  url: RendererOptions['url'];
  config: RendererOptions['config'];
  handlers: { [eventName: string]: () => void };
  id: RendererOptions['id'];
  renderNow: RendererOptions['renderNow'];
  requiresVastUrl: RendererOptions['requiresVastUrl'];
  adUnitCode: RendererOptions['adUnitCode'];
  loaded: RendererOptions['loaded'];
  cmd: (() => void)[];
  push: (func: () => void) => void;
  callback: () => void;
  /**
   * Renders the bid. The returned promise rejects if the renderer script fails to load,
   * or if the render function (including commands it gives to `push`) throws.
   */
  render: (...args: any[]) => Promise<void>;
  /**
   * Set by `executeRenderer`; not available before rendering is requested.
   */
  documentContext: Document | undefined;
  /**
   * Set by `setRender`; renderers that were installed without a render function do not have one.
   */
  _render: RenderFn | undefined;

  constructor(options: RendererOptions) {
    const { url, config, id, callback, loaded, adUnitCode, renderNow, requiresVastUrl } = options;
    this.url = url;
    this.config = config;
    this.handlers = {};
    this.id = id;
    this.renderNow = renderNow;
    this.requiresVastUrl = requiresVastUrl;
    this.adUnitCode = adUnitCode;

    // a renderer may push to the command queue to delay rendering until the
    // render function is loaded by loadExternalScript, at which point the the command
    // queue will be processed
    this.loaded = loaded;
    this.cmd = [];
    this.push = func => {
      if (typeof func !== 'function') {
        logError('Commands given to Renderer.push must be wrapped in a function');
        return;
      }
      this.loaded ? func() : this.cmd.push(func);
    };

    // bidders may override this with the `callback` property given to `install`
    this.callback = callback || (() => {
      this.loaded = true;
      this.process();
    });

    this.render = (...renderArgs) => {
      const rendered = defer<void>();
      let rethrow = false;
      const runRender = () => {
        try {
          if (this._render) {
            this._render(...renderArgs);
          } else {
            logWarn(`No render function was provided, please use .setRender on the renderer`);
          }
          rendered.resolve();
        } catch (e) {
          rendered.reject(e);
          if (rethrow) throw e;
        }
      };

      if (isRendererPreferredFromAdUnit(adUnitCode)) {
        logWarn(`External Js not loaded by Renderer since renderer url and callback is already defined on adUnit ${adUnitCode}`);
        runRender();
      } else if (renderNow) {
        runRender();
      } else {
        rethrow = true;
        this.cmd.unshift(runRender);
        // `this.callback` may be replaced by the bidder, so failures are tracked here rather than in it
        loadExternalScript(url, MODULE_TYPE_PREBID, moduleCode, {
          success: () => {
            try {
              if (typeof this.callback === 'function') {
                this.callback();
              } else {
                (this.callback as any)?.success?.();
              }
            } catch (e) {
              rendered.reject(e);
              throw e;
            }
          },
          error: (err) => {
            this.cmd = this.cmd.filter(cmd => cmd !== runRender);
            rendered.reject(err);
            (this.callback as any).error?.(err);
          }
        }, this.documentContext);
      }
      return rendered.promise;
    };
  }

  static install(options: RendererOptions): Renderer {
    const { url, config, id, callback, loaded, adUnitCode, renderNow, requiresVastUrl } = options;
    return new Renderer({ url, config, id, callback, loaded, adUnitCode, renderNow, requiresVastUrl });
  }

  getConfig(): RendererConfig | undefined {
    return this.config;
  }

  setRender(fn: RenderFn) {
    this._render = fn;
  }

  setEventHandlers(handlers: Renderer['handlers']) {
    this.handlers = handlers;
  }

  handleVideoEvent({ id, eventName }: { id?: Identifier, eventName: string }) {
    if (typeof this.handlers[eventName] === 'function') {
      this.handlers[eventName]();
    }

    logMessage(`Prebid Renderer event for id ${id} type ${eventName}`);
  }

  /*
   * Calls functions that were pushed to the command queue before the
   * renderer was loaded by `loadExternalScript`
   */
  process() {
    while (this.cmd.length > 0) {
      try {
        this.cmd.shift()();
      } catch (e) {
        logError(`Error processing Renderer command on ad unit '${this.adUnitCode}':`, e);
      }
    }
  }
}

/**
 * Checks whether creative rendering should be done by Renderer or not.
 */
export function isRendererRequired(renderer: Pick<Renderer, 'url' | 'renderNow'>) {
  return !!(renderer && (renderer.url || renderer.renderNow));
}

// The renderers bidders supplied on their bids, as core took the bids from them.
const fromBidders = new WeakSet<object>();
// The publisher's renderers, those core built from the publisher's renderer
// definitions.
const fromPublisher = new WeakSet<object>();

/**
 * Notes a renderer as the publisher's, as core builds one from the publisher's
 * definition, so it never counts as a bidder's.
 */
export function markPublisherRenderer(renderer: unknown) {
  if (renderer != null && typeof renderer === 'object') {
    fromPublisher.add(renderer);
  }
}

/**
 * Notes a renderer as one its bidder supplied, so it is handed its bidder's
 * version of the bid. Any other renderer, such as one from the ad unit or the
 * publisher's settings, isn't one receiver's, so it is handed the bid with
 * every labeled element left out. That holds where a bidder hands the
 * publisher's own renderer back on its bid too, or a copy with the same url
 * or render function.
 *
 * @param renderer the renderer on the bid
 * @param publisherOwn the publisher's renderers the bidder was handed, from the
 *        ad unit and its media types
 */
export function markBidderRenderer(renderer: unknown, publisherOwn: unknown[] = []) {
  if (renderer != null && typeof renderer === 'object' && !fromPublisher.has(renderer) && !publisherOwn.some((own) => samePublisherRenderer(renderer, own))) {
    fromBidders.add(renderer);
  }
}

// The function a renderer or a renderer definition renders with: the one set
// with setRender on a Renderer, and `render` on a definition.
function renderFnOf(renderer: any) {
  if (Object.prototype.hasOwnProperty.call(renderer, '_render')) {
    return renderer._render;
  }
  return renderer instanceof Renderer ? undefined : renderer.render;
}

// Whether a renderer on a bid is the publisher's: the same object, or one with
// the same url or the same render function, as a copy of it would have.
function samePublisherRenderer(renderer: any, own: any) {
  if (renderer === own) {
    return true;
  }
  if (own == null || typeof own !== 'object') {
    return false;
  }
  const fn = renderFnOf(own);
  return (own.url != null && renderer.url === own.url) || (typeof fn === 'function' && renderFnOf(renderer) === fn);
}

// The version of a bid a renderer is handed, which core sets at load, see
// `src/tdlControl.js`.
let renderedVersion: (bid: any, fromBidder: boolean) => any = (bid) => bid;

/**
 * Sets how a renderer is handed the bid it renders.
 */
export function versionRenderedBidsWith(version: (bid: any, fromBidder: boolean) => any) {
  renderedVersion = version;
}

/**
 * The version of `bid` that `renderer` is handed.
 */
export function renderedBidFor(renderer: unknown, bid: any) {
  return renderedVersion(bid, renderer != null && typeof renderer === 'object' && fromBidders.has(renderer) && !fromPublisher.has(renderer)) ?? {};
}

// The write scope a renderer is handed the bid it renders in, which core sets
// at load, see `src/tdlControl.js`. Without the rule it is handed the bid.
type RenderedScope = { version: any, mergeBack: () => void };
let renderedScope: (bid: any, fromBidder: boolean) => RenderedScope = (bid) => ({ version: bid, mergeBack() {} });

/**
 * Sets the write scope a renderer is handed the bid it renders in.
 */
export function scopeRenderedBidsWith(scope: (bid: any, fromBidder: boolean) => RenderedScope) {
  renderedScope = scope;
}

/**
 * Render the bid returned by the adapter
 * @param renderer Renderer object installed by adapter
 * @param bid Bid response
 * @param doc context document of bid
 */
export function executeRenderer(renderer: Renderer, bid: any, doc?: Document): Promise<void> {
  // Until a labeled element has been seen on the page, the renderer is handed
  // the bid itself where it may have all of it, as without the rule. After
  // that it is handed its own copy. Where it is handed a copy, what it writes
  // to the parts it can see is taken back into the bid as the call returns, and
  // again once the render has run, for a render queued until the renderer's
  // script loads.
  const scope = renderedScope(bid, renderer != null && typeof renderer === 'object' && fromBidders.has(renderer) && !fromPublisher.has(renderer));
  const handed = scope.version ?? {};
  let rendered;
  try {
    let docContext = null;
    if (renderer.config && renderer.config.documentResolver) {
      docContext = renderer.config.documentResolver(handed, document, doc);// a user provided callback, which should return a Document, and expect the parameters; bid, sourceDocument, renderDocument
    }
    if (!docContext) {
      docContext = document;
    }
    renderer.documentContext = docContext;
    rendered = renderer.render(handed, renderer.documentContext);
  } finally {
    scope.mergeBack();
  }
  return PbPromise.resolve(rendered).then((result) => {
    scope.mergeBack();
    return result;
  }, (error) => {
    scope.mergeBack();
    throw error;
  });
}

function isRendererPreferredFromAdUnit(adUnitCode: AdUnitCode) {
  const adUnits = pbjsInstance.adUnits;
  const adUnit = adUnits.find(adUnit => {
    return adUnit.code === adUnitCode;
  });

  if (!adUnit) {
    return false;
  }

  // renderer defined at adUnit level
  const adUnitRenderer = adUnit?.renderer;
  const hasValidAdUnitRenderer = !!(adUnitRenderer && adUnitRenderer.url && adUnitRenderer.render);

  // renderer defined at adUnit.mediaTypes level
  const mediaTypeRenderer = adUnit?.mediaTypes?.video?.renderer;
  const hasValidMediaTypeRenderer = !!(mediaTypeRenderer && mediaTypeRenderer.url && mediaTypeRenderer.render);

  return !!(
    (hasValidAdUnitRenderer && !(adUnitRenderer.backupOnly === true)) ||
    (hasValidMediaTypeRenderer && !(mediaTypeRenderer.backupOnly === true))
  );
}
