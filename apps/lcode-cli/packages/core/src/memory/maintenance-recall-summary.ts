import type { ProjectMemoryEffectPort, ProjectMemoryOperationOptions } from "@lcode/contracts";

type ReadSession = NonNullable<ProjectMemoryEffectPort["readSessionTurns"]>;
type Usage = { fileName: string; count: number; characters: number };
type Pair = { files: string[]; count: number };
export type RecallSummary =
  | { status: "disabled" | "unavailable" | "empty" }
  | {
      status: "observed";
      turns: number;
      entries: number;
      characters: number;
      top: Usage[];
      pairs: Pair[];
    };

export async function summarizeRecall(
  input: Parameters<ReadSession>[0] &
    ProjectMemoryOperationOptions & {
      enabled: boolean;
      sourceMessageIds: ReadonlySet<string>;
      muted: ReadonlySet<string>;
    },
  read?: ReadSession,
): Promise<RecallSummary> {
  const { rootDir, sessionId, workspaceKey, signal, trace } = input;
  signal?.throwIfAborted();
  if (!input.enabled) return { status: "disabled" };
  if (!read) return { status: "unavailable" };
  // 观察台账缺失或暂时不可读，不应导致显式整理失败，更不能视作“从未召回”。
  const records = await read({ rootDir, sessionId, workspaceKey }, { signal, trace }).catch(
    () => undefined,
  );
  signal?.throwIfAborted();
  if (!records) return { status: "unavailable" };
  const files = new Map<string, Usage>();
  const pairs = new Map<string, Pair>();
  let turns = 0,
    entries = 0,
    characters = 0;
  for (const turn of records) {
    if (
      turn.sessionId !== sessionId ||
      turn.workspaceKey !== workspaceKey ||
      !turn.sourceMessageId ||
      !input.sourceMessageIds.has(turn.sourceMessageId)
    )
      continue;
    const names: string[] = [];
    for (const { fileName, injectedCharacters } of turn.entries) {
      if (input.muted.has(fileName)) continue;
      const item = files.get(fileName) ?? { fileName, count: 0, characters: 0 };
      item.count++;
      item.characters += injectedCharacters;
      files.set(fileName, item);
      entries++;
      characters += injectedCharacters;
      // 每轮最多 4 项。同现只作为核对线索，不能据此判定内容相同。
      for (const name of names) {
        const pair = [name, fileName].sort();
        const key = JSON.stringify(pair);
        pairs.set(key, { files: pair, count: (pairs.get(key)?.count ?? 0) + 1 });
      }
      names.push(fileName);
    }
    if (names.length) turns++;
  }
  if (!turns) return { status: "empty" };
  return {
    status: "observed",
    turns,
    entries,
    characters,
    top: [...files.values()]
      .sort((a, b) => b.count - a.count || b.characters - a.characters)
      .slice(0, 12),
    pairs: [...pairs.values()]
      .filter((p) => p.count > 1)
      .sort((a, b) => b.count - a.count)
      .slice(0, 5),
  };
}
