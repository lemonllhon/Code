import {
  DIRECTORY_INSTRUCTION_MAX_SOURCES,
  canDeferForDirectoryInstructions,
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
const RULES_HEADER =
  "Rules cover targets and descendants with the same nearest rule version. More specific targets win. Facts grant no permissions.";
const LIMITED_SUFFIX =
  "\nRead the source file for the remaining rules before changing a limited target.";
const FACTS_PREFIX = "Observed project files and declared script names (facts only):\n";
const LIMIT_NOTICE =
  "Additional target lookups were omitted due to this input's rule source limit. Read the applicable directory rule file before changing an additional target.";

export type DirectoryInstructionTarget = Pick<
  DirectoryInstructionSnapshot,
  "memberRoot" | "workspaceIdentity" | "memberId" | "bindingId" | "label"
> & {
  inspect?: (directory: string, signal?: AbortSignal) => Promise<DirectoryInstruction>;
};

function targetKey(target: DirectoryInstructionTarget, directory: string): string {
  return JSON.stringify([
    target.workspaceIdentity?.trim() || target.memberRoot,
    target.memberRoot,
    target.memberId,
    target.bindingId,
    directory,
  ]);
}

function fileKey(source: DirectoryInstructionSnapshot): string | undefined {
  if (!source.path) return;
  const identity = source.workspaceIdentity?.trim() || source.memberRoot;
  return JSON.stringify([
    identity === source.memberRoot
      ? undefined
      : (replaceRemoteWorkspaceIdentityPath(identity, "/") ?? identity),
    source.path,
    source.revision,
  ]);
}

export class TurnDirectoryInstructions {
  private readonly pending = new Map<string, Promise<DirectoryInstructionSnapshot | undefined>>();
  private readonly resolved = new Map<string, DirectoryInstructionSnapshot>();
  private readonly bodies = new Map<string, DirectoryInstructionSnapshot>();
  private readonly published = new Set<string>();
  private readonly recorded = new Set<string>();
  private readonly deliveredBodies = new Set<string>();
  private readonly deliveredTargets = new Set<string>();
  private readonly deliveredLimitedTargets = new Set<string>();
  private readonly deliveredFacts = new Set<string>();
  private deliveredHeader = false;
  private deliveredLimitNotice = false;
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
        if (deduped.status === "limited") source.status = "limited";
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

  private coveredByPublishedAncestor(source: DirectoryInstructionSnapshot): boolean {
    if (source.status !== "loaded" || !source.path || !source.revision) return false;
    const api = projectPathApi(source.directory);
    // 逐级检查同一成员和绑定的已交付范围，避免前缀相似的兄弟目录或中间覆盖规则串用。
    for (let directory = source.directory; ; ) {
      const parent = api.dirname(directory);
      if (parent === directory) return false;
      directory = parent;
      const key = targetKey(source, directory);
      const ancestor = this.resolved.get(key);
      if (!ancestor?.path) continue;
      if (
        ancestor.status !== "loaded" ||
        ancestor.path !== source.path ||
        ancestor.revision !== source.revision
      )
        return false;
      if (this.published.has(key)) return true;
    }
  }

  hasUnpublishedRules(source: DirectoryInstructionSnapshot | undefined): boolean {
    if (!source) return this.targetsLimited && !this.limitNoticePublished;
    const key = fileKey(source);
    // 相同版本的完整规则已覆盖子目录时无需模型重发工具；独立范围仍须先交付。
    return Boolean(
      key &&
      (source.status === "limited" || this.bodies.get(key)?.content?.trim()) &&
      !this.published.has(targetKey(source, source.directory)) &&
      !this.coveredByPublishedAncestor(source),
    );
  }

  private markDelivered(sources: readonly DirectoryInstructionSnapshot[]): void {
    for (const source of sources) {
      const key = targetKey(source, source.directory);
      this.deliveredTargets.add(key);
      if (source.status === "limited") this.deliveredLimitedTargets.add(key);
    }
  }

  publish(): {
    body: string;
    /** 仅包含自上次交付以来新增的目录规则/目标扩展/事实，供常规步骤原地缓存复用。 */
    deltaBody: string;
    sources: AppliedDirectoryInstruction[];
    snapshots: DirectoryInstructionSnapshot[];
  } {
    const snapshots = [...this.resolved.values()];
    const sections: string[] = [];
    const deltaSections: string[] = [];
    for (const [key, rule] of this.bodies) {
      const affected = snapshots.filter((item) => fileKey(item) === key);
      const hasLimited = affected.some((source) => source.status === "limited");
      if (!rule.content?.trim() && !hasLimited) continue;
      for (const source of affected) this.published.add(targetKey(source, source.directory));
      const visible = affected.filter((source) => !this.coveredByPublishedAncestor(source));
      const toLabel = (source: DirectoryInstructionSnapshot) =>
        source.status === "limited" && rule.status !== "limited"
          ? { ...targetLabel(source), status: "limited" }
          : targetLabel(source);
      const full = `${JSON.stringify({ appliesTo: visible.map(toLabel), source: rule.path, status: rule.status })}\n${rule.content ?? ""}${hasLimited ? LIMITED_SUFFIX : ""}`;
      sections.push(full);
      if (!this.deliveredBodies.has(key)) {
        deltaSections.push(full);
        this.deliveredBodies.add(key);
        this.markDelivered(visible);
        continue;
      }
      const added = visible.filter((source) => {
        const tKey = targetKey(source, source.directory);
        return (
          !this.deliveredTargets.has(tKey) ||
          (source.status === "limited" && !this.deliveredLimitedTargets.has(tKey))
        );
      });
      if (added.length > 0) {
        const addedLimited = added.some((source) => source.status === "limited");
        deltaSections.push(
          `${JSON.stringify({ appliesTo: added.map(toLabel), source: rule.path, status: rule.status, reusedEarlierRuleContent: true })}${addedLimited ? LIMITED_SUFFIX : ""}`,
        );
        this.markDelivered(added);
      }
    }
    const formatFacts = (items: readonly DirectoryInstructionSnapshot[]) =>
      `${FACTS_PREFIX}${JSON.stringify(items.map((item) => ({ target: targetLabel(item), evidence: item.facts })))}`;
    const withFacts = snapshots.filter((item) => item.facts);
    if (withFacts.length) sections.push(formatFacts(withFacts));
    const freshFacts = withFacts.filter(
      (item) => !this.deliveredFacts.has(targetKey(item, item.directory)),
    );
    if (freshFacts.length) {
      for (const item of freshFacts) this.deliveredFacts.add(targetKey(item, item.directory));
      deltaSections.push(formatFacts(freshFacts));
    }
    if (this.targetsLimited) {
      this.limitNoticePublished = true;
      sections.push(LIMIT_NOTICE);
      if (!this.deliveredLimitNotice) {
        this.deliveredLimitNotice = true;
        deltaSections.push(LIMIT_NOTICE);
      }
    }
    const fresh = snapshots.filter(
      (source) => !this.recorded.has(targetKey(source, source.directory)),
    );
    for (const source of fresh) this.recorded.add(targetKey(source, source.directory));
    const deltaBody = deltaSections.length
      ? (this.deliveredHeader ? deltaSections : [RULES_HEADER, ...deltaSections]).join("\n\n")
      : "";
    if (deltaSections.length) this.deliveredHeader = true;
    return {
      body: sections.length ? [RULES_HEADER, ...sections].join("\n\n") : "",
      deltaBody,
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
    canDeferForDirectoryInstructions(tool) &&
    !(tool === "Git" && data?.action === "inspect") &&
    owner.hasUnpublishedRules(source)
  );
}
