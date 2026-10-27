import assert from "node:assert/strict";
import test from "node:test";
import { localTtftDetailSchema, localTtftPreparationName } from "./localTtft.js";

test("request preparation subdivisions remain valid strict v1 details", () => {
  const detail = localTtftDetailSchema.parse({
    id: "prepare:4:request_auth",
    stage: "request_assembly",
    start: 10,
    end: 20,
    source: "cli",
  });
  assert.equal(localTtftPreparationName(detail), "request_auth");
  assert.equal(
    localTtftPreparationName({ ...detail, id: "prepare:5:capability_exposure" }),
    "capability_exposure",
  );
  assert.equal(
    localTtftPreparationName({ ...detail, id: "prepare:5:unknown-private-value" }),
    "request_assembly",
  );
  assert.equal(localTtftPreparationName({ ...detail, stage: "context" }), "context");
});
