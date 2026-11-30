import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  SESSION_ENTRY_SOURCE_CHECKOUT,
  type SessionId,
  type SessionStorePort,
} from "@lcode/contracts";
import { z } from "zod";

const execFileAsync = promisify(execFile);
const checkoutSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("branch"), value: z.string().startsWith("refs/heads/") }),
  z.object({
    kind: z.literal("detached"),
    value: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u),
  }),
]);

type SourceCheckout = z.infer<typeof checkoutSchema>;
type GitCommandError = Error & { code?: string | number; stderr?: string };

async function readSourceCheckout(
  cwd: string,
  signal: AbortSignal,
): Promise<SourceCheckout | null> {
  const readGit = async (...args: string[]) => {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      signal,
      timeout: 3_000,
      windowsHide: true,
    });
    return stdout.trim();
  };

  try {
    if ((await readGit("rev-parse", "--is-inside-work-tree")) !== "true") return null;
  } catch (error) {
    const { code, stderr } = error as GitCommandError;
    if (code === "ENOENT" || (code === 128 && stderr?.includes("not a git repository")))
      return null;
    throw error;
  }

  try {
    return checkoutSchema.parse({
      kind: "branch",
      value: await readGit("symbolic-ref", "--quiet", "HEAD"),
    });
  } catch (error) {
    if ((error as GitCommandError).code !== 1) throw error;
    const value = await readGit("rev-parse", "--verify", "HEAD");
    return checkoutSchema.parse({ kind: "detached", value });
  }
}

function describeCheckout(checkout: SourceCheckout | null): string {
  if (!checkout) return "no Git checkout";
  return checkout.kind === "branch"
    ? checkout.value.slice("refs/heads/".length)
    : `detached HEAD ${checkout.value.slice(0, 12)}`;
}

export async function checkSourceCheckout(
  store: SessionStorePort | undefined,
  sessionID: SessionId,
  cwd: string,
  signal: AbortSignal,
): Promise<void> {
  if (!store?.sessionEntries || !store.saveSessionEntry) return;
  const selection = { sessionID, type: SESSION_ENTRY_SOURCE_CHECKOUT, limit: 1 };
  let [entry] = await store.sessionEntries(selection);
  const current = await readSourceCheckout(cwd, signal);
  if (!entry && current) {
    signal.throwIfAborted();
    const now = Date.now();
    // 源目录 checkout 会被其它会话或外部 Git 改变。持久化首个检出事实，冷恢复时仍与同一引用核对。
    await store.saveSessionEntry({
      ...selection,
      id: `${sessionID}:source_checkout`,
      time: { created: now, updated: now },
      touchSession: false,
      data: current,
    });
    // 多连接同时执行共享许可时，读取 SQLite 保留的首条记录。
    [entry] = await store.sessionEntries(selection);
  }
  if (!entry) return;
  const expected = checkoutSchema.parse(entry.data);
  if (current?.kind !== expected.kind || current.value !== expected.value) {
    throw new Error(
      `Git checkout changed from ${describeCheckout(expected)} to ${describeCheckout(current)}. This session uses ${describeCheckout(expected)}.`,
    );
  }
}
