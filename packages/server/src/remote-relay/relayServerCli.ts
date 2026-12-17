/* 自建远控网关工作子进程入口（由 relay-bootstrap 守护进程拉起，也可独立直接运行）。 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isConfiguredAccessKeyValid, sha256Hex } from "./relayCrypto.js";
import { createSelfHostedRelayServer } from "./relayHttpServer.js";
import { parseRelayBundleMeta } from "./relayTarExtract.js";
import { DEFAULT_RELAY_UPDATE_ORIGIN, EXIT_CODE_RELOAD } from "./relayTypes.js";

function parseBooleanEnv(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined) return defaultValue;
  const normalized = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return defaultValue;
}

export async function runRelayWorkerProcess(): Promise<void> {
  const accessKey = process.env.REMOTE_ACCESS_KEY ?? "";
  if (!isConfiguredAccessKeyValid(accessKey)) {
    console.error(
      "[lcode-remote-relay] FATAL: REMOTE_ACCESS_KEY must be set to at least 32 characters (fail-closed).",
    );
    process.exit(1);
  }

  const releaseRoot = process.env.RELAY_RELEASE_ROOT
    ? resolve(process.env.RELAY_RELEASE_ROOT)
    : resolve(fileURLToPath(new URL("..", import.meta.url)));
  const dataDir = resolve(process.env.RELAY_DATA_DIR ?? "/data");
  const port = Number.parseInt(process.env.PORT ?? "8787", 10);
  const host = (process.env.HOST ?? "0.0.0.0").trim() || "0.0.0.0";

  let serverVersion = (process.env.RELAY_SERVER_VERSION ?? "").trim() || "0.0.0";
  let serverRuntimeSha256 = (process.env.RELAY_SERVER_RUNTIME_SHA256 ?? "").trim();
  try {
    const meta = parseRelayBundleMeta(
      readFileSync(resolve(releaseRoot, "bundle-meta.json"), "utf8"),
    );
    serverVersion = meta.version;
    serverRuntimeSha256 = meta.serverRuntimeSha256;
  } catch (metaErr) {
    void metaErr;
    if (!serverRuntimeSha256) {
      try {
        serverRuntimeSha256 = sha256Hex(readFileSync(fileURLToPath(import.meta.url)));
      } catch (selfReadErr) {
        void selfReadErr;
        serverRuntimeSha256 = sha256Hex(`fallback-${serverVersion}`);
      }
    }
  }

  const publicDir = process.env.RELAY_PUBLIC_DIR
    ? resolve(process.env.RELAY_PUBLIC_DIR)
    : resolve(releaseRoot, "public");

  let shuttingDown = false;
  const server = createSelfHostedRelayServer({
    accessKey,
    dataDir,
    publicDir,
    serverVersion,
    serverRuntimeSha256,
    feedOrigin: process.env.RELAY_UPDATE_ORIGIN ?? DEFAULT_RELAY_UPDATE_ORIGIN,
    autoUpdate: parseBooleanEnv(process.env.RELAY_AUTO_UPDATE, true),
    onRequestReload: (targetVersion) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.info(`[lcode-remote-relay] reloading worker process into v${targetVersion}`);
      void server.close(true).finally(() => {
        process.exit(EXIT_CODE_RELOAD);
      });
    },
  });

  const bound = await server.listen(Number.isFinite(port) && port >= 0 ? port : 8787, host);
  console.info(
    `[lcode-remote-relay] v${serverVersion} listening on ${bound.host}:${bound.port} (mode=relay-only, auth=access-key)`,
  );
  if (typeof process.send === "function") {
    process.send({ type: "relay:ready", version: serverVersion, port: bound.port });
  }

  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(`[lcode-remote-relay] received ${signal}, shutting down cleanly`);
    void server.close(false).finally(() => {
      process.exit(0);
    });
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

const cliEntryPath = process.argv[1];
const invokedDirectly =
  typeof cliEntryPath === "string" &&
  cliEntryPath.length > 0 &&
  resolve(cliEntryPath) === resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  void runRelayWorkerProcess().catch((err) => {
    console.error("[lcode-remote-relay] fatal startup error:", err);
    process.exit(1);
  });
}
