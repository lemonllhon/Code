import assert from "node:assert/strict";
import test from "node:test";
import { classifyOutputTokenRejection, measureOutputTokenRange } from "./output-token-probe.js";

test("measurement brackets a stable limit and respects the physical request budget", async () => {
  const values: number[] = [];
  const limit = 10000;
  const measured = await measureOutputTokenRange(async (value) => {
    values.push(value);
    return value <= limit ? "accepted" : "range";
  });
  assert.equal(measured.source, "measured");
  assert.ok(measured.source === "measured" && measured.acceptedThrough <= limit);
  assert.ok(measured.source === "measured" && measured.rejectedAt! > limit);
  assert.equal(values.length, 8);
  assert.equal(values.length, new Set(values).size);
});

test("unrelated rejection stops without inventing an upper limit", async () => {
  let attempts = 0;
  assert.deepEqual(
    await measureOutputTokenRange(async () => (++attempts === 1 ? "accepted" : "unknown")),
    { source: "measured", acceptedThrough: 1024 },
  );
  assert.equal(attempts, 2);
});

test("a small route can be bracketed below the initial candidate", async () => {
  const result = await measureOutputTokenRange(async (value) =>
    value <= 192 ? "accepted" : "range",
  );
  assert.ok(
    result.source === "measured" && result.acceptedThrough <= 192 && result.rejectedAt! > 192,
  );
});

test("range evidence must name the candidate field on a provider validation response", () => {
  const failure = (statusCode: number, message: string) =>
    Object.assign(new Error(message), {
      statusCode,
      [Symbol.for("vercel.ai.error.AI_APICallError")]: true,
      data: { error: { message } },
    });
  for (const field of ["max_tokens", "max_completion_tokens", "max_output_tokens"] as const)
    assert.equal(
      classifyOutputTokenRejection(failure(400, `${field} is outside the allowed range`), field),
      "range",
    );
  assert.equal(
    classifyOutputTokenRejection(
      failure(400, "service_tier must be default"),
      "max_completion_tokens",
    ),
    "unknown",
  );
  assert.equal(
    classifyOutputTokenRejection(
      failure(429, "max_tokens outside the allowed range"),
      "max_tokens",
    ),
    "unknown",
  );
  assert.equal(
    classifyOutputTokenRejection(failure(400, "max_tokens must be at least 16"), "max_tokens"),
    "unknown",
  );
  assert.deepEqual(
    classifyOutputTokenRejection(failure(400, "max_tokens must be at most 8192"), "max_tokens"),
    { reportedMaximum: 8192 },
  );
});

test("a declared range error guides measurement but cannot replace accepting n and rejecting n+1", async () => {
  const hits: number[] = [];
  const result = await measureOutputTokenRange(async (candidate) => {
    hits.push(candidate);
    return candidate <= 8192 ? "accepted" : { reportedMaximum: 8192 };
  });
  assert.deepEqual(hits, [1024, 4096, 16384, 8192, 8193]);
  assert.deepEqual(result, { source: "measured", acceptedThrough: 8192, rejectedAt: 8193 });
});
