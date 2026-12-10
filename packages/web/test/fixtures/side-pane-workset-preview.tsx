import { MessageResponse } from "@/features/conversation/markdown-elements/message.js";
import type { ExecutionSetRef } from "@lcode/shared";
import type { IServiceAccessor, SessionPreviewScope } from "@lcode/services";
import type { CodeViewerSource } from "@/features/preview/model/codeViewer.js";
import type { ExecutionWorkspaceView } from "@/features/worktree/hooks/useActiveExecutionWorkspace.js";

export function fixtureExecutionProps(execution: ExecutionWorkspaceView) {
  return {
    sessionPreview: execution.preview,
    executionState: execution.workspace
      ? undefined
      : { pending: execution.pending, error: execution.error, retry: execution.retry },
  };
}

export function worksetPreviewFixture(origin: string, base: IServiceAccessor) {
  const worksetA = "/fixture/checkouts/a";
  const worksetB = "/fixture/checkouts/b";
  const worksetRef: ExecutionSetRef = {
    executionSetId: "a".repeat(32),
    projectId: "fixture",
    origin: { workspacePath: origin },
    bindings: [worksetA, worksetB].map((workspacePath, index) => ({
      workspacePath,
      repositoryId: String(index).repeat(32),
      bindingId: String(index + 2).repeat(32),
    })),
  };
  const reads: string[] = [];
  const worksetScope: SessionPreviewScope = {
    status: "ready",
    revision: 2,
    execution: { workspacePath: worksetA },
    members: worksetRef.bindings.map((binding, index) => ({
      ...binding,
      memberId: String(index),
      sourcePath: index ? "/fixture/removed" : origin,
      active: index === 0,
    })),
  };
  const noop = () => {};
  const services: Partial<IServiceAccessor> = {
    projectExecutionSetService: {
      capabilities: async () => ({
        protocolVersion: 1,
        multiRepository: true,
        sessionPreviewScope: true,
      }),
      getSessionPreviewScope: async (request) =>
        request.sessionId === "parent" ? worksetScope : { status: "unattached" },
      onDidChange: () => ({ dispose: noop }),
    } as IServiceAccessor["projectExecutionSetService"],
    fileService: {
      ...base.fileService,
      readTextFile: async ({ path }) => {
        reads.push(path);
        return {
          path,
          content: path.startsWith(worksetA + "/") ? "active_worktree: true" : "wrong_source: true",
          offset: 0,
          bytesRead: 21,
          totalBytes: 21,
          truncated: false,
          isBinary: false,
        };
      },
    } as IServiceAccessor["fileService"],
  };

  const readSession = () => {
    return {
      session: { workspace: { workspacePath: worksetA, executionSetRef: worksetRef } },
    } as Awaited<ReturnType<IServiceAccessor["lcodeSessionService"]["readSession"]>>;
  };
  return { services, readSession, reads };
}

export function WorksetPreviewLinks({
  origin,
  task,
  open,
}: {
  origin: string;
  task: string;
  open: (source: CodeViewerSource) => void;
}) {
  if (!new URLSearchParams(location.search).has("workset-preview")) return null;
  return (
    <MessageResponse
      workspacePath={origin}
      sessionId={task}
      onOpenFileLink={(target) =>
        open({
          type: "file",
          title: target.label,
          path: target.path,
          sessionFileLink: true,
          lineNumber: target.lineNumber,
          columnNumber: target.columnNumber,
          absolutePathCandidate: target.absolutePathCandidate,
        })
      }
    >
      {"[A config](/fixture/repo/config.yaml:1:2)\n\n[B config](/fixture/removed/config.yaml)"}
    </MessageResponse>
  );
}
