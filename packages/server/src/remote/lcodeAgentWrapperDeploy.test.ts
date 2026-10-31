import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalFixtureRemoteBackend } from "./remoteMiseDeploy.fixture.js";
import { buildRemoteAgentBundleWrapper } from "./lcodeAgentBundleWrapper.js";
import { deployRemoteAgentWrapper } from "./lcodeAgentWrapperDeploy.js";

test("WSL wrapper preserves source bytes through the common POSIX write/replace path", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-wrapper-boundary-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  class WslFixture extends LocalFixtureRemoteBackend {
    readonly kind = "wsl";
  }
  const backend = new WslFixture(join(root, "home"), { platform: "linux", arch: "x64" });
  const wrapper = "~/.lcode/server/agents/glm/lcode";
  await mkdir(backend.localPath("~/.lcode/server/agents/glm"), { recursive: true });
  const content = buildRemoteAgentBundleWrapper("glm");
  await deployRemoteAgentWrapper({ backend, content, remoteWrapperPath: wrapper });
  assert.equal(await backend.readFile(wrapper), content);
  assert.equal(await backend.exists(`${wrapper}.new`), false);
  assert.equal(
    backend.uploads.length,
    0,
    "the bootstrap boundary no longer needs a separate WSL upload path",
  );
});
