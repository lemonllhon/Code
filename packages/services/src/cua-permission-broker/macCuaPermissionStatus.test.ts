import assert from "node:assert/strict";
import { test } from "node:test";
import type { CuaHelperHost } from "@lcode/lcode-cua/broker/server";
import { readMacCuaPermissionStatus } from "./macCuaPermissionStatus.js";

function fixture() {
  const events: unknown[][] = [];
  let captures = 0;
  const host = {
    generation: 4,
    async queryPermissionStatus() {
      return {
        grant_owner: "test.helper",
        accessibility: "granted",
        accessibility_probe: { ok: false, classification: "functional" },
        screen_recording: "denied",
        unused: "window title should stay private",
      } as const;
    },
    async queryScreenRecordingPreflight(): Promise<"granted" | "denied" | "unknown" | undefined> {
      return "granted";
    },
    async queryScreenCaptureProbe() {
      captures++;
      return { ok: true };
    },
  } satisfies Pick<
    CuaHelperHost,
    | "generation"
    | "queryPermissionStatus"
    | "queryScreenRecordingPreflight"
    | "queryScreenCaptureProbe"
  >;
  const logger = { info: (...args: unknown[]) => events.push(args) };
  return { events, host, logger, captures: () => captures };
}

test("passive settings read records resident and fresh grants without capturing pixels", async () => {
  const { events, host, logger, captures } = fixture();
  const result = await readMacCuaPermissionStatus(host, () => true, logger);
  assert.ok("accessibility" in result);
  assert.equal(result.accessibility, "granted");
  assert.equal(result.accessibilityProbeOk, false);
  assert.equal(result.screenRecording, "unknown");
  assert.equal(captures(), 0);
  assert.deepEqual(events[0]?.at(-1), {
    generation: 4,
    accessibility: "granted",
    accessibilityProbeOk: false,
    residentScreenRecording: "denied",
    freshScreenRecording: "granted",
    screenRecording: "unknown",
    screenCaptureProbeOk: null,
  });
});

test("a grant seen only by a fresh process cannot authorize a resident screenshot", async () => {
  const { host, logger, captures } = fixture();
  const result = await readMacCuaPermissionStatus(host, () => true, logger, {
    probeScreenCapture: true,
  });
  assert.ok("screenRecording" in result);
  assert.equal(result.screenRecording, "unknown");
  assert.equal(captures(), 0);
});

test("failed preflight preserves the resident result and records an unavailable sample", async () => {
  const { events, host, logger, captures } = fixture();
  host.queryScreenRecordingPreflight = async () => {
    throw new Error("preflight unavailable");
  };
  const result = await readMacCuaPermissionStatus(host, () => true, logger, {
    probeScreenCapture: true,
  });
  assert.ok("screenRecording" in result);
  assert.equal(result.screenRecording, "denied");
  assert.equal(captures(), 0);
  const fields = events[0]?.at(-1) as Record<string, unknown> | undefined;
  assert.ok(fields);
  assert.equal(fields.freshScreenRecording, null);
});

test("a disposed Helper cannot publish its permission result or start a capture", async () => {
  const { events, host, logger, captures } = fixture();
  let current = true;
  host.queryScreenRecordingPreflight = async () => {
    current = false;
    return "granted";
  };
  const result = await readMacCuaPermissionStatus(host, () => current, logger, {
    probeScreenCapture: true,
  });
  assert.equal(result.available, false);
  assert.equal(captures(), 0);
  assert.equal(events.length, 0);
});

test("an inconclusive fresh sample preserves the resident grant and remains visible in diagnostics", async () => {
  const { events, host, logger } = fixture();
  host.queryScreenRecordingPreflight = async () => "unknown";
  const result = await readMacCuaPermissionStatus(host, () => true, logger);
  assert.ok("screenRecording" in result);
  assert.equal(result.screenRecording, "denied");
  const fields = events[0]?.at(-1) as Record<string, unknown> | undefined;
  assert.ok(fields);
  assert.equal(fields.freshScreenRecording, "unknown");
});
