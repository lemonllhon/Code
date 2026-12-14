import assert from "node:assert/strict";
import test from "node:test";
import { createWorkflowToolOperationAdmission } from "./workflow-tool-operation-admission.js";

const cwd = process.cwd();
const file = (toolName: string, file_path: string, readOnly = false) => ({
  toolName,
  toolInput: { file_path },
  readOnly,
  sideEffectScope: readOnly ? ("none" as const) : ("workspace" as const),
  workingDirectory: cwd,
  workspaceRoot: cwd,
});

test("same-file writes wait while disjoint files and readers proceed", async () => {
  const gate = createWorkflowToolOperationAdmission();
  const releaseFirst = await gate.acquire(file("Edit", "package.json"));
  let admittedSame = false;
  const same = gate.acquire(file("Write", "./package.json")).then((release) => {
    admittedSame = true;
    return release;
  });
  const releaseOther = await gate.acquire(file("Write", "pnpm-lock.yaml"));
  const releaseReader = await gate.acquire(file("Read", "mise.toml", true));
  await Promise.resolve();
  assert.equal(admittedSame, false);
  releaseOther();
  releaseReader();
  releaseFirst();
  (await same)();
  assert.equal(admittedSame, true);
});

test("unknown workspace writes wait for all file readers, but two readers coexist", async () => {
  const gate = createWorkflowToolOperationAdmission();
  const releaseRead = await gate.acquire(file("Read", "package.json", true));
  const releaseRead2 = await gate.acquire(file("Read", "package.json", true));
  let admitted = false;
  const shell = gate
    .acquire({
      ...file("Bash", "untrusted"),
      toolInput: { command: "echo > some-file" },
    })
    .then((release) => {
      admitted = true;
      return release;
    });
  await Promise.resolve();
  assert.equal(admitted, false);
  releaseRead();
  await Promise.resolve();
  assert.equal(admitted, false);
  releaseRead2();
  (await shell)();
  assert.equal(admitted, true);
});

test("aborting a queued operation removes it without blocking later requests", async () => {
  const gate = createWorkflowToolOperationAdmission();
  const releaseFirst = await gate.acquire(file("Write", "package.json"));
  const controller = new AbortController();
  const queued = gate.acquire({ ...file("Read", "package.json", true), signal: controller.signal });
  controller.abort();
  await assert.rejects(queued, /cancelled/);
  releaseFirst();
  (await gate.acquire(file("Edit", "package.json")))();
});

test("active unknown-path shell write does not starve concurrent readers, while still serializing writes", async () => {
  const gate = createWorkflowToolOperationAdmission();
  const releaseShell = await gate.acquire({
    ...file("Bash", "untrusted"),
    toolInput: { command: "pnpm --dir packages/web exec node --test" },
  });

  // 运行中的未知路径 Bash 不再阻塞兄弟只读角色的 Read / Grep / 只读 Bash
  const releaseRead = await gate.acquire(file("Read", "package.json", true));
  const releaseGrep = await gate.acquire({
    toolName: "Grep",
    toolInput: { pattern: "foo" },
    readOnly: true,
    sideEffectScope: "none",
    workingDirectory: cwd,
    workspaceRoot: cwd,
  });
  const releaseReadOnlyBash = await gate.acquire({
    toolName: "Bash",
    toolInput: { command: "git log -n 5" },
    readOnly: true,
    sideEffectScope: "none",
    workingDirectory: cwd,
    workspaceRoot: cwd,
  });

  // 但并发写操作（Edit / 另一条写 Bash）依然必须等待当前 Bash 释放。
  let editAdmitted = false;
  const pendingEdit = gate.acquire(file("Edit", "package.json")).then((release) => {
    editAdmitted = true;
    return release;
  });
  let secondBashAdmitted = false;
  const pendingBash = gate
    .acquire({
      ...file("Bash", "untrusted"),
      toolInput: { command: "echo hi > out.txt" },
    })
    .then((release) => {
      secondBashAdmitted = true;
      return release;
    });

  await Promise.resolve();
  assert.equal(editAdmitted, false);
  assert.equal(secondBashAdmitted, false);

  releaseRead();
  releaseGrep();
  releaseReadOnlyBash();
  releaseShell();

  // Edit 与第二条写 Bash 必须互斥：先放行其中一个，释放后再放行另一个（不依赖 realpath 与同步 Bash 的入队先后）。
  const firstWinner = await Promise.race([
    pendingEdit.then((release) => ({ kind: "edit" as const, release })),
    pendingBash.then((release) => ({ kind: "bash" as const, release })),
  ]);
  if (firstWinner.kind === "edit") {
    assert.equal(editAdmitted, true);
    assert.equal(secondBashAdmitted, false);
    firstWinner.release();
    (await pendingBash)();
    assert.equal(secondBashAdmitted, true);
  } else {
    assert.equal(secondBashAdmitted, true);
    assert.equal(editAdmitted, false);
    firstWinner.release();
    (await pendingEdit)();
    assert.equal(editAdmitted, true);
  }
});

test("non-Bash unknown-path writes (ApplyPatch) still block readers, while queued writes behind active Bash do not starve readers", async () => {
  const gate = createWorkflowToolOperationAdmission();

  // 1. 运行中的 ApplyPatch（非 Bash 的未知路径文件写）必须阻止并发只读，避免撕裂读
  const releasePatch = await gate.acquire({
    toolName: "ApplyPatch",
    toolInput: { patch: "*** Begin Patch\n*** End Patch" },
    readOnly: false,
    sideEffectScope: "workspace",
    workingDirectory: cwd,
    workspaceRoot: cwd,
  });
  let readDuringPatch = false;
  const pendingReadDuringPatch = gate
    .acquire(file("Read", "package.json", true))
    .then((release) => {
      readDuringPatch = true;
      return release;
    });
  await Promise.resolve();
  assert.equal(readDuringPatch, false, "ApplyPatch must serialize with concurrent Read");
  releasePatch();
  (await pendingReadDuringPatch)();
  assert.equal(readDuringPatch, true);

  // 2. 长耗时 Bash 运行中，第二名写者（Edit）排队在其后时，新到达的只读 Grep 不应被该排队写者反过来卡死
  const releaseShell = await gate.acquire({
    ...file("Bash", "untrusted"),
    toolInput: { command: "pnpm test" },
  });
  let editAdmitted = false;
  const pendingEdit = gate.acquire(file("Edit", "package.json")).then((release) => {
    editAdmitted = true;
    return release;
  });
  await Promise.resolve();
  assert.equal(editAdmitted, false);

  const releaseGrep = await gate.acquire({
    toolName: "Grep",
    toolInput: { pattern: "admission" },
    readOnly: true,
    sideEffectScope: "none",
    workingDirectory: cwd,
    workspaceRoot: cwd,
  });
  releaseGrep();
  assert.equal(editAdmitted, false);

  releaseShell();
  (await pendingEdit)();
  assert.equal(editAdmitted, true);
});
