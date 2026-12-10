import assert from "node:assert/strict";
import test from "node:test";
import {
  buildGitRepositoryCacheKey,
  clearGitRepositoryCache,
  getCachedGitRepositoryState,
  setCachedGitRepositoryState,
} from "./gitRepositoryCache.js";
import type { GitPaneRepositoryState } from "./useGitRepository.js";

function makeState(workspacePath: string, overrides?: Partial<GitPaneRepositoryState>) {
  return {
    workspaceKey: workspacePath,
    summary: {
      workspacePath,
      repoRoot: workspacePath,
      workspaceInRepoPath: ".",
      autoRefreshWatchPaths: [],
      branchName: "main",
      trackingBranchName: null,
      headRefType: "branch",
      ahead: 0,
      behind: 0,
      isDirty: false,
      isGitAvailable: true,
      isRepository: true,
    },
    identity: {
      userName: null,
      userEmail: null,
      nameSource: null,
      emailSource: null,
      scopeLabel: null,
    },
    placeholder: { enabled: false },
    loading: false,
    error: null,
    revision: 1,
    sourceOptions: [],
    datasets: {} as GitPaneRepositoryState["datasets"],
    ...overrides,
  } as GitPaneRepositoryState;
}

test("gitRepositoryCache 按 remoteSessionId + workspaceKey + workspacePath 严格隔离", () => {
  clearGitRepositoryCache();
  const localKey = buildGitRepositoryCacheKey({
    workspaceKey: "/repo",
    workspacePath: "/repo",
  });
  const remoteKey = buildGitRepositoryCacheKey({
    remoteSessionId: "remote-1",
    workspaceKey: "ssh://host/repo",
    workspacePath: "/repo",
  });
  const worktreeKey = buildGitRepositoryCacheKey({
    workspaceKey: "/repo/.worktrees/wt-1",
    workspacePath: "/repo/.worktrees/wt-1",
  });

  const localState = makeState("/repo");
  const remoteState = makeState("/repo", { workspaceKey: "ssh://host/repo" });
  setCachedGitRepositoryState(localKey, localState);
  setCachedGitRepositoryState(remoteKey, remoteState);

  assert.equal(getCachedGitRepositoryState(localKey), localState);
  assert.equal(getCachedGitRepositoryState(remoteKey), remoteState);
  assert.equal(getCachedGitRepositoryState(worktreeKey), undefined);
});

test("gitRepositoryCache 忽略未就绪或错误快照并按 LRU 上限驱逐旧条目", () => {
  clearGitRepositoryCache();
  const badKey = buildGitRepositoryCacheKey({ workspaceKey: "/err", workspacePath: "/err" });
  setCachedGitRepositoryState(badKey, makeState("/err", { revision: 0 }));
  assert.equal(getCachedGitRepositoryState(badKey), undefined);
  setCachedGitRepositoryState(badKey, makeState("/err", { error: "failed" }));
  assert.equal(getCachedGitRepositoryState(badKey), undefined);

  const keys: string[] = [];
  for (let i = 0; i < 20; i += 1) {
    const path = `/repo-${i}`;
    const key = buildGitRepositoryCacheKey({ workspaceKey: path, workspacePath: path });
    keys.push(key);
    setCachedGitRepositoryState(key, makeState(path));
  }
  // 访问最旧条目刷新其 LRU 顺序，新增第 21 条应驱逐 keys[1] 而保留 keys[0]
  assert.ok(getCachedGitRepositoryState(keys[0]!));
  const extraKey = buildGitRepositoryCacheKey({
    workspaceKey: "/repo-20",
    workspacePath: "/repo-20",
  });
  setCachedGitRepositoryState(extraKey, makeState("/repo-20"));
  assert.ok(getCachedGitRepositoryState(keys[0]!));
  assert.equal(getCachedGitRepositoryState(keys[1]!), undefined);
  assert.ok(getCachedGitRepositoryState(extraKey));
  clearGitRepositoryCache();
});
