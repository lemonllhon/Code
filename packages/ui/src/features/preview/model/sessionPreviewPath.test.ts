import test from "node:test";
import assert from "node:assert/strict";
import { resolveSessionPreviewPath } from "./sessionPreviewPath.js";
const member = (root: string, active: boolean) => ({
  memberId: root,
  repositoryId: root,
  bindingId: root,
  sourcePath: "/src/" + root,
  workspacePath: "/trees/" + root,
  active,
});
test("source links map into the active checkout, retired subfolders and ambiguous links stop", () => {
  const a = member("a", true);
  const members = [a, member("b", false), { ...member("a/old", false) }];
  assert.equal(
    resolveSessionPreviewPath({ path: "/src/a/config.yaml" }, members).path,
    "/trees/a/config.yaml",
  );
  assert.equal(
    resolveSessionPreviewPath({ path: "/trees/a/old/file" }, members).error,
    "sidePane.memberRemoved",
  );
  assert.equal(
    resolveSessionPreviewPath({ path: "/src/b/file" }, members).error,
    "sidePane.memberRemoved",
  );
  assert.equal(
    resolveSessionPreviewPath({ path: "/src/a/../../other" }, members).error,
    "sidePane.fileScopeUnknown",
  );
  assert.equal(
    resolveSessionPreviewPath({ path: "/src/ab/file" }, members).error,
    "sidePane.fileScopeUnknown",
  );
  assert.equal(
    resolveSessionPreviewPath({ path: "/src/a/file" }, [a, { ...a, workspacePath: "/other" }])
      .error,
    "sidePane.fileScopeUnknown",
  );
});
