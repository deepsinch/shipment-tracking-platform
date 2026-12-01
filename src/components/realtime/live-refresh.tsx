"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  isAlreadyShown,
  type RealtimeClientEvent,
  type RenderedShipment,
} from "@/lib/realtime-events";
import { createRefreshScheduler, type RefreshScheduler } from "@/lib/refresh-scheduler";
import { hasUnsavedInput, UNSAVED_GUARD_ATTRIBUTE } from "@/lib/unsaved-input";

import { useRealtime } from "./realtime-provider";

/** How long a burst of changes is collected into one refresh. */
const DEBOUNCE_MS = 300;

/**
 * Keeps a server-rendered page current: re-renders it (`router.refresh()`) when the realtime
 * stream says its data changed, and on every (re)connection, since changes made while
 * disconnected were not announced.
 *
 * - With `shipmentId`, only changes to that shipment count (a detail page); without it, any
 *   change the user may see (a list; the server already filtered the stream).
 * - A page that shows one shipment passes the `version` it rendered. A change at or below it is
 *   already on screen and is ignored entirely, whoever made it and whenever it arrives (the
 *   user's own echo included); only a higher version is news. See `isAlreadyShown`.
 * - Positions never refresh a page: they come every few seconds per shipment and are applied
 *   in place by the components that show them (`useLivePosition`).
 * - Bursts are collected into one refresh, and a refresh waits while a guarded form has unsaved
 *   input (see `createRefreshScheduler` and `UNSAVED_GUARD_ATTRIBUTE`), with a notice offering
 *   the latest data.
 * - `alsoOn` adds events of the caller's choosing (the live map refreshes for the first position
 *   of a shipment it does not know yet).
 * - Next hides, rather than unmounts, a page you navigate away from. While hidden it does not
 *   listen, so it refreshes when it is shown again.
 */
export function LiveRefresh({
  shipmentId,
  version,
  alsoOn,
}: {
  shipmentId?: string;
  /** The shipment's version as this page rendered it (with `shipmentId`). */
  version?: number;
  alsoOn?: (event: RealtimeClientEvent) => boolean;
}) {
  const router = useRouter();
  const [deferred, setDeferred] = useState(false);
  const schedulerRef = useRef<RefreshScheduler | null>(null);
  const wasHidden = useRef(false);
  // What the page shows right now. Updated after each render, read at every decision: a
  // revalidated page re-renders this component with the new version without remounting it.
  const renderedRef = useRef<RenderedShipment | undefined>(undefined);
  useEffect(() => {
    renderedRef.current =
      shipmentId !== undefined && version !== undefined ? { shipmentId, version } : undefined;
  }, [shipmentId, version]);

  useEffect(() => {
    const scheduler = createRefreshScheduler({
      refresh: () => router.refresh(),
      isBlocked: () => hasUnsavedInput(document),
      renderedVersion: () => renderedRef.current?.version,
      onDeferredChange: setDeferred,
      debounceMs: DEBOUNCE_MS,
    });
    schedulerRef.current = scheduler;
    if (wasHidden.current) scheduler.request();

    const release = () => scheduler.release();

    // Own submissions: the Server Action revalidates the page itself, so the realtime echo of our
    // own write must not raise the notice. A guarded form is keyed by `version`, so it is removed
    // from the document when the revalidated page arrives: that is the settle signal (a
    // `pending` flag lives inside each form's component and is not visible from here).
    let submitted: HTMLFormElement | null = null;
    const dismiss = (event: Event) => {
      scheduler.dismiss();
      const form = event.target instanceof HTMLFormElement ? event.target : null;
      // (Not checking `defaultPrevented`: React cancels the native submit of every action form.)
      if (!form?.hasAttribute(UNSAVED_GUARD_ATTRIBUTE)) return;
      submitted = form;
      scheduler.submitStarted();
    };
    const observer = new MutationObserver(() => {
      if (submitted && !submitted.isConnected) {
        submitted = null;
        scheduler.submitSettled();
      }
      scheduler.recheck();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("input", release);
    document.addEventListener("reset", release);
    document.addEventListener("submit", dismiss);

    return () => {
      wasHidden.current = true;
      document.removeEventListener("input", release);
      document.removeEventListener("reset", release);
      document.removeEventListener("submit", dismiss);
      observer.disconnect();
      scheduler.dispose();
      schedulerRef.current = null;
      setDeferred(false);
    };
  }, [router]);

  useRealtime((event: RealtimeClientEvent) => {
    // A resync only says the page may be stale (the stream's first one arrives right after every
    // page load), so it never raises the "updated while you were editing" notice.
    if (event.kind === "resync") {
      schedulerRef.current?.request("resync");
      return;
    }
    const relevant =
      (event.kind === "shipment_changed" && (!shipmentId || event.shipmentId === shipmentId)) ||
      alsoOn?.(event) === true;
    if (!relevant || isAlreadyShown(event, renderedRef.current)) return;
    schedulerRef.current?.request(
      "change",
      event.kind === "shipment_changed" ? event.version : undefined,
    );
  });

  return (
    // Kept in the accessibility tree while empty (a live region must exist before it changes), but
    // out of the layout flow so it adds no gap. The notice itself is pinned to the bottom of the
    // viewport: the user is usually scrolled down to the form it is about, especially on a phone.
    <div role="status" className="empty:absolute">
      {deferred && (
        <div className="fixed inset-x-4 bottom-4 z-40 mx-auto flex max-w-xl flex-col gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 shadow-lg sm:flex-row sm:items-center sm:justify-between dark:border-amber-800 dark:bg-amber-950 dark:text-amber-50">
          <p>
            This shipment was updated while you were editing. Your input is kept until you submit or
            load the latest version.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => schedulerRef.current?.refreshNow()}
          >
            Show latest
          </Button>
        </div>
      )}
    </div>
  );
}
