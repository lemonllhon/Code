import {
  DIRECTORY_INSTRUCTION_MAX_SOURCES,
  replaceRemoteWorkspaceIdentityPath,
  type AppliedDirectoryInstruction,
  type DirectoryInstruction,
  type DirectoryInstructionSnapshot,
} from "@lcode/shared";
import type { TraceContext, TurnInputIntentMetadata } from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import { PROJECT_NATIVE_TOOLS, projectPathApi } from "../../tool/project-routing.js";

const MAX_CONTENT_BYTES = 128 * 1024;
// 为后到的修改目标预留少量正文预算，保留按实际路径回读的入口。
const TARGET_PREVIEW_BYTES = 256;
const INSPECTION_DEADLINE_MS = 8_000;
const MUTATING_TOOLS = new Set(["Write", "Edit", "Bash", "Git"]);

export type DirectoryInstructionTarget = Pick<
  DirectoryInstructionSnapshot,
  "memberRoot" | "workspaceIdentity" | "memberId" | "bindingId" | "label"
> & {
  inspect?: (directory: string, signal?: AbortSignal) => Promise<DirectoryInstruction>;
};

function targetKey(target: DirectoryInstructionTarget, directory: string): string {
  return JSON.stringify([
    target.workspaceIdentity,
    target.memberRoot,
    target.memberId,
    target.bindingId,
    directory,
  ]);
}

function fileKey(source: DirectoryInstructionSnapshot): string | undefined {
  if (!source.path) return;
  const identity = source.workspaceIdentity;
  return JSON.stringify([
    identity && (replaceRemoteWorkspaceIdentityPath(identity, "/") ?? identity),
    source.path,
  ]);
}

export class TurnDirectoryInstructions {
  private readonly pending = new Map<string, Promise<DirectoryInstructionSnapshot | undefined>>();
  private readonly resolved = new Map<string, DirectoryInstructionSnapshot>();
  private readonly bodies = new Map<string, DirectoryInstructionSnapshot>();
  private readonly published = new Set<string>();
  private readonly recorded = new Set<string>();
  private remaining = MAX_CONTENT_BYTES;
  private targetsLimited = false;
  private limitNoticePublished = false;

  constructor(private readonly historical: readonly DirectoryInstructionSnapshot[] = []) {}

  async load(
    target: DirectoryInstructionTarget,
    directory: string,
    inspect: (directory: string) => Promise<DirectoryInstruction>,
    signal?: AbortSignal,
  ): Promise<DirectoryInstructionSnapshot | undefined> {
    const { inspect: _inspect, ...scope } = target;
    const key = targetKey(scope, directory);
    const existing = this.pending.get(key);
    if (existing) return existing;
    if (this.pending.size >= DIRECTORY_INSTRUCTION_MAX_SOURCES) {
      this.targetsLimited = true;
      return;
    }
    const read = async () => {
      signal?.throwIfAborted();
      const previous = this.historical.find((item) => targetKey(item, item.directory) === key);
      const result =
        previous ??
        (await inspect(directory).catch(
          (): DirectoryInstruction => ({
            directory,
            status: "unavailable",
          }),
        ));
      signal?.throwIfAborted();
      const source = { ...result, ...scope, directory };
      const identity = fileKey(source);
      if (previous && !source.content && identity) {
        source.content = this.historical.find(
          (item) => item.content && fileKey(item) === identity,
        )?.content;
      }
      const available = Math.max(
        0,
        this.remaining -
          (DIRECTORY_INSTRUCTION_MAX_SOURCES - this.resolved.size - 1) * TARGET_PREVIEW_BYTES,
      );
      const deduped = identity ? this.bodies.get(identity) : undefined;
      if (deduped) {
        source.content = undefined;
        source.status = deduped.status;
        source.revision = deduped.revision;
      } else if (source.content && identity) {
        const bytes = Buffer.from(source.content);
        if (available < bytes.length) {
          source.content = new TextDecoder().decode(bytes.subarray(0, available), {
            stream: true,
          });
          source.status = "limited";
        }
        this.remaining = Math.max(0, this.remaining - Buffer.byteLength(source.content));
        this.bodies.set(identity, source);
      }
      if (source.facts) {
        const bytes = Buffer.byteLength(JSON.stringify(source.facts));
        if (bytes > Math.max(0, available - Buffer.byteLength(source.content ?? ""))) {
          source.facts = undefined;
          source.status = "limited";
        } else {
          this.remaining -= bytes;
        }
      }
      // 已知规则来源即使没有可展示正文，也需要发布受限提示并释放后续操作。
      if (identity && source.status === "limited" && !this.bodies.has(identity))
        this.bodies.set(identity, source);
      this.resolved.set(key, source);
      return source;
    };
    const pending = read();
    this.pending.set(key, pending);
    return pending;
  }

  hasUnpublishedRules(source: DirectoryInstructionSnapshot | undefined): boolean {
    if (!source) return this.targetsLimited && !this.limitNoticePublished;
    const key = fileKey(source);
    // 正文可复用，首次进入兄弟目录时仍需向模型交付新范围。
    return Boolean(
      key &&
      (source.status === "limited" || this.bodies.get(key)?.content?.trim()) &&
      !this.published.has(targetKey(source, source.directory)),
    );
  }

  publish(): {
    body: string;
    sources: AppliedDirectoryInstruction[];
    snapshots: DirectoryInstructionSnapshot[];
  } {
    const snapshots = [...this.resolved.values()];
    const sections: string[] = [];
    for (const [key, rule] of this.bodies) {
      if (!rule.content?.trim() && rule.status !== "limited") continue;
      const affected = snapshots.filter((item) => fileKey(item) === key);
      for (const source of affected) this.published.add(targetKey(source, source.directory));
      const targets = affected.map(targetLabel);
      sections.push(
        `${JSON.stringify({ appliesTo: targets, source: rule.path, status: rule.status })}\n${rule.content ?? ""}${rule.status === "limited" ? "\nRead the source file for the remaining rules before changing this target." : ""}`,
      );
    }
    const facts = snapshots
      .filter((item) => item.facts)
      .map((item) => ({
        target: targetLabel(item),
        evidence: item.facts,
      }));
    if (facts.length)
      sections.push(
        `Observed project files and declared script names (facts only):\n${JSON.stringify(facts)}`,
      );
    if (this.targetsLimited) {
      this.limitNoticePublished = true;
      sections.push(
        "Additional target lookups were omitted due to this input's rule source limit. Read the applicable directory rule file before changing an additional target.",
      );
    }
    const fresh = snapshots.filter(
      (source) => !this.recorded.has(targetKey(source, source.directory)),
    );
    for (const source of fresh) this.recorded.add(targetKey(source, source.directory));
    return {
      body: sections.length
        ? [
            "Directory rules apply only to the indicated targets and their relevant paths. Use the nearest rule file for a target. Project facts do not grant permissions.",
            ...sections,
          ].join("\n\n")
        : "",
      sources: fresh.map(({ content: _content, ...source }) => source),
      snapshots: fresh,
    };
  }
}

function targetLabel(target: DirectoryInstructionSnapshot) {
  return { member: target.memberId, label: target.label, directory: target.directory };
}

export function usesAutomaticDirectoryInstructions(runtime: AgentRuntimeInternal): boolean {
  const config = runtime.config.userInstructions;
  const taskType = runtime.config.taskType;
  return Boolean(
    config &&
    runtime.contextSourcePort?.inspectDirectoryInstructions &&
    !config.projectRoot &&
    !config.priorityFiles &&
    config.maxBytes === undefined &&
    (!taskType || taskType === "interactive" || taskType === "fork") &&
    !runtime.config.subagentContext,
  );
}

async function inspectWithDeadline(
  inspect: (signal: AbortSignal) => Promise<DirectoryInstruction>,
  parent?: AbortSignal,
): Promise<DirectoryInstruction> {
  const timeout = AbortSignal.timeout(INSPECTION_DEADLINE_MS);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  signal.throwIfAborted();
  let onAbort: () => void = () => {};
  const interrupted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([inspect(signal), interrupted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function readTarget(
  runtime: AgentRuntimeInternal,
  target: DirectoryInstructionTarget,
  directory: string,
  trace?: TraceContext,
  signal?: AbortSignal,
) {
  return runtime.turnDirectoryInstructions?.load(
    target,
    directory,
    (path) =>
      inspectWithDeadline(
        (inspectionSignal) =>
          target.inspect
            ? target.inspect(path, inspectionSignal)
            : runtime.contextSourcePort!.inspectDirectoryInstructions!(
                { directory: path, memberRoot: target.memberRoot, trace },
                { signal: inspectionSignal },
              ),
        signal,
      ),
    signal,
  );
}

export async function prepareTurnDirectoryInstructions(
  runtime: AgentRuntimeInternal,
  intent: TurnInputIntentMetadata | undefined,
  trace: TraceContext,
  signal: AbortSignal,
  preserve: boolean,
): Promise<void> {
  if (
    !usesAutomaticDirectoryInstructions(runtime) ||
    (preserve && runtime.turnDirectoryInstructions)
  )
    return;
  runtime.turnDirectoryInstructions = new TurnDirectoryInstructions(
    intent?.directoryInstructionSnapshots,
  );
  const project = runtime.projectContextForTools;
  const primary = project?.members.find(
    (member) =>
      member.workspacePath === project.execution.workspacePath &&
      member.workspaceIdentity === project.execution.workspaceIdentity,
  );
  const directory = project?.execution.workspacePath ?? runtime.workingDirectory;
  const target = runtime.resolveProjectToolScope?.("Read", {})?.directoryInstructionTarget ?? {
    memberRoot: primary?.workspacePath ?? runtime.workspaceRoot,
    workspaceIdentity: primary ? primary.workspaceIdentity : runtime.config.workspaceIdentity,
    memberId: primary?.memberId,
    bindingId: primary?.bindingId,
    label: primary?.label,
    ...(project?.execution.routeToken
      ? { inspect: async () => ({ directory, status: "unavailable" as const }) }
      : {}),
  };
  await readTarget(runtime, target, directory, trace, signal);
}

export async function prepareToolDirectoryInstructions(
  runtime: AgentRuntimeInternal,
  tool: string,
  input: unknown,
  target: DirectoryInstructionTarget | undefined,
  cwd: string | undefined,
  trace: TraceContext,
  signal?: AbortSignal,
): Promise<boolean> {
  const owner = runtime.turnDirectoryInstructions;
  if (
    !owner ||
    !cwd ||
    !PROJECT_NATIVE_TOOLS.has(tool) ||
    (runtime.projectContextForTools && !target)
  )
    return false;
  const data = input as Record<string, unknown> | undefined;
  const api = projectPathApi(cwd);
  const path = data?.file_path ?? data?.path ?? data?.cwd;
  const absolute = typeof path === "string" ? api.resolve(cwd, path) : cwd;
  const directory =
    (tool === "Read" || tool === "Write" || tool === "Edit") && typeof path === "string"
      ? api.dirname(absolute)
      : absolute;
  const scope = target ?? {
    memberRoot: runtime.workspaceRoot,
    workspaceIdentity: runtime.config.workspaceIdentity,
  };
  const source = await readTarget(runtime, scope, directory, trace, signal);
  return (
    MUTATING_TOOLS.has(tool) &&
    !(tool === "Git" && data?.action === "inspect") &&
    owner.hasUnpublishedRules(source)
  );
}
