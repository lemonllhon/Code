import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { atomicWritePrivateTextFile, withFileLock } from "./privateFilePersistence.js";
import {
  directoryCorrection,
  ruleSuggestionScopeSchema,
  ruleSuggestionActionSchema,
  type RuleSuggestionAction,
  type RuleSuggestionScope,
  type RuleSuggestionView,
} from "../domains/extensions/ruleSuggestions.js";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const stateSchema = z.strictObject({
  enabled: z.boolean(),
  items: z
    .array(
      z.strictObject({
        id: z.string(),
        text: z.string(),
        dismissed: z.boolean(),
        evidence: z.array(z.strictObject({ session: z.string(), command: z.string() })).max(2),
      }),
    )
    .max(128),
});
type State = z.infer<typeof stateSchema>;
async function load(path: string): Promise<State> {
  try {
    const state = stateSchema.parse(JSON.parse(await readFile(path, "utf8")));
    // 旧记录可能保存了关闭值；保留已有证据，按当前全项目规则继续采集。
    return { ...state, enabled: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { enabled: true, items: [] };
  }
}
function view(state: State): RuleSuggestionView {
  return {
    enabled: state.enabled,
    pending: state.items
      .filter((item) => !item.dismissed && item.evidence.length >= 2)
      .map(({ id, text, evidence }) => ({ id, text, count: evidence.length })),
  };
}
export function createDirectoryRuleSuggestions(libraryPath: string) {
  function pathFor(input: RuleSuggestionScope) {
    const scope = ruleSuggestionScopeSchema.parse(input);
    const dir = scope.directory;
    return join(
      dirname(libraryPath),
      "directory-rule-suggestions",
      hash(
        JSON.stringify([
          scope.projectId,
          scope.workspaceIdentity?.trim() || dir,
          dir,
          ...(scope.deviceId ? [scope.deviceId] : []),
        ]),
      ) + ".json",
    );
  }
  async function mutate(scope: RuleSuggestionScope, edit: (state: State) => void) {
    const path = pathFor(scope);
    return withFileLock(path, async () => {
      const state = await load(path);
      edit(state);
      await atomicWritePrivateTextFile(path, JSON.stringify(state));
      return view(state);
    });
  }
  return {
    async withdraw(sessionIds: readonly string[], commandIds?: readonly string[]) {
      if (!sessionIds.length || commandIds?.length === 0) return;
      const sessions = new Set(sessionIds.map(hash));
      const commands = commandIds && new Set(commandIds.map(hash));
      const folder = join(dirname(libraryPath), "directory-rule-suggestions");
      const names = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return [];
      });
      const matches = (evidence: { session: string; command: string }) =>
        sessions.has(evidence.session) && (!commands || commands.has(evidence.command));
      for (const name of names) {
        if (!/^[a-f0-9]{64}\.json$/u.test(name)) continue;
        const path = join(folder, name);
        if (!(await load(path)).items.some((item) => item.evidence.some(matches))) continue;
        await withFileLock(path, async () => {
          const state = await load(path);
          for (const item of state.items) item.evidence = item.evidence.filter((e) => !matches(e));
          state.items = state.items.filter((item) => item.evidence.length || item.dismissed);
          await atomicWritePrivateTextFile(path, JSON.stringify(state));
        });
      }
    },
    async read(scope: RuleSuggestionScope) {
      return view(await load(pathFor(scope)));
    },
    async change(scope: RuleSuggestionScope, input: RuleSuggestionAction) {
      const action = ruleSuggestionActionSchema.parse(input);
      // 旧客户端仍可能发送开关操作，只读取现状，避免清空历史或写入关闭值。
      if (action.type === "enable") return view(await load(pathFor(scope)));
      return mutate(scope, (state) => {
        if (action.type === "clear") state.items = [];
        else {
          const item = state.items.find((i) => i.id === action.id);
          if (item) item.dismissed = true;
        }
      });
    },
    async record(scope: RuleSuggestionScope, input: string, sessionId: string, commandId: string) {
      const text = directoryCorrection(input);
      if (!text) return;
      await mutate(scope, (state) => {
        const id = hash(text);
        let item = state.items.find((i) => i.id === id);
        if (!item) {
          if (state.items.length >= 128) return;
          item = { id, text, dismissed: false, evidence: [] };
          state.items.push(item);
        }
        const session = hash(sessionId),
          command = hash(commandId);
        if (
          !item.dismissed &&
          item.evidence.length < 2 &&
          !item.evidence.some((e) => e.command === command)
        )
          item.evidence.push({ session, command });
      });
    },
  };
}
