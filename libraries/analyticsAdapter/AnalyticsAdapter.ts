import { EVENTS } from '../../src/constants.js';
import { noCredsAjax as ajax } from '../../src/ajax.js';
import { deepClone, isPlainObject, logError, logMessage } from '../../src/utils.js';
import * as events from '../../src/events.js';
import { config } from '../../src/config.js';
import { tdlScope } from '../../src/tdlScope.js';
import { carryLabels } from '../../src/tdlDerived.js';
import { recordCopy } from '../../src/tdlLiveView.js';
import { MODULE_TYPE_ANALYTICS } from '../../src/activities/modules.js';

// A deep copy of an adapter's version of an event, as it is when the event is
// handed over, so what core or another module writes to the payload later
// doesn't reach an adapter that keeps it. It is core's deepClone, which copies
// lists and the enumerable properties of objects and keeps the terms of
// derived values, with the properties a version holds that aren't enumerable,
// such as a bid's userIdAsEids, put back as they read now. `value` holds the
// payload and its labels, and each list and object of the copy down to
// RECORDED_LEVELS below the payload is recorded against core's, so core maps
// a copy the adapter hands back, such as a bid to triggerBilling, to its own
// object. Where the adapter already holds a live view of a list or object at
// those levels, as one its hook was handed, it gets that view in place of a
// copy, so it finds the object it keyed on again.
function copyAtHandOff(value, heldViewOf: (data: any) => any = () => undefined) {
  const copied = deepClone(value);
  completeCopy(value, copied, new Set(), -1, heldViewOf);
  return copied;
}

// How many levels below an event's payload the copy's lists and objects are
// recorded: the payload's own properties or items, and theirs, so a bid that
// is the payload, a property of it or an item of one of its lists maps back.
const RECORDED_LEVELS = 2;

// Completes the copy `to` of `from`, and gives what goes in its place, which
// is the adapter's held view of `from` where it has one and `to` otherwise.
function completeCopy(from, to, seen, level, heldViewOf) {
  if (from == null || typeof from !== 'object' || to == null || typeof to !== 'object') {
    return to;
  }
  if (level >= 0 && level <= RECORDED_LEVELS) {
    const held = heldViewOf(from);
    if (held !== undefined) {
      return held;
    }
  }
  if (seen.has(from)) {
    return to;
  }
  seen.add(from);
  const complete = (item, key) => {
    const put = completeCopy(item, to[key], seen, level + 1, heldViewOf);
    if (put !== to[key]) {
      to[key] = put;
    }
  };
  if (Array.isArray(from)) {
    if (level <= RECORDED_LEVELS) {
      recordCopy(to, from);
    }
    from.forEach(complete);
    return to;
  }
  if (!isPlainObject(from)) {
    return to;
  }
  if (level <= RECORDED_LEVELS) {
    recordCopy(to, from);
  }
  const keys = Object.keys(from);
  const names = Object.getOwnPropertyNames(from);
  if (names.length !== keys.length) {
    names.forEach((key) => {
      if (Object.getOwnPropertyDescriptor(from, key).enumerable) {
        return;
      }
      let item;
      try {
        item = from[key];
      } catch (e) {
        return;
      }
      Object.defineProperty(to, key, { value: deepClone(item), enumerable: false, writable: true, configurable: true });
    });
  }
  keys.forEach((key) => complete(from[key], key));
  return to;
}

export const _internal = {
  ajax,
  copyAtHandOff,
};
const ENDPOINT = 'endpoint';
const BUNDLE = 'bundle';
const LABELS_KEY = 'analyticsLabels';

type AnalyticsType = typeof ENDPOINT | typeof BUNDLE;

const labels = {
  internal: {},
  publisher: {},
};

let allLabels = {};

config.getConfig(LABELS_KEY, (cfg) => {
  labels.publisher = cfg[LABELS_KEY];
  allLabels = combineLabels();
});

export function setLabels(internalLabels) {
  labels.internal = internalLabels;
  allLabels = combineLabels();
};

// A label made from labeled data carries its terms into the combined labels.
const combineLabels = () => Object.values(labels).reduce((acc, curr) => {
  const combined = { ...acc, ...curr };
  carryLabels(acc, combined);
  carryLabels(curr, combined);
  return combined;
}, {});

export const DEFAULT_INCLUDE_EVENTS = Object.values(EVENTS)
  .filter(ev => ev !== EVENTS.AUCTION_DEBUG);

let debounceDelay = 100;

/**
 * Set the delay analytics adapters wait for events to stop coming before tracking them.
 * @returns the previous delay, so that it can be restored
 */
export function setDebounceDelay(delay) {
  const previous = debounceDelay;
  debounceDelay = delay;
  return previous;
}

export type AnalyticsProvider = string;

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface AnalyticsProviderConfig {
  /**
   * Adapter-specific config types - to be extended in the adapters
   */
}

export type DefaultOptions = {
  /**
   * Sampling rate, expressed as a number between 0 and 1. Data is collected only on this ratio of browser sessions.
   * Defaults to 1
   */
  sampling?: number;
};

export type AnalyticsConfig<P extends AnalyticsProvider> = (
    P extends keyof AnalyticsProviderConfig ? AnalyticsProviderConfig[P] : { [key: string]: unknown }
    ) & {
    /**
     * Analytics adapter code
     */
      provider: P;
      /**
       * Event whitelist; if provided, only these events will be forwarded to the adapter
       */
      includeEvents?: (keyof events.Events)[];
      /**
       * Event blacklist; if provided, these events will not be forwarded to the adapter
       */
      excludeEvents?: (keyof events.Events)[];
      /**
       * Adapter specific options, on top of the ones every adapter takes.
       *
       * Providers that declare `options` in AnalyticsProviderConfig use the type they declared
       * there; anything else takes an open bag.
       */
      options?: P extends keyof AnalyticsProviderConfig
        ? (AnalyticsProviderConfig[P] extends { options: infer O } ? O & DefaultOptions : Record<string, unknown>)
        : Record<string, unknown>
    };

/**
 * Configuration for any one provider - the type it declared, or the open-ended shape for providers
 * that declared none. Mapping over the declared providers keeps each one's options to itself;
 * naming them as a type argument (`AnalyticsConfig<keyof AnalyticsProviderConfig>`) instantiates
 * with a union, and intersects every provider's options with every other provider's.
 */
export type SomeAnalyticsConfig =
  { [P in keyof AnalyticsProviderConfig]: AnalyticsConfig<P> }[keyof AnalyticsProviderConfig]
  | AnalyticsConfig<AnalyticsProvider>;

type AnalyticsAdapterOptions = {
  analyticsType?: AnalyticsType;
  /**
   * Opt in to sending queued events when the page is hidden or unloaded (`pagehide`, or `visibilitychange`
   * to hidden), for example after a same-tab ad click. Without it, events reach `track` after a short debounce,
   * and those still queued when the page goes away are lost.
   *
   * When set, `track` is called synchronously for every queued event while the page is going away, followed by
   * the adapter's `onPageHide`, if it has one. Only opt in if `track` is cheap and synchronous, and sends with
   * `navigator.sendBeacon` or `keepalive` (or only buffers events that `onPageHide` sends that way).
   */
  flushOnPageHide?: boolean;
  url?: string;
  global?: string;
  handler?: any;
};

type AnalyticsEvent = {
  eventType: keyof events.Events;
  args: events.Events[keyof events.Events][0];
  labels?: Record<string, unknown>;
  callback?: any;
};

export type AnalyticsAdapterInstance<PROVIDER extends AnalyticsProvider = AnalyticsProvider> = {
  track: (arg: AnalyticsEvent) => void;
  enqueue: (arg: AnalyticsEvent) => void;
  enableAnalytics: (config?: AnalyticsConfig<PROVIDER>) => void;
  disableAnalytics: () => void;
  getAdapterType: () => AnalyticsType | undefined;
  getGlobal: () => string | undefined;
  getHandler: () => any;
  getUrl: () => string | undefined;
  enabled: boolean;
  _oldEnable?: (config?: AnalyticsConfig<PROVIDER>) => void;
  /**
   * Optional hook for adapters created with `flushOnPageHide: true`. Called when the page is hidden or unloaded
   * (`pagehide`, or `visibilitychange` to hidden), after events still waiting in the queue have been passed to `track`.
   * Adapters that hold events (for example, to send them in batches) can use it to send them before the page goes away.
   */
  onPageHide?: () => void;
};

type AnalyticsAdapterConstructor = new <PROVIDER extends AnalyticsProvider>(options: AnalyticsAdapterOptions) => AnalyticsAdapterInstance<PROVIDER>;

export default function AnalyticsAdapter<PROVIDER extends AnalyticsProvider>(options: AnalyticsAdapterOptions): AnalyticsAdapterInstance<PROVIDER> {
  if (!new.target) {
    return new (AnalyticsAdapter as unknown as AnalyticsAdapterConstructor)<PROVIDER>(options);
  }

  const { url, analyticsType, global, handler, flushOnPageHide = false } = options;

  const queue = [];
  let handlers;
  let reads;
  let enabled = false;
  let sampled = true;
  let provider: PROVIDER;
  let lastTrackedEvent = null;
  let lastQueuedEvent = null;
  let pageHideListener = null;

  const emptyQueue = (() => {
    let running = false;
    let timer;
    const clearQueue = () => {
      if (!running) {
        running = true; // needed to avoid recursive re-processing when analytics event handlers trigger other events
        try {
          let i = 0;
          let notDecreasing = 0;
          while (queue.length > 0) {
            i++;
            const len = queue.length;
            queue.shift()();
            if (queue.length >= len) {
              notDecreasing++;
            } else {
              notDecreasing = 0;
            }
            if (notDecreasing >= 10) {
              logError('Detected probable infinite loop, discarding events', queue);
              queue.length = 0;
              return;
            }
          }
          logMessage(`${provider} analytics: processed ${i} events`);
        } finally {
          running = false;
        }
      }
    };
    const cancel = () => {
      if (timer != null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const flush = () => {
      cancel();
      clearQueue();
    };
    return Object.assign(function () {
      cancel();
      debounceDelay === 0 ? clearQueue() : timer = setTimeout(clearQueue, debounceDelay);
    }, { cancel, flush });
  })();

  return Object.defineProperties({
    track: _track,
    enqueue: _enqueue,
    enableAnalytics: _enable,
    disableAnalytics: _disable,
    getAdapterType: () => analyticsType,
    getGlobal: () => global,
    getHandler: () => handler,
    getUrl: () => url
  }, {
    enabled: {
      get: () => enabled
    }
  }) as AnalyticsAdapterInstance<PROVIDER>;

  function _track(arg) {
    const { eventType, args } = arg;

    if (this.getAdapterType() === BUNDLE) {
      (window[global] as any)(handler, eventType, args);
    }

    if (this.getAdapterType() === ENDPOINT) {
      _callEndpoint(arg);
    }
  }

  function _callEndpoint({ eventType, args, callback, labels = allLabels }) {
    _internal.ajax(url, callback, JSON.stringify({ eventType, args, labels }));
  }

  // The code the adapter is a receiver under for the TDL control. It is the
  // provider the page enabled the adapter as, which is also the code activity
  // controls see, or else the code the adapter was registered under. The pair
  // in the dictionary is therefore with the name the page enables, as it is for
  // a bidder code. An adapter with neither is not listed for anything, and the
  // empty code matches no entry of the dictionary.
  function receiverName(adapter: { code?: string }) {
    return provider ?? adapter.code ?? '';
  }

  // The adapter's own reads of the events and of what core hands it, each
  // giving the adapter's version under the code it is a receiver under.
  function readsOf(adapter) {
    reads = reads || tdlScope(MODULE_TYPE_ANALYTICS, () => receiverName(adapter));
    return reads;
  }

  // The adapter's group's version of the payload, without the elements that
  // name terms it may not have, and of the labels, as some are made from
  // labeled data. Adapters that may have the same elements share one version,
  // built once for the event. A payload that is itself such an element is not
  // handed over at all.
  function versionsOf(adapter, args): { skip?: boolean; labels?: Record<string, unknown>; args?: any } {
    let seen = readsOf(adapter).versionOf(args);
    if (seen === undefined && args !== undefined) {
      return { skip: true };
    }
    const ownLabels = readsOf(adapter).versionOf(allLabels) ?? {};
    if (Object.keys(ownLabels).length > 0) {
      const version = seen;
      seen = {
        [LABELS_KEY]: ownLabels,
        ...seen,
      };
      recordCopy(seen, version);
    }
    return { labels: ownLabels, args: seen };
  }

  function _enqueue({ eventType, args, sequence }) {
    if (sequence != null && (lastQueuedEvent == null || sequence > lastQueuedEvent)) {
      lastQueuedEvent = sequence;
    }
    // The adapter is handed a copy of its version taken now, as the event is
    // handed over, which shares no list or plain object with core, except a
    // live view the adapter already holds (copyAtHandOff). That holds
    // even where nothing in the event is withheld from the adapter, as a
    // labeled element may be written into the payload later.
    // Where the version or its copy can't be taken, as for a payload that refers
    // back to itself, the adapter isn't handed the event, and an error is logged.
    let handed = null;
    try {
      handed = versionsOf(this, args);
      if (handed != null && !handed.skip) {
        // Where labels are set, the payload is wrapped in an object of the
        // adapter's own, which is copied, as it is no object of core's.
        const wrapper = Object.keys(handed.labels).length > 0 ? handed.args : undefined;
        const reads = readsOf(this);
        const copied = copyAtHandOff({ labels: handed.labels, args: handed.args }, (data) => data === wrapper ? undefined : reads.heldViewOf(data));
        handed.labels = copied.labels;
        handed.args = copied.args;
      }
    } catch (e) {
      logError(`${provider} analytics: ${eventType} not handed over, as its copy could not be taken`, e);
      return;
    }
    queue.push(() => {
      if (lastTrackedEvent == null || sequence > lastTrackedEvent) {
        lastTrackedEvent = sequence;
      }
      const { skip, labels: ownLabels, args: seen } = handed;
      if (skip) {
        return;
      }
      this.track({ eventType, labels: ownLabels, args: seen });
    });
    emptyQueue();
  }

  function _enable(config: AnalyticsConfig<PROVIDER>) {
    provider = config?.provider;

    if (typeof config === 'object' && typeof config.options === 'object') {
      sampled = typeof (config.options as any).sampling === 'undefined' || Math.random() < parseFloat((config.options as any).sampling);
    } else {
      sampled = true;
    }

    if (sampled) {
      readsOf(this);
      const trackedEvents: Set<keyof events.Events> = (() => {
        const { includeEvents = DEFAULT_INCLUDE_EVENTS, excludeEvents = [] } = (config || {});
        return new Set(
          Object.values(EVENTS)
            .filter(ev => includeEvents.includes(ev))
            .filter(ev => !excludeEvents.includes(ev))
        );
      })();

      // first send all events fired before enableAnalytics called
      reads.events.getEvents()
        .filter(({ sequence }) => lastTrackedEvent == null || sequence > lastTrackedEvent)
        .forEach(event => {
          if (!event || !trackedEvents.has(event.eventType)) {
            return;
          }
          const { eventType, args, sequence } = event;
          _enqueue.call(this, { eventType, args, sequence });
        });

      // Next register event listeners to send data immediately
      handlers = Object.fromEntries(
        Array.from(trackedEvents)
          .map((ev) => {
            const handler = ({ eventType, sequence, args }) => {
              // the event bus calls the handlers it collected when the event was emitted, so this one
              // can still run after an earlier handler for the same event has disabled analytics
              if (enabled) {
                this.enqueue({ eventType, args, sequence });
              }
            };
            reads.events.listen(ev, handler);
            return [ev, handler];
          })
      );

      // A navigation (such as a same-tab ad click) can unload the page before the debounce timer fires;
      // adapters that opt in send what's queued when the page is hidden.
      if (flushOnPageHide) {
        pageHideListener = (ev: Event) => {
          if (ev.type === 'visibilitychange' && document.visibilityState !== 'hidden') return;
          emptyQueue.flush();
          if (typeof this.onPageHide === 'function') {
            try {
              this.onPageHide();
            } catch (e) {
              logError(`${provider} analytics: error in onPageHide`, e);
            }
          }
        };
        window.addEventListener('pagehide', pageHideListener);
        document.addEventListener('visibilitychange', pageHideListener);
      }
    } else {
      logMessage(`Analytics adapter for "${global}" disabled by sampling`);
    }

    // finally set this function to return log message, prevents multiple adapter listeners
    this._oldEnable = this.enableAnalytics;
    this.enableAnalytics = function _enable() {
      return logMessage(`Analytics adapter for "${global}" already enabled, unnecessary call to \`enableAnalytics\`.`);
    };
    enabled = true;
  }

  function _disable() {
    Object.entries(handlers || {}).forEach(([event, handler]: any) => {
      reads.events.off(event, handler);
    });
    if (pageHideListener != null) {
      window.removeEventListener('pagehide', pageHideListener);
      document.removeEventListener('visibilitychange', pageHideListener);
      pageHideListener = null;
    }
    // discard events that are still waiting to be tracked, and count them as tracked so that they are not
    // replayed if analytics is enabled again - the same as events that adapters had already buffered
    queue.length = 0;
    emptyQueue.cancel();
    if (lastQueuedEvent != null && (lastTrackedEvent == null || lastQueuedEvent > lastTrackedEvent)) {
      lastTrackedEvent = lastQueuedEvent;
    }
    // undo only what _enable did: if it never ran, enableAnalytics may be an adapter's own (validating) override
    if (this._oldEnable) {
      this.enableAnalytics = this._oldEnable;
    }
    enabled = false;
  }
}
