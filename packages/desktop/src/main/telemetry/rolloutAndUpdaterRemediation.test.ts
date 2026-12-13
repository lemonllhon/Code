import assert from "node:assert/strict";
import test from "node:test";
import { createSingleFeatureRollout } from "./singleFeatureRollout.js";
import {
  configureAutoUpdaterRuntimeDefaults,
  createAutoUpdateCheckDiagnosticTracker,
  isTransientAutoUpdateNetworkError,
} from "../updates/autoUpdaterRuntimeDefaults.js";

test("createSingleFeatureRollout applies failure backoff and deduplicates consecutive offline warnings", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000 });
  let fetches = 0;
  let shouldFail = true;
  const warns: string[] = [];
  const infos: string[] = [];

  const rollout = createSingleFeatureRollout({
    logTag: "renderer-action-trace",
    defaultValue: { enabled: false },
    cacheTtlMs: 3_600_000,
    failureBackoffMs: 300_000,
    resolveConfig: (payload) => payload as { enabled: boolean; configVersion?: string },
    fetchConfig: async () => {
      fetches += 1;
      if (shouldFail) throw new Error("net::ERR_CONNECTION_CLOSED");
      return { enabled: true, configVersion: "v2" };
    },
    logger: {
      warn: (msg) => warns.push(String(msg)),
      info: (msg) => infos.push(String(msg)),
    },
  });

  await rollout.refresh();
  assert.equal(fetches, 1);
  assert.equal(warns.length, 1);

  // Within 5-minute negative-cache backoff: 60s ticks do not hit network or log again.
  t.mock.timers.tick(60_000);
  await rollout.refresh();
  assert.equal(fetches, 1);
  assert.equal(warns.length, 1);

  // Past backoff while still offline: retries once, still suppresses duplicate consecutive warn.
  t.mock.timers.tick(250_000);
  await rollout.refresh();
  assert.equal(fetches, 2);
  assert.equal(warns.length, 1);

  // Network recovers -> logs info, resets failure streak; next offline episode logs warn once again.
  shouldFail = false;
  t.mock.timers.tick(300_001);
  const recovered = await rollout.refresh();
  assert.equal(recovered.enabled, true);
  assert.equal(infos.length, 1);

  shouldFail = true;
  t.mock.timers.tick(3_600_001);
  await rollout.refresh();
  assert.equal(warns.length, 2);
});

test("autoUpdater runtime defaults deduplicate check failure and downgrade background transient network errors to warn", () => {
  assert.equal(isTransientAutoUpdateNetworkError(new Error("net::ERR_NETWORK_CHANGED")), true);
  assert.equal(isTransientAutoUpdateNetworkError(new Error("net::ERR_QUIC_PROTOCOL_ERROR")), true);
  assert.equal(isTransientAutoUpdateNetworkError(new Error("SHA512 checksum mismatch")), false);

  const errors: string[] = [];
  const warns: string[] = [];
  const debugs: string[] = [];
  const updater = {
    autoDownload: true,
    disableDifferentialDownload: false,
    autoInstallOnAppQuit: true,
    logger: null as import("electron-updater").Logger | null,
  };
  configureAutoUpdaterRuntimeDefaults(
    updater,
    {
      info() {},
      warn: (...args) => warns.push(args.map(String).join(" ")),
      error: (...args) => errors.push(args.map(String).join(" ")),
      debug: (...args) => debugs.push(args.map(String).join(" ")),
    },
    "darwin",
  );

  // electron-updater internal logger.error for transient network drop does not emit extra [error].
  const transientErr = new Error("net::ERR_NETWORK_CHANGED");
  updater.logger?.error?.(transientErr);
  assert.equal(errors.length, 0);

  // Check tracker claims failure once across on("error") + checkForUpdates().catch and logs warn for background poll.
  const tracker = createAutoUpdateCheckDiagnosticTracker();
  tracker.begin(42, "poll");
  assert.equal(tracker.claimFailure(42), true);
  assert.equal(tracker.claimFailure(42), false);

  tracker.logFailure(
    {
      warn: (...args) => warns.push(args.map(String).join(" ")),
      error: (...args) => errors.push(args.map(String).join(" ")),
    },
    "error",
    transientErr,
    { checkId: 42, isInteractiveOrDownloading: false },
  );
  assert.equal(warns.length, 1);
  assert.equal(errors.length, 0);

  // Interactive check or non-network verification error still logs as error.
  tracker.logFailure(
    {
      warn: (...args) => warns.push(args.map(String).join(" ")),
      error: (...args) => errors.push(args.map(String).join(" ")),
    },
    "error",
    transientErr,
    { checkId: 42, isInteractiveOrDownloading: true },
  );
  assert.equal(errors.length, 1);
});
