import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function readSource(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), "utf8");
}

test("workspace help menu keeps retired issue, product request, docs and community entries hidden", async () => {
  const source = await readSource("./WorkspaceHelpMenuButton.tsx");
  for (const id of [
    "workspaceHeader.help.issueReport",
    "workspaceHeader.help.productRequest",
    "workspaceHeader.help.productRequestDraft",
    "workspaceHeader.help.docs",
    "workspaceHeader.help.community",
  ]) {
    assert.equal(source.includes(id), false, id);
  }
});

test("the same feedback host serves settings and workspaces through the base service", async () => {
  const root = await readSource("../Root.tsx");
  const workspace = await readSource("../App.tsx");
  assert.equal(root.match(/<FeedbackHost\b/g)?.length, 1);
  assert.match(root, /<FeedbackHost feedbackService=\{services\.feedbackService\}/u);
  assert.doesNotMatch(workspace, /<FeedbackHost\b/u);
});

test("retired help menu action helper modules are removed", async () => {
  await assert.rejects(() => readSource("../../../lib/helpMenuActions.ts"), { code: "ENOENT" });
  await assert.rejects(() => readSource("../../../lib/exportLogsAction.ts"), { code: "ENOENT" });
});

test("feature request dialog and its store state are gone, feedback center keeps submit path", async () => {
  const store = await readSource("../../feedback/feedbackStore.ts");
  for (const token of ["featureRequestOpen", "openFeatureRequest"]) {
    assert.equal(store.includes(token), false, token);
  }
  // 问题上报能力保留：删除的只是帮助菜单入口，提交表单入口仍在。
  assert.match(store, /openSubmit/);
  assert.match(store, /openTickets/);

  const center = await readSource("../../feedback/FeedbackCenter.tsx");
  assert.equal(center.includes("FeatureRequestDialog"), false);
  assert.match(center, /FeedbackSubmitForm/);
});

test("native desktop help menu drops the feedback item but keeps export logs and resource manager", async () => {
  const source = await readSource(
    "../../../../../desktop/src/main/windows/desktopApplicationMenu.ts",
  );
  assert.equal(source.includes("helpFeedback"), false);
  assert.match(source, /desktopMenuMessageIds\.helpExportLogs/);
  assert.match(source, /desktopMenuMessageIds\.helpResourceManager/);
});
