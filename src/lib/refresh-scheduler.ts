import { isVersionShown } from "./realtime-events";

/** `change`: something is known to have changed. `resync`: the stream (re)connected; maybe not. */
export type RequestKind = "change" | "resync";

export type RefreshScheduler = {
  /**
   * Something changed: refresh soon. Requests within the debounce window share one refresh.
   * `"resync"` means a (re)connection, which says the page may be stale, not that it is: the
   * refresh still runs, but it never raises the notice (see `createRefreshScheduler`).
   *
   * A `change` may carry the `version` the shipment has after it. If the page already shows that
   * version (`renderedVersion`) the change is ignored entirely, now and when the refresh falls
   * due: the page cannot be behind it.
   */
  request(kind?: RequestKind, version?: number): void;
  /** The user may have stopped editing (input cleared, form reset): run a deferred refresh. */
  release(): void;
  /** The user submitted: their action re-renders the page, so drop the deferred refresh. */
  dismiss(): void;
  /** The user asked for the latest data, accepting that unsaved input is lost. */
  refreshNow(): void;
  /**
   * This tab's own submission started. Its Server Action revalidates the page itself, so
   * realtime requests caused by it are already handled and never show the notice.
   */
  submitStarted(): void;
  /** The own submission finished (the form remounted). A grace period follows, for late events. */
  submitSettled(): void;
  /** The page changed (forms remounted): if nothing blocks any more, end a deferral. */
  recheck(): void;
  dispose(): void;
};

export type RefreshSchedulerOptions = {
  refresh: () => void;
  /** True while refreshing would wipe something the user typed. */
  isBlocked: () => boolean;
  /** Called when a refresh is deferred (true) or the deferral ends (false). */
  onDeferredChange: (deferred: boolean) => void;
  /**
   * The version of the shipment the page currently shows, if it shows exactly one. Read at every
   * decision, because a revalidated page moves it. Version-anchored recognition of echoes: it
   * holds however late an event arrives, which a time window cannot promise.
   */
  renderedVersion?: () => number | undefined;
  debounceMs?: number;
  /** How long after an own submission settles that realtime requests still count as its echo. */
  graceMs?: number;
  /** Safety cap: a submission that never settles (a validation error keeps the form) ends here. */
  maxInFlightMs?: number;
};

/**
 * Turns realtime invalidations into page refreshes without refresh storms or lost input.
 *
 * - A request starts a short window; every request inside it joins the same refresh. The window
 *   is not extended, so a steady stream of changes still refreshes about every `debounceMs`.
 * - When the window ends while the user has unsaved input (`isBlocked`), the refresh is deferred
 *   instead: a refresh would remount the version-keyed forms and wipe what they typed. The page
 *   shows a notice; the refresh runs once the input is gone, or when the user asks for it.
 * - A change that carries a version the page already shows is not a change at all (see
 *   `request`): it neither refreshes nor raises the notice, whoever caused it. The own-write
 *   window below remains as the fallback for the moment between the user's commit and the
 *   revalidated render, when the rendered version is still the old one, and for pages that
 *   show many shipments (no single version).
 * - Only a `change` raises that notice. A `resync` (every connection of the stream starts with
 *   one, including the page's first, a few hundred milliseconds after load) is not evidence that
 *   anything changed: when input blocks a refresh requested by resyncs alone, it waits silently
 *   and runs when the input is gone. Raising the notice there told users about updates that did
 *   not exist, and flaked `own-submit.spec.ts` whenever the first field was touched right after
 *   a page load.
 */
export function createRefreshScheduler({
  refresh,
  isBlocked,
  onDeferredChange,
  renderedVersion,
  debounceMs = 300,
  graceMs = 3_000,
  maxInFlightMs = 10_000,
}: RefreshSchedulerOptions): RefreshScheduler {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deferred = false;
  let inFlight = false;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let capTimer: ReturnType<typeof setTimeout> | undefined;
  /** A request arrived during the own-write window; at most one refresh is queued for its end. */
  let queued = false;
  /** The refresh being collected or deferred includes a `resync`. */
  let resyncSeen = false;
  /** ... a `change` that carried no version, so nothing can show it is already on the page. */
  let unversionedChange = false;
  /** ... changes that carried a version: the highest one. */
  let changeVersion: number | undefined;
  /** Input blocked a refresh that only resyncs asked for: it runs when the input is gone. */
  let quietlyDeferred = false;

  const setDeferred = (next: boolean) => {
    if (next === deferred) return;
    deferred = next;
    onDeferredChange(next);
  };

  /** A pending change the page does not show yet (judged now: the page may have moved on). */
  const hasNewChange = () =>
    unversionedChange ||
    (changeVersion !== undefined && !isVersionShown(changeVersion, renderedVersion?.()));

  const clearPending = () => {
    resyncSeen = false;
    unversionedChange = false;
    changeVersion = undefined;
  };

  const ownWindowOpen = () => inFlight || graceTimer !== undefined;

  /** The collected requests are due: refresh, or wait for the input that blocks it. */
  const run = () => {
    const newChange = hasNewChange();
    if (!newChange && !resyncSeen) {
      // Every change collected is on the page by now (the own submission's revalidation arrived).
      clearPending();
      quietlyDeferred = false;
      setDeferred(false);
      return;
    }
    if (isBlocked()) {
      if (newChange) setDeferred(true);
      else quietlyDeferred = true;
      return;
    }
    clearPending();
    quietlyDeferred = false;
    refresh();
  };

  /** The input that blocked a deferred refresh is gone: end the deferral and refresh. */
  const settleDeferral = () => {
    clearPending();
    quietlyDeferred = false;
    setDeferred(false);
    refresh();
  };

  const endWindow = () => {
    graceTimer = undefined;
    if (!queued) return;
    queued = false;
    run();
  };

  const fire = () => {
    timer = undefined;
    if (ownWindowOpen()) {
      queued = true;
      return;
    }
    run();
  };

  return {
    request(kind = "change", version) {
      if (kind === "resync") {
        resyncSeen = true;
      } else {
        if (isVersionShown(version, renderedVersion?.())) return;
        if (version === undefined) unversionedChange = true;
        else changeVersion = Math.max(changeVersion ?? version, version);
        // A change turns a quiet wait into a regular request: the notice, if input still blocks.
        quietlyDeferred = false;
      }
      if (ownWindowOpen()) {
        queued = true;
        return;
      }
      timer ??= setTimeout(fire, debounceMs);
    },
    release() {
      if (!(deferred || quietlyDeferred) || isBlocked()) return;
      settleDeferral();
    },
    dismiss() {
      quietlyDeferred = false;
      clearPending();
      setDeferred(false);
    },
    submitStarted() {
      inFlight = true;
      clearTimeout(graceTimer);
      graceTimer = undefined;
      clearTimeout(capTimer);
      capTimer = setTimeout(() => this.submitSettled(), maxInFlightMs);
      setDeferred(false);
    },
    submitSettled() {
      if (!inFlight) return;
      inFlight = false;
      clearTimeout(capTimer);
      capTimer = undefined;
      graceTimer = setTimeout(endWindow, graceMs);
    },
    recheck() {
      if ((deferred || quietlyDeferred) && !isBlocked()) settleDeferral();
    },
    refreshNow() {
      queued = false;
      clearPending();
      quietlyDeferred = false;
      clearTimeout(timer);
      timer = undefined;
      setDeferred(false);
      refresh();
    },
    dispose() {
      clearTimeout(timer);
      clearTimeout(graceTimer);
      clearTimeout(capTimer);
      timer = undefined;
      graceTimer = undefined;
      capTimer = undefined;
    },
  };
}
