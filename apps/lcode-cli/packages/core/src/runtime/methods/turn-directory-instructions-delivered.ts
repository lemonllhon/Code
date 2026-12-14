import {
  replaceRemoteWorkspaceIdentityPath,
  type DirectoryInstructionSnapshot,
} from "@lcode/shared";
import {
  isRuntimeAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";

export interface DeliveredDirectoryInstructionsState {
  bodies: ReadonlySet<string>;
  targets: ReadonlySet<string>;
  limitedTargets: ReadonlySet<string>;
  facts: ReadonlySet<string>;
  header: boolean;
  limitNotice: boolean;
  /** status === "loaded" 且带有效 revision 的已交付目标键 -> 规则文件键，供跨轮祖先继承校验。 */
  loadedTargetFiles: ReadonlyMap<string, string>;
}

export interface DeliveredDirectoryInstructionsCollector {
  recordRule(fileKey: string, visibleTargets: readonly DirectoryInstructionSnapshot[]): void;
  recordTargets(visibleTargets: readonly DirectoryInstructionSnapshot[]): void;
  recordFacts(items: readonly DirectoryInstructionSnapshot[]): void;
  markLimitNotice(): void;
  markHeader(): void;
  snapshot(): DeliveredDirectoryInstructionsState;
}

export type DirectoryInstructionScope = Pick<
  DirectoryInstructionSnapshot,
  "memberRoot" | "workspaceIdentity" | "memberId" | "bindingId" | "label"
>;

// 每条活体 project_directory_rules overlay 附带其交付键集合，随 overlay 被 GC 或压缩淘汰自动失效。
const deliveredDirectoryInstructionsByEntry = new WeakMap<
  RuntimeMessageEntry,
  DeliveredDirectoryInstructionsState
>();

export function directoryInstructionTargetKey(
  target: DirectoryInstructionScope,
  directory: string,
): string {
  return JSON.stringify([
    target.workspaceIdentity?.trim() || target.memberRoot,
    target.memberRoot,
    target.memberId,
    target.bindingId,
    directory,
  ]);
}

export function directoryInstructionFileKey(
  source: DirectoryInstructionSnapshot,
): string | undefined {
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

export function directoryInstructionTargetLabel(target: DirectoryInstructionSnapshot) {
  return { member: target.memberId, label: target.label, directory: target.directory };
}

export function isCoveredByLiveDeliveredDirectoryRule(
  delivered: DeliveredDirectoryInstructionsState | undefined,
  source: DirectoryInstructionSnapshot,
  key: string,
): boolean {
  if (!delivered || !source.revision || !delivered.bodies.has(key)) return false;
  const tKey = directoryInstructionTargetKey(source, source.directory);
  return (
    delivered.targets.has(tKey) &&
    (source.status !== "limited" || delivered.limitedTargets.has(tKey))
  );
}

export function createDeliveredDirectoryInstructionsCollector(): DeliveredDirectoryInstructionsCollector {
  const bodies = new Set<string>();
  const targets = new Set<string>();
  const limitedTargets = new Set<string>();
  const facts = new Set<string>();
  const loadedTargetFiles = new Map<string, string>();
  let header = false;
  let limitNotice = false;

  const recordTargets = (visibleTargets: readonly DirectoryInstructionSnapshot[]) => {
    for (const source of visibleTargets) {
      const tKey = directoryInstructionTargetKey(source, source.directory);
      targets.add(tKey);
      if (source.status === "limited") {
        limitedTargets.add(tKey);
      } else if (source.status === "loaded" && source.path && source.revision) {
        const fKey = directoryInstructionFileKey(source);
        if (fKey) loadedTargetFiles.set(tKey, fKey);
      }
    }
  };

  return {
    recordRule(fileKey, visibleTargets) {
      bodies.add(fileKey);
      recordTargets(visibleTargets);
    },
    recordTargets,
    recordFacts(items) {
      for (const item of items) {
        facts.add(directoryInstructionTargetKey(item, item.directory));
      }
    },
    markLimitNotice() {
      limitNotice = true;
    },
    markHeader() {
      header = true;
    },
    snapshot() {
      return {
        bodies,
        targets,
        limitedTargets,
        facts,
        header,
        limitNotice,
        loadedTargetFiles,
      };
    },
  };
}

export function recordDeliveredDirectoryInstructions(
  entry: RuntimeMessageEntry,
  state: DeliveredDirectoryInstructionsState,
): void {
  deliveredDirectoryInstructionsByEntry.set(entry, state);
}

export function collectLiveDeliveredDirectoryInstructions(
  entries: readonly RuntimeMessageEntry[],
): DeliveredDirectoryInstructionsState | undefined {
  const bodies = new Set<string>();
  const targets = new Set<string>();
  const limitedTargets = new Set<string>();
  const facts = new Set<string>();
  const loadedTargetFiles = new Map<string, string>();
  let header = false;
  let limitNotice = false;
  let tracked = false;

  for (const entry of entries) {
    if (!isRuntimeAttachmentEntry(entry) || entry.metadata.source !== "project_directory_rules") {
      continue;
    }
    const delivered = deliveredDirectoryInstructionsByEntry.get(entry);
    if (!delivered) continue;
    tracked = true;
    for (const key of delivered.bodies) bodies.add(key);
    for (const key of delivered.targets) targets.add(key);
    for (const key of delivered.limitedTargets) limitedTargets.add(key);
    for (const key of delivered.facts) facts.add(key);
    for (const [target, file] of delivered.loadedTargetFiles) {
      loadedTargetFiles.set(target, file);
    }
    header ||= delivered.header;
    limitNotice ||= delivered.limitNotice;
  }

  if (!tracked) return undefined;
  return {
    bodies,
    targets,
    limitedTargets,
    facts,
    header,
    limitNotice,
    loadedTargetFiles,
  };
}
