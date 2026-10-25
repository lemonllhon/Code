import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SharedQuotaInput } from "@lcode/provider";
import { ApiKeySharedQuotaClient } from "./api-key-shared-client.js";
import { FileSharedQuotaCoordinator } from "./api-key-shared-quota.js";
import type { ApiKeyLease } from "./api-key-lease.js";

const LONG_REQUEST_MS = 60_000;
const PROBE_RETRY_DELAY_MS = 1_000;
const request = (attemptId: string, createdAt: number): SharedQuotaInput => ({
  providerId: "fixture",
  poolId: "team",
  keyId: "fixture",
  maxInFlight: 2,
  request: {
    attemptId,
    createdAt,
    scopeKey: "original-session",
    modelKey: "fixture",
    tokens: { total: 10, quality: "bound" },
  },
  windows: [
    {
      resourceId: "tokens",
      instanceId: "fixture-period",
      revision: 1,
      kind: "budget",
      quality: "fresh",
      unit: "tokens",
      remaining: 100,
      limit: 100,
    },
  ],
});

for (const scope of ["provider", "model"] as const)
  for (const physicalFirst of [false, true])
    for (const feedback of ["runner", "release"] as const)
      test(`long cancelled ${scope} probe drains with physicalFirst=${physicalFirst}, feedback=${feedback}`, async (t) => {
        const directory = await mkdtemp(join(tmpdir(), "lcode-shared-close-"));
        t.after(() => rm(directory, { recursive: true, force: true }));
        let now = 0;
        const owner = new FileSharedQuotaCoordinator(directory, { now: () => now });
        const failed = await owner.reserve(request("failed", now));
        await owner.dispatch(failed);
        await owner.usage(failed, {}, undefined, {
          outcome: "failed",
          statusCode: 503,
          rateLimitScope: scope,
          retryAfterMs: 0,
        });
        await owner.finish(failed);

        const client = new ApiKeySharedQuotaClient(owner);
        const controller = new AbortController();
        const lease = await client.prepare(
          "fixture",
          {
            key: { id: "fixture", apiKey: "synthetic" },
            sharedQuotaInput: request("cancelled-probe", now),
            observe() {},
            release() {},
            end() {},
          } as unknown as ApiKeyLease,
          controller.signal,
        );
        assert.equal(await lease.admit!(), true);
        now = LONG_REQUEST_MS;
        controller.abort();
        const report = () =>
          feedback === "runner" ? lease.observeUsage!({ outcome: "cancelled" }) : lease.release();
        if (physicalFirst) lease.end!(false);
        else report();
        await lease.flushRouting!();
        if (physicalFirst) report();
        else lease.end!(false);
        lease.release();
        await lease.flushRouting!();
        await client.drain();

        assert.equal(client.diagnostics().failedLeases, 0);
        const state = await owner.inspect("fixture", "team");
        assert.equal(state.inFlight, 0);
        assert.equal(state.resources[0]!.available, 80, "unknown cancelled usage is not refunded");
        now += PROBE_RETRY_DELAY_MS;
        const next = await owner.reserve(request("next-explicit-attempt", now));
        await owner.cancel(next);
      });
