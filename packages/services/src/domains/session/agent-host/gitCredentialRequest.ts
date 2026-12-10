import {
  gitCredentialRequestSchema,
  gitCredentialResultSchema,
  type GitCredentialRequest,
  type GitCredentialResult,
  type LCodeWorkspaceRef,
} from "@lcode/shared";
import { authorizeGitRequestScope } from "./gitRequestScope.js";
import type { IWorktreeService } from "#src/domains/workspace-git/worktree/contract.js";
import type { ProjectExecutionSetHostService } from "#src/domains/workspace-git/project-execution-set/contract.js";

export async function handleGitCredentialRequest(
  input: unknown,
  attached: { workspacePath: string; workspaceIdentity?: string },
  options: {
    isActive(): boolean;
    resolve?(
      workspace: LCodeWorkspaceRef,
      request: GitCredentialRequest,
    ): Promise<GitCredentialResult>;
    worktrees?: IWorktreeService;
    executionSets?: ProjectExecutionSetHostService;
  },
): Promise<GitCredentialResult> {
  const parsed = gitCredentialRequestSchema.safeParse(input);
  if (!parsed.success || !options.isActive() || !options.resolve)
    return { kind: "error", error: "git-account-scope-unavailable" };
  try {
    const request = parsed.data;
    await authorizeGitRequestScope(request.workspace, request.sessionId, attached, options);
    const result = gitCredentialResultSchema.parse(
      await options.resolve(request.workspace, request),
    );
    // 中文依据：换代后不交付秘密，但已取出凭据仍需按原收据结算，否则旧运行会留下永久 pending。
    if (!options.isActive()) {
      if (result.kind === "http" && result.attemptId) {
        const url = new URL(request.url);
        url.username = result.username;
        await options
          .resolve(request.workspace, {
            ...request,
            url: url.href,
            operation: "release",
            attemptId: result.attemptId,
          })
          .catch(() => {});
      }
      return { kind: "error", error: "git-account-scope-unavailable" };
    }
    return result;
  } catch {
    return { kind: "error", error: "git-account-scope-unavailable" };
  }
}
