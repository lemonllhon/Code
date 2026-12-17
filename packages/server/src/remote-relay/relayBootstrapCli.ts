/* 自建远控网关容器 PID 1 守护父进程：负责选择最高已验证版本、exit(75) 毫秒级热切换与启动失败自动回滚。 */
import { fork, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareSemver, isConfiguredAccessKeyValid, isValidSemver } from "./relayCrypto.js";
import { parseRelayBundleMeta } from "./relayTarExtract.js";
import { EXIT_CODE_RELOAD } from "./relayTypes.js";
import type { RelayCurrentReleasePointer } from "./relayUpdater.js";

export interface RelaySupervisorOptions {
  builtinDir: string;
  dataDir: string;
  env?: NodeJS.ProcessEnv;
  bootTimeoutMs?: number;
  onReady?: (info: { version: string; port?: number; releaseRoot: string }) => void;
}

interface SelectedRelease {
  version: string;
  releaseRoot: string;
  entryScript: string;
  source: "pointer" | "builtin";
  previousVersion: string | null;
}

function readReleaseEntry(releaseRoot: string): { version: string; entryScript: string } | null {
  try {
    const meta = parseRelayBundleMeta(readFileSync(join(releaseRoot, "bundle-meta.json"), "utf8"));
    const entryScript = join(releaseRoot, "server", "relay-server.cjs");
    if (!existsSync(entryScript)) return null;
    return { version: meta.version, entryScript };
  } catch (readErr) {
    void readErr;
    return null;
  }
}

export function selectActiveRelayRelease(builtinDir: string, dataDir: string): SelectedRelease {
  const builtinResolved = resolve(builtinDir);
  const builtin = readReleaseEntry(builtinResolved);
  if (!builtin) {
    throw new Error(
      `Invalid builtin relay directory (missing bundle-meta.json or server): ${builtinResolved}`,
    );
  }

  const pointerPath = resolve(dataDir, "releases", "current.json");
  if (existsSync(pointerPath)) {
    try {
      const pointer = JSON.parse(
        readFileSync(pointerPath, "utf8"),
      ) as Partial<RelayCurrentReleasePointer>;
      if (
        typeof pointer.version === "string" &&
        isValidSemver(pointer.version) &&
        compareSemver(pointer.version, builtin.version) >= 0
      ) {
        const candidateRoot = resolve(dataDir, "releases", `v${pointer.version}`);
        const candidate = readReleaseEntry(candidateRoot);
        if (candidate && candidate.version === pointer.version) {
          return {
            version: candidate.version,
            releaseRoot: candidateRoot,
            entryScript: candidate.entryScript,
            source: "pointer",
            previousVersion:
              typeof pointer.previousVersion === "string" && isValidSemver(pointer.previousVersion)
                ? pointer.previousVersion
                : null,
          };
        }
      }
    } catch (pointerErr) {
      void pointerErr;
    }
  }

  return {
    version: builtin.version,
    releaseRoot: builtinResolved,
    entryScript: builtin.entryScript,
    source: "builtin",
    previousVersion: null,
  };
}

function rollbackBrokenPointer(builtinDir: string, dataDir: string, broken: SelectedRelease): void {
  const pointerPath = resolve(dataDir, "releases", "current.json");
  const builtin = readReleaseEntry(resolve(builtinDir));
  if (
    broken.previousVersion &&
    broken.previousVersion !== broken.version &&
    (!builtin || compareSemver(broken.previousVersion, builtin.version) > 0)
  ) {
    const prevRoot = resolve(dataDir, "releases", `v${broken.previousVersion}`);
    const prevMetaPath = join(prevRoot, "bundle-meta.json");
    if (existsSync(prevMetaPath) && readReleaseEntry(prevRoot)) {
      try {
        const prevMeta = parseRelayBundleMeta(readFileSync(prevMetaPath, "utf8"));
        const rolledBack: RelayCurrentReleasePointer = {
          version: prevMeta.version,
          previousVersion: null,
          serverRuntimeSha256: prevMeta.serverRuntimeSha256,
          webAssetsSha256: prevMeta.webAssetsSha256,
          updatedAt: Date.now(),
        };
        writeFileSync(pointerPath, JSON.stringify(rolledBack, null, 2), "utf8");
        return;
      } catch (rollbackWriteErr) {
        void rollbackWriteErr;
      }
    }
  }
  rmSync(pointerPath, { force: true });
}

export function startRelaySupervisor(options: RelaySupervisorOptions): {
  stop: () => Promise<void>;
  done: Promise<number>;
} {
  const env = options.env ?? process.env;
  if (!isConfiguredAccessKeyValid(env.REMOTE_ACCESS_KEY)) {
    throw new Error(
      "REMOTE_ACCESS_KEY must be set to at least 32 characters before starting lcode-remote-relay",
    );
  }
  const bootTimeoutMs = options.bootTimeoutMs ?? 15_000;
  let stopping = false;
  let activeChild: ChildProcess | null = null;

  const done = (async (): Promise<number> => {
    let rollbackAttempts = 0;
    while (!stopping) {
      const selected = selectActiveRelayRelease(options.builtinDir, options.dataDir);
      let childReady = false;

      const exitResult = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
        (resolveExit) => {
          const child = fork(selected.entryScript, [], {
            env: {
              ...env,
              RELAY_RELEASE_ROOT: selected.releaseRoot,
              RELAY_DATA_DIR: resolve(options.dataDir),
            },
            stdio: ["ignore", "inherit", "inherit", "ipc"],
          });
          activeChild = child;

          const bootTimer = setTimeout(() => {
            if (!childReady && !stopping) {
              console.error(
                `[relay-bootstrap] v${selected.version} timed out waiting for ready signal, killing`,
              );
              child.kill("SIGKILL");
            }
          }, bootTimeoutMs);
          bootTimer.unref?.();

          child.on("message", (msg: unknown) => {
            if (
              typeof msg === "object" &&
              msg !== null &&
              (msg as { type?: unknown }).type === "relay:ready"
            ) {
              childReady = true;
              rollbackAttempts = 0;
              clearTimeout(bootTimer);
              const payload = msg as { version?: unknown; port?: unknown };
              options.onReady?.({
                version: typeof payload.version === "string" ? payload.version : selected.version,
                port: typeof payload.port === "number" ? payload.port : undefined,
                releaseRoot: selected.releaseRoot,
              });
            }
          });

          child.once("exit", (code, signal) => {
            clearTimeout(bootTimer);
            if (activeChild === child) activeChild = null;
            resolveExit({ code, signal });
          });
        },
      );

      if (stopping) {
        return 0;
      }

      if (exitResult.code === EXIT_CODE_RELOAD) {
        continue;
      }

      if (!childReady && selected.source === "pointer" && rollbackAttempts < 2) {
        rollbackAttempts += 1;
        console.warn(
          `[relay-bootstrap] release v${selected.version} failed before readiness (code=${String(exitResult.code)}), rolling back`,
        );
        rollbackBrokenPointer(options.builtinDir, options.dataDir, selected);
        continue;
      }

      return exitResult.code ?? 1;
    }
    return 0;
  })();

  return {
    done,
    async stop() {
      stopping = true;
      if (activeChild) {
        activeChild.kill("SIGTERM");
      }
      await done;
    },
  };
}

const cliEntryPath = process.argv[1];
const invokedDirectly =
  typeof cliEntryPath === "string" &&
  cliEntryPath.length > 0 &&
  resolve(cliEntryPath) === resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  const builtinDir = resolve(process.env.RELAY_BUILTIN_DIR ?? "/app/builtin");
  const dataDir = resolve(process.env.RELAY_DATA_DIR ?? "/data");
  try {
    const supervisor = startRelaySupervisor({ builtinDir, dataDir });
    process.on("SIGTERM", () => void supervisor.stop());
    process.on("SIGINT", () => void supervisor.stop());
    void supervisor.done.then((code) => {
      process.exit(code);
    });
  } catch (err) {
    console.error("[relay-bootstrap] fatal:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
