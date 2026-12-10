import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor } from "@lcode/services";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { useSessionCommitMessageFiles } from "@/features/git/hooks/useSessionCommitMessageFiles.js";
import {
  V4ConversationContext,
  type V4ConversationContextValue,
} from "@/features/conversation/timeline/V4ConversationContext.js";

const reads: string[] = [];
const directories: unknown[] = [];
let failure = false;
let supported = true;
const remote = new URLSearchParams(location.search).has("remote");
const services = {
  lcodeAgentService: {
    listSessionSubagents: async (request: { sessionId: string }) => {
      directories.push(request);
      return {
        childSessionIds: [],
        ...(supported
          ? { fileScopeSessionIds: [request.sessionId, "real-actor", "nested-actor"] }
          : {}),
      };
    },
  },
  gitService: {
    refresh: async () => ({
      summary: {
        isGitAvailable: true,
        isRepository: true,
        repoRoot: "/execution",
        workspaceInRepoPath: ".",
      },
      stagedChanges: [],
      unstagedChanges: ["root.ts", "actor.ts", "nested.ts", "unrelated.ts"].map((path) => ({
        path,
        repoRelativePath: path,
        workspaceRelativePath: path,
        status: "modified",
      })),
    }),
  },
} as unknown as IServiceAccessor;
const conversation = {
  rowsRange: async ({ sessionId }: { sessionId: string }) => {
    reads.push(sessionId);
    if (sessionId === "missing-actor" || failure) throw new Error("fixture read failure");
    return {
      rows: [
        {
          kind: "turnHeader",
          rowId: 1,
          entityId: "fixture-turn",
          state: "completedSuccess",
          fileChanges: { files: 1, state: "active" },
        },
      ],
      atRevision: 1,
      atLogEpoch: sessionId,
      atSeq: 1,
      hasMore: false,
    };
  },
  fileChanges: async ({ sessionId }: { sessionId: string }) => ({
    state: "active",
    items: [
      {
        path:
          sessionId === "real-actor"
            ? "actor.ts"
            : sessionId === "nested-actor"
              ? "nested.ts"
              : "root.ts",
      },
    ],
  }),
} as unknown as V4ConversationContextValue;
function Fixture() {
  const [refresh, setRefresh] = useState(0);
  const options = {
    enabled: true,
    scopeKey: "fixture",
    sessionId: "root",
    workspacePath: "/execution",
    workspaceIdentity: "execution-identity",
    originWorkspacePath: "/origin",
    originWorkspaceIdentity: "origin-identity",
    remoteSessionId: remote ? "remote-fixture" : null,
    candidatePathsKey: "[]",
    childSessionIdsKey: '["missing-actor"]',
    refreshKey: String(refresh),
  };
  const paths = useSessionCommitMessageFiles(options);
  Object.assign(window, {
    __scope: {
      metrics: () => ({ reads, directories }),
      fail: () => {
        failure = true;
        setRefresh((value) => value + 1);
      },
      unsupported: () => {
        supported = false;
        setRefresh((value) => value + 1);
      },
    },
  });
  return (
    <main>
      <output data-testid="paths">{paths.join(",")}</output>
      <button disabled={!paths.length}>生成会话提交纪要</button>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ServiceProvider services={services}>
      <V4ConversationContext.Provider value={conversation}>
        <Fixture />
      </V4ConversationContext.Provider>
    </ServiceProvider>
  </StrictMode>,
);
