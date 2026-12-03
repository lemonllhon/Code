import assert from "node:assert/strict";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { buildRemoteWorkspaceIdentity } from "@lcode/shared";
import { createCheckoutCoordinator, createWorktreeService, type WorktreeGitPort } from "./node.js";
import { fixture } from "./testFixture.js";

function withLegacyGitConstraints(port: WorktreeGitPort): WorktreeGitPort {
  return {
    async run(params) {
      if (params.args.includes("--path-format=absolute")) {
        return {
          stdout: "",
          stderr: "usage: git rev-parse --parseopt [<options>] -- [<args>...]\n",
          exitCode: 129,
        };
      }
      if (
        params.args[0] === "worktree" &&
        params.args[1] === "list" &&
        params.args.includes("-z")
      ) {
        return {
          stdout: "",
          stderr: "error: unknown switch `z'\nusage: git worktree list [<options>]\n",
          exitCode: 129,
        };
      }
      if (params.args[0] === "switch") {
        return {
          stdout: "",
          stderr: "git: 'switch' is not a git command. See 'git --help'.\n",
          exitCode: 1,
        };
      }
      return port.run(params);
    },
  };
}

test("older remote Git without --path-format=absolute, worktree list -z or git switch supports full worktree lifecycle", async (t) => {
  const f = await fixture(t);
  await f.command(f.repo, "branch", "release");
  const legacyGit = withLegacyGitConstraints(f.options.git);
  const coordinator = createCheckoutCoordinator({
    dataDir: f.options.dataDir,
    git: legacyGit,
  });
  const service = createWorktreeService({
    dataDir: f.options.dataDir,
    git: legacyGit,
    coordinator,
  });
  const remoteIdentity = buildRemoteWorkspaceIdentity(f.repo, {
    kind: "ssh",
    host: "legacy-linux.example.invalid",
    username: "dev",
    port: 22,
  });

  const capabilities = await service.getCapabilities({
    workspacePath: f.repo,
    workspaceIdentity: remoteIdentity,
  });
  assert.equal(capabilities.supported, true, capabilities.reason);
  assert.equal(capabilities.create, true, capabilities.reason);

  const binding = await service.prepare({
    workspacePath: f.repo,
    workspaceIdentity: remoteIdentity,
    taskId: "remote-legacy-task",
    requestId: "remote-legacy-req",
  });
  assert.equal(binding.status, "ready", binding.error);
  assert.ok(binding.workspaceIdentity?.startsWith("remote:ssh:"));

  const lease = await coordinator.acquire({
    workspacePath: binding.checkoutPath,
    ownerId: "legacy-writer",
  });
  await coordinator.release({ token: lease.token, ownerId: "legacy-writer" });

  // External linked worktree listing & attachment must also work via --porcelain fallback.
  const externalPath = join(f.root, "external-tree");
  await f.command(f.repo, "worktree", "add", "-b", "external-branch", externalPath, "main");
  const options = await service.getCreationOptions({
    workspacePath: f.repo,
    workspaceIdentity: remoteIdentity,
  });
  assert.equal(
    options.externalWorktrees.some((entry) => entry.branch === "external-branch"),
    true,
  );
  const attached = await service.attachWorkspace({
    workspacePath: f.repo,
    workspaceIdentity: remoteIdentity,
    checkoutPath: externalPath,
    expectedBranch: "external-branch",
    requestId: "attach-legacy",
  });
  assert.equal(attached.status, "ready");
  assert.equal(attached.external, true);

  // Commit inside task worktree and publish to unchecked-out target branch ("release") using git checkout.
  await writeFile(join(binding.checkoutPath, "feature.txt"), "from legacy remote\n");
  await f.command(binding.checkoutPath, "add", "feature.txt");
  await f.command(binding.checkoutPath, "commit", "-m", "legacy remote commit");
  const sourceHead = await f.command(binding.checkoutPath, "rev-parse", "HEAD");
  const op = await service.integrate({
    requestId: "integrate-legacy",
    bindingId: binding.id,
    expectedSourceHead: sourceHead,
    targetBranch: "release",
  });
  assert.equal(op.status, "awaiting-review", op.error);
  const published = await service.publishIntegration({
    operationId: op.id,
    approvedCandidateHead: op.candidateHead!,
    skipValidation: true,
  });
  assert.equal(published.status, "published", published.error);
  assert.equal(await f.command(f.repo, "rev-parse", "release"), op.candidateHead);

  // Archive and restore under legacy Git constraints.
  const archived = await service.archive({
    bindingId: binding.id,
    requestId: "archive-legacy",
  });
  assert.equal(archived.status, "archived", archived.error);
  const restored = await service.restore({
    bindingId: binding.id,
    requestId: "restore-legacy",
  });
  assert.equal(restored.status, "ready", restored.error);
  await access(join(restored.checkoutPath, "feature.txt"));
});

test("symlinked home dataDir and symlinked source ancestor work while redirect attacks remain blocked", async (t) => {
  const f = await fixture(t);
  const sandbox = await mkdtemp(join(tmpdir(), "lcode-worktree-symlink-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const realHome = join(sandbox, "real-home");
  const homeLink = join(sandbox, "home-link");
  const realWorkspaceParent = join(sandbox, "real-workspace");
  const workspaceLink = join(sandbox, "workspace-link");
  const outside = join(sandbox, "outside");
  await Promise.all([
    mkdir(realHome, { recursive: true }),
    mkdir(realWorkspaceParent, { recursive: true }),
    mkdir(outside, { recursive: true }),
  ]);
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await symlink(realHome, homeLink, linkType);
  await symlink(realWorkspaceParent, workspaceLink, linkType);

  await f.command(realWorkspaceParent, "init", "--initial-branch=main", "repo");
  const realRepo = join(realWorkspaceParent, "repo");
  await f.command(realRepo, "config", "user.name", "Symlink Fixture");
  await f.command(realRepo, "config", "user.email", "symlink@example.invalid");
  await mkdir(join(realRepo, "packages", "web"), { recursive: true });
  await writeFile(join(realRepo, "packages", "web", "index.txt"), "hello\n");
  await f.command(realRepo, "add", ".");
  await f.command(realRepo, "commit", "-m", "init");

  // Internal symlink escaping the repository must still be rejected.
  const escapingLink = join(realRepo, "escaped");
  await symlink(outside, escapingLink, linkType);

  const repoViaLink = join(workspaceLink, "repo");
  const subdirViaLink = join(repoViaLink, "packages", "web");
  const symlinkedDataDir = join(homeLink, ".lcode", "worktrees");
  const service = createWorktreeService({
    dataDir: symlinkedDataDir,
    git: f.options.git,
  });
  const remoteIdentity = buildRemoteWorkspaceIdentity(subdirViaLink, {
    kind: "ssh",
    host: "symlink-host.example.invalid",
    username: "dev",
    port: 22,
  });

  const cap = await service.getCapabilities({
    workspacePath: subdirViaLink,
    workspaceIdentity: remoteIdentity,
    sourceFolderPaths: [subdirViaLink],
  });
  assert.equal(cap.supported, true, cap.reason);
  assert.equal(cap.create, true, cap.reason);

  const escapedCap = await service.getCapabilities({
    workspacePath: repoViaLink,
    sourceFolderPaths: [join(repoViaLink, "escaped")],
  });
  assert.equal(escapedCap.supported, false);
  assert.match(escapedCap.reason ?? "", /outside the Git repository/i);

  const binding = await service.prepare({
    workspacePath: subdirViaLink,
    workspaceIdentity: remoteIdentity,
    sourceFolderPaths: [subdirViaLink],
    taskId: "symlink-task",
    requestId: "symlink-req",
  });
  assert.equal(binding.status, "ready", binding.error);
  assert.equal(binding.originalWorkspacePath, subdirViaLink);
  const canonicalRealHome = await realpath(realHome);
  assert.ok(
    resolve(binding.checkoutPath).startsWith(resolve(canonicalRealHome)),
    `expected canonical checkout under ${canonicalRealHome}, got ${binding.checkoutPath}`,
  );
  await access(join(binding.workspacePath, "index.txt"));

  const lookedUp = await service.getBinding({
    workspacePath: subdirViaLink,
    workspaceIdentity: remoteIdentity,
    taskId: "symlink-task",
  });
  assert.equal(lookedUp?.status, "ready");

  // Archive & restore must work cleanly with canonicalized ancestor root.
  const archived = await service.archive({
    bindingId: binding.id,
    requestId: "symlink-archive",
  });
  assert.equal(archived.status, "archived", archived.error);
  const restored = await service.restore({
    bindingId: binding.id,
    requestId: "symlink-restore",
  });
  assert.equal(restored.status, "ready", restored.error);

  // Security invariant: replacing the checkout root with a symlink to outside must still be rejected.
  const targetOutside = join(outside, binding.id);
  await mkdir(targetOutside, { recursive: true });
  await writeFile(join(targetOutside, "keep.txt"), "must not delete");
  assert.ok(binding.checkoutRoot);
  await rename(binding.checkoutRoot, `${binding.checkoutRoot}-backup`);
  await symlink(outside, binding.checkoutRoot, linkType);
  await assert.rejects(
    service.archive({ bindingId: binding.id, requestId: "symlink-attack" }),
    /redirected/i,
  );
  assert.equal(await readFile(join(targetOutside, "keep.txt"), "utf8"), "must not delete");
});

test("symlinked home dataDir supports integration, temporary target publication, and discard with integration records", async (t) => {
  const f = await fixture(t);
  const sandbox = await mkdtemp(join(tmpdir(), "lcode-worktree-integrate-symlink-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const realHome = join(sandbox, "real-home");
  const homeLink = join(sandbox, "home-link");
  await mkdir(realHome, { recursive: true });
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await symlink(realHome, homeLink, linkType);

  await f.command(f.repo, "branch", "release");
  const symlinkedDataDir = join(homeLink, ".lcode", "worktrees");
  const service = createWorktreeService({
    dataDir: symlinkedDataDir,
    git: f.options.git,
  });

  const binding = await service.prepare({
    workspacePath: f.repo,
    taskId: "symlink-integrate-task",
    requestId: "symlink-integrate-req",
  });
  assert.equal(binding.status, "ready", binding.error);

  await writeFile(join(binding.checkoutPath, "integrated.txt"), "via symlinked home\n");
  await f.command(binding.checkoutPath, "add", "integrated.txt");
  await f.command(binding.checkoutPath, "commit", "-m", "symlink home commit");
  const sourceHead = await f.command(binding.checkoutPath, "rev-parse", "HEAD");

  const canonicalRealHome = await realpath(realHome);
  const op = await service.integrate({
    requestId: "symlink-integrate-op",
    bindingId: binding.id,
    expectedSourceHead: sourceHead,
    targetBranch: "release",
  });
  assert.equal(op.status, "awaiting-review", op.error);
  assert.equal(op.targetTemporary, true);
  assert.ok(
    resolve(op.checkoutPath).startsWith(resolve(canonicalRealHome)),
    `expected canonical operation checkout under ${canonicalRealHome}, got ${op.checkoutPath}`,
  );
  assert.ok(
    resolve(op.targetPath).startsWith(resolve(canonicalRealHome)),
    `expected canonical temporary target under ${canonicalRealHome}, got ${op.targetPath}`,
  );

  const published = await service.publishIntegration({
    operationId: op.id,
    approvedCandidateHead: op.candidateHead!,
    skipValidation: true,
  });
  assert.equal(published.status, "published", published.error);
  assert.equal(await f.command(f.repo, "rev-parse", "release"), op.candidateHead);

  // Discarding a worktree that has a recorded integration operation under symlinked $HOME must succeed.
  const discarded = await service.archive({
    bindingId: binding.id,
    requestId: "symlink-discard-after-integrate",
    discard: { branch: binding.branch, checkoutPath: binding.checkoutPath },
  });
  assert.equal(discarded.status, "deleted", discarded.error);

  // Compatibility: a legacy operation persisted with a lexical checkoutPath under symlinked $HOME must also discard cleanly.
  const legacyBinding = await service.prepare({
    workspacePath: f.repo,
    taskId: "symlink-legacy-op-task",
    requestId: "symlink-legacy-op-req",
  });
  await writeFile(join(legacyBinding.checkoutPath, "legacy.txt"), "legacy op\n");
  await f.command(legacyBinding.checkoutPath, "add", "legacy.txt");
  await f.command(legacyBinding.checkoutPath, "commit", "-m", "legacy op commit");
  const legacyHead = await f.command(legacyBinding.checkoutPath, "rev-parse", "HEAD");
  const legacyOp = await service.integrate({
    requestId: "symlink-legacy-op",
    bindingId: legacyBinding.id,
    expectedSourceHead: legacyHead,
    targetBranch: "release",
  });
  const opFile = join(symlinkedDataDir, "operations", `${legacyOp.id}.json`);
  const persisted = JSON.parse(await readFile(opFile, "utf8")) as { checkoutPath: string };
  persisted.checkoutPath = join(symlinkedDataDir, "checkouts", legacyOp.id);
  await writeFile(opFile, `${JSON.stringify(persisted)}\n`);

  const legacyDiscarded = await service.archive({
    bindingId: legacyBinding.id,
    requestId: "symlink-legacy-op-discard",
    discard: { branch: legacyBinding.branch, checkoutPath: legacyBinding.checkoutPath },
  });
  assert.equal(legacyDiscarded.status, "deleted", legacyDiscarded.error);
});
