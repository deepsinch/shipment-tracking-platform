import { describe, expect, it } from "vitest";

import {
  isAlreadyShown,
  isVersionShown,
  parseRealtimeClientEvent,
  type RealtimeClientEvent,
} from "./realtime-events";

describe("parseRealtimeClientEvent", () => {
  it("parses each event kind", () => {
    expect(parseRealtimeClientEvent('{"kind":"resync"}')).toEqual({ kind: "resync" });
    expect(
      parseRealtimeClientEvent(
        '{"kind":"shipment_changed","shipmentId":"s1","reason":"status","version":3}',
      ),
    ).toEqual({ kind: "shipment_changed", shipmentId: "s1", reason: "status", version: 3 });
    expect(
      parseRealtimeClientEvent(
        '{"kind":"position","shipmentId":"s1","lat":51.2,"lng":4.4,"recordedAt":"2026-10-31T12:00:00.000Z"}',
      ),
    ).toEqual({
      kind: "position",
      shipmentId: "s1",
      lat: 51.2,
      lng: 4.4,
      recordedAt: "2026-10-31T12:00:00.000Z",
    });
  });

  it("accepts a change without a version (a server older than this client)", () => {
    expect(
      parseRealtimeClientEvent('{"kind":"shipment_changed","shipmentId":"s1","reason":"status"}'),
    ).toEqual({ kind: "shipment_changed", shipmentId: "s1", reason: "status" });
  });

  it("drops a version that is not an integer rather than trusting it", () => {
    expect(
      parseRealtimeClientEvent(
        '{"kind":"shipment_changed","shipmentId":"s1","reason":"status","version":"3"}',
      ),
    ).toEqual({ kind: "shipment_changed", shipmentId: "s1", reason: "status" });
  });

  it("keeps only the known fields", () => {
    expect(parseRealtimeClientEvent('{"kind":"resync","extra":1}')).toEqual({ kind: "resync" });
  });

  it.each([
    ["not JSON", "{"],
    ["null", "null"],
    ["an unknown kind", '{"kind":"deleted","shipmentId":"s1"}'],
    ["a change without an id", '{"kind":"shipment_changed","reason":"status"}'],
    ["an unknown reason", '{"kind":"shipment_changed","shipmentId":"s1","reason":"x"}'],
    [
      "a position with a string latitude",
      '{"kind":"position","shipmentId":"s1","lat":"51","lng":4,"recordedAt":"2026-10-31T12:00:00Z"}',
    ],
    [
      "a position with an invalid time",
      '{"kind":"position","shipmentId":"s1","lat":51,"lng":4,"recordedAt":"soon"}',
    ],
  ])("ignores %s", (_, data) => {
    expect(parseRealtimeClientEvent(data)).toBeNull();
  });
});

describe("isVersionShown", () => {
  it.each([
    [2, 3, true],
    [3, 3, true],
    [4, 3, false],
    [undefined, 3, false],
    [3, undefined, false],
  ])("a change at %s against a render at %s: shown is %s", (change, rendered, shown) => {
    expect(isVersionShown(change, rendered)).toBe(shown);
  });
});

describe("isAlreadyShown", () => {
  const rendered = { shipmentId: "s1", version: 3 };
  const changed = (shipmentId: string, version?: number): RealtimeClientEvent => ({
    kind: "shipment_changed",
    shipmentId,
    reason: "status",
    ...(version === undefined ? {} : { version }),
  });

  it("ignores a change at or below the rendered version, whoever made it", () => {
    expect(isAlreadyShown(changed("s1", 3), rendered)).toBe(true);
    expect(isAlreadyShown(changed("s1", 2), rendered)).toBe(true);
  });

  it("counts a change above the rendered version", () => {
    expect(isAlreadyShown(changed("s1", 4), rendered)).toBe(false);
  });

  it("leaves other shipments, positions and resyncs alone", () => {
    expect(isAlreadyShown(changed("s2", 1), rendered)).toBe(false);
    expect(
      isAlreadyShown(
        { kind: "position", shipmentId: "s1", lat: 1, lng: 2, recordedAt: "2026-10-31T12:00:00Z" },
        rendered,
      ),
    ).toBe(false);
    expect(isAlreadyShown({ kind: "resync" }, rendered)).toBe(false);
  });

  it("behaves as before without a version or without a rendered shipment", () => {
    expect(isAlreadyShown(changed("s1"), rendered)).toBe(false);
    expect(isAlreadyShown(changed("s1", 1), undefined)).toBe(false);
  });
});
