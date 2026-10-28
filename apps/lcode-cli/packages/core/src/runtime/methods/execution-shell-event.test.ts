import assert from "node:assert/strict";
import test from "node:test";
import {
  SessionEventType,
  type ExecutionShellSelection,
  type TraceContext,
} from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import { createEvent } from "./events.js";

test("TurnStarted records a detached copy of the adopted Shell without IO or setting writes", () => {
  const shell: ExecutionShellSelection = {
    display: { name: "bash" },
    path: "/fixture/bin/bash",
    dialect: "posix",
    source: "auto-detected",
  };
  const runtime = {
    sessionId: "fixture",
    getSessionShellSelection: () => shell,
  } as unknown as AgentRuntimeInternal;
  const event = createEvent.call(
    runtime,
    SessionEventType.TurnStarted,
    { turnNumber: 1, input: "fixture" },
    { traceId: "fixture-trace" } as TraceContext,
  );
  const payload = event.payload as { executionShell: { name: string; path: string } };
  assert.equal(payload.executionShell.name, "bash");
  shell.display.name = "changed";
  shell.path = "/fixture/changed";
  assert.equal(payload.executionShell.name, "bash");
  assert.equal(payload.executionShell.path, "/fixture/bin/bash");
});
