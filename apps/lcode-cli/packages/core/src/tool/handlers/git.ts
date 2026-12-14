import { invalidateUnconfirmedExecution } from "./bash-read-file-state.js";
import { z } from "zod";
import {
  BashInputSchema,
  BashOutputSchema,
  type JsonSchema,
  type TraceContext,
} from "@lcode/contracts";
import { gitAccountOperationSchema, gitAccountOperationResultSchema } from "@lcode/shared";
import type { AgentRuntimeDeps } from "../../runtime/types.js";
import type { ToolEntry } from "../types.js";
import { resolveToolWorkingDirectory } from "../path-policy.js";
import { isGitRuntimeContextUnsafe } from "./bash-git-runtime-safety.js";
import { bashToolEntry } from "./bash.js";
import { toBashOutput } from "./bash-output.js";

const text = z
  .string()
  .trim()
  .min(1)
  .max(8192)
  .refine((s) => !/[\r\n\0]/.test(s));
export const gitToolInputSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("inspect"), cwd: text.optional(), url: text }),
  z.strictObject({
    action: z.literal("bind"),
    cwd: text.optional(),
    url: text,
    username: text,
    auth: z.enum(["system", "token", "oauth", "ssh"]).optional(),
    expectedRevision: text,
  }),
  z.strictObject({
    action: z.enum(["fetch", "push", "ls-remote"]),
    cwd: text.optional(),
    remote: text.regex(/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/).default("origin"),
    refs: z
      .array(text.refine((s) => !s.startsWith("-")))
      .max(40)
      .default([]),
    flags: z
      .array(
        z.enum(["--prune", "--tags", "--no-tags", "--follow-tags", "--set-upstream", "--dry-run"]),
      )
      .max(6)
      .default([]),
    timeout: z.number().int().min(1).max(600000).default(60000),
  }),
]);

export function createGitToolEntry(
  resolveAccount?: AgentRuntimeDeps["resolveGitAccount"],
): ToolEntry {
  return {
    ...bashToolEntry,
    capability:
      "Remote Git account and network tool only (inspect, bind, fetch, push, ls-remote); use Bash for local Git commands",
    metadata: {
      ...bashToolEntry.metadata,
      name: "Git",
      description: [
        "Remote Git account and network tool ONLY (actions: inspect, bind, fetch, push, ls-remote). For ALL local Git operations (branch, switch, checkout, status, diff, log, commit, pull, merge, rebase, stash, tag, remote, etc.), use the Bash tool instead.",
        "For fetch, push and ls-remote, set remote to the configured remote name. Each call executes one argv command and preserves its full errors and exit code; never verify a failed fetch by retrying a push.",
        "inspect and bind require url: the exact remote URL, not a remote name or a repository overview. If unknown, read it with Bash git remote get-url --all <remote> (add --push for push targets); inspect each actual target URL. Never guess it. bind also requires username and the current expectedRevision from inspect.",
        "Before network operations, use inspect when current account facts are needed to compare user-approved preferences from project memory; ordinary model steps do not preload Git accounts. Inspect returns current URL candidates/revision; bind the specified username/auth with that revision when necessary. A remembered preference is intent, not credentials or write approval. Execution authenticates again. Do not guess from repository owner/author, switch helpers, or silently replace a stale account.",
        "A binding conflict requires a fresh inspect; it does not mean an existing account cannot be reselected. Only fetch, push and ls-remote accept timeout. A successful public ls-remote proves read access only, not authenticated push permission. A local helper refusal is not evidence that a network authentication failure has recovered.",
        "Fetch/Push for the same target share the Host binding. Distinct repositories and multi-remote targets remain separate. Batch independent inspect or ls-remote calls across distinct remotes/repositories in parallel in one response. No shell pipelines, truncation, forced push or automatic retry.",
      ].join("\n"),
    },
    inputSchema: z.toJSONSchema(gitToolInputSchema) as JsonSchema,
    runtimeInputSchema: gitToolInputSchema,
    // 针对未知本地动作与常见参数误用给出定向指引（不回显入参值，不改变原始校验裁决）。
    getInputValidationHint: (issues) => {
      const hints: string[] = [];
      if (issues.some((issue) => issue.code === "invalid_union")) {
        hints.push(
          "The Git tool only supports remote account/network actions: inspect, bind, fetch, push, and ls-remote. For local Git operations (such as branch, switch, checkout, status, diff, log, commit, pull, merge, or stash), use the Bash tool instead.",
        );
      }
      if (
        issues.some((issue) => issue.code === "unrecognized_keys" && issue.keys.includes("url"))
      ) {
        hints.push(
          "For fetch, push and ls-remote, replace `url` with `remote` set to the configured remote name.",
        );
      }
      if (
        issues.some((issue) => issue.code === "unrecognized_keys" && issue.keys.includes("branch"))
      ) {
        hints.push(
          "For fetch, push and ls-remote, pass branch names or refspecs in `refs` (string array) instead of `branch`.",
        );
      }
      if (issues.some((issue) => issue.path[0] === "flags")) {
        hints.push(
          "Allowed flags are --prune, --tags, --no-tags, --follow-tags, --set-upstream, and --dry-run (forced push is not permitted).",
        );
      }
      return hints.length > 0 ? hints.join("\n") : undefined;
    },
    formatModelContent: (output) => {
      const content = bashToolEntry.formatModelContent!(output);
      const parsed = BashOutputSchema.safeParse(output);
      if (!parsed.success || typeof content !== "string") return content;
      const result = parsed.data;
      return [
        content,
        `Git exit code: ${result.exitCode ?? "unavailable"}`,
        result.stdoutTruncated && result.stdoutPersistedOutputPath
          ? `Full stdout: ${result.stdoutPersistedOutputPath}`
          : "",
        result.stderrTruncated && result.stderrPersistedOutputPath
          ? `Full stderr: ${result.stderrPersistedOutputPath}`
          : "",
      ]
        .filter(Boolean)
        .join("\n");
    },
    permission: {
      ...bashToolEntry.permission,
      permission: "git",
      patternSources: ["toolName"],
      alwaysAllowPatternSources: ["toolName"],
    },
    resolvePermissionRulePolicy: undefined,
    resolveTimeoutBudgetMs: undefined,
    // 原因：此前仅 action=inspect 声明并发只读，导致模型同轮发出的多路 Git ls-remote 被当作 workspace 独占写屏障串行排队；
    // 修复依据：在受信本地 Git 元数据目录下将 ls-remote 声明为 network 域只读并发（保留 needsApproval: true 审批契约，
    // 仅在 Full Access 或 allow 规则预检通过后并行放行），fetch/push 继续保持独占屏障。
    resolvePermissionCapability: (input, context) => {
      const action = (input as { action?: unknown })?.action;
      if (action === "inspect") {
        return {
          concurrentSafe: true,
          readOnly: true,
          needsApproval: false,
          sideEffectScope: "none",
          riskLevel: "low",
          permission: { needsApproval: false, sideEffectScope: "none", riskLevel: "low" },
        };
      }
      if (action === "ls-remote") {
        if (!context?.workingDirectory) return undefined;
        const parsed = gitToolInputSchema.safeParse(input);
        if (!parsed.success || parsed.data.action !== "ls-remote") return undefined;
        let cwd: string;
        try {
          cwd = resolveToolWorkingDirectory(parsed.data.cwd, {
            workingDirectory: context.workingDirectory,
            workspaceRoot: context.workspaceRoot ?? context.workingDirectory,
            operation: "execute",
          });
        } catch {
          return undefined;
        }
        if (
          isGitRuntimeContextUnsafe({
            workingDirectory: cwd,
            workspaceRoot: context.workspaceRoot,
          })
        ) {
          return undefined;
        }
        return {
          concurrentSafe: true,
          destructive: false,
          readOnly: true,
          riskLevel: "low",
          sideEffectScope: "network",
          permission: {
            needsApproval: true,
            riskLevel: "low",
            sideEffectScope: "network",
          },
        };
      }
      return undefined;
    },
    handler: async (input, context) => {
      const parsed = gitToolInputSchema.parse(input);
      const cwd = resolveToolWorkingDirectory(parsed.cwd, {
        workingDirectory: context.workingDirectory,
        workspaceRoot: context.workspaceRoot,
        operation: "execute",
      });
      context.abortSignal.throwIfAborted();
      if (parsed.action === "inspect" || parsed.action === "bind") {
        const resolveTargetAccount = context.resolveProjectGitAccount ?? resolveAccount;
        if (!resolveTargetAccount) throw new Error("git-account-scope-unavailable");
        const result = gitAccountOperationResultSchema.parse(
          await resolveTargetAccount(
            gitAccountOperationSchema.parse({ ...parsed, cwd }),
            context.abortSignal,
          ),
        );
        if (result.status === "error")
          return {
            result: false,
            errorCode: 1,
            message:
              result.error === "git-account-binding-conflict"
                ? `${result.error}: Inspect this exact URL again to obtain its current revision and candidates; do not infer that an existing binding cannot be changed or automatically retry a network write.`
                : result.error,
          };
        return {
          stdout: JSON.stringify(result),
          stderr: "",
          status: "completed",
          exitCode: 0,
          interrupted: false,
          isImage: false,
          noOutputExpected: false,
        };
      }
      if (!context.executionPort) throw new Error("Git execution port is unavailable");
      // 中文依据：每个 Git 网络动作独立执行，避免管道 tail 和后续命令覆盖真实失败/退出码；
      // persistOutput 使用 on_truncate 与 formatModelContent 仅在截断时读取落盘路径一致，使请求直通 lcode-execd argv 执行。
      const result = await context.executionPort.run(
        {
          command: {
            mode: "argv",
            file: "git",
            args: [parsed.action, ...parsed.flags, "--", parsed.remote, ...parsed.refs],
          },
          cwd,
          // ls-remote 仅读取远端引用列表，不写工作区或本地 .git 对象；fetch/push 仍按写操作触发 LSP 失效。
          ...(parsed.action === "ls-remote" ? { readOnly: true } : {}),
          timeoutMs: parsed.timeout,
          outputLimit: {
            persistOutput: "on_truncate",
            maxInlineBytes: 30000,
            maxBufferBytes: 30000,
          },
          trace: {
            traceId: context.traceId,
            spanId: context.spanId,
            sessionId: context.sessionId,
            turnId: context.turnId,
            attributes: { toolName: "Git", toolCallId: context.toolCallId },
          } as TraceContext,
        },
        { signal: context.abortSignal },
      );
      if (result.error?.type === "outcome_unknown") await invalidateUnconfirmedExecution(context);
      return toBashOutput(
        result,
        BashInputSchema.parse({
          command: `git ${parsed.action}`,
          description: "Git network operation",
        }),
        context,
      );
    },
  };
}
