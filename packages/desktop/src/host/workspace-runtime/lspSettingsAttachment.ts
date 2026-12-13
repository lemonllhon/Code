import { Worker } from "node:worker_threads";
import {
  ISettingService,
  ILCodeAgentService,
  type ServiceCollection,
  type LCodeAgentV4ClientMode,
} from "@lcode/services";
import {
  createLspSettings,
  getLocalLspConnections,
  registerServiceResourceDisposer,
  resolveDefaultLCodeAgentCommand,
} from "@lcode/services/node";

const byHost = new WeakMap<ServiceCollection, ReturnType<typeof createLspSettings>>();
const LSP_INSPECT_TIMEOUT_MS = 15_000;
const LSP_INSPECT_MAX_STDOUT_BYTES = 128 * 1024;

/**
 * 在 Host 进程内的 Worker 线程执行 `lcode.cjs --lsp-status` 只读探测。
 * 原因：桌面端 `resolveDefaultLCodeAgentCommand()` 返回的 `command` 是 `process.execPath`
 * （Windows 上为 `IMAGE_SUBSYSTEM_WINDOWS_GUI` 的 `LCode.exe` / `electron.exe`）；用 `execFile`
 * 拉起 GUI 子系统可执行文件且带 `ELECTRON_RUN_AS_NODE=1` 时，Windows 会自动切出 `IDC_APPSTARTING`
 * 鼠标转蓝圈直至子进程退出。改用 `worker_threads.Worker` 与 `storagePreparationProcesses.ts` 同构，
 * 不再触发 `CreateProcessW` GUI 启动反馈，同时保持独立 `env`/超时与输出上限隔离。
 */
export function runLspStatusInWorker(
  entry: string,
  root: string,
  env: NodeJS.ProcessEnv,
  options: { timeoutMs?: number; maxBufferBytes?: number } = {},
): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? LSP_INSPECT_TIMEOUT_MS;
  const maxBufferBytes = options.maxBufferBytes ?? LSP_INSPECT_MAX_STDOUT_BYTES;
  return new Promise((resolve, reject) => {
    const worker = new Worker(entry, {
      argv: ["--lsp-status", root],
      env,
      stdout: true,
      stderr: true,
    });
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    let failure: unknown;

    const fail = (error: unknown) => {
      failure ??= error;
      void worker.terminate();
    };
    const timer = setTimeout(() => {
      fail(new Error("LSP status inspection timed out"));
    }, timeoutMs);

    worker.stderr.resume();
    worker.stdout.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBufferBytes) {
        fail(new Error("LSP status output exceeded buffer limit"));
        return;
      }
      chunks.push(buf);
    });
    worker.once("error", (error) => {
      failure ??= error;
    });
    worker.once("exit", (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (failure) {
        reject(failure);
        return;
      }
      if (code !== 0) {
        reject(new Error(`LSP status inspection exited with code ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown);
      } catch (error) {
        reject(error);
      }
    });
  });
}

async function inspectLanguageServers(root: string, dataBaseDir: string) {
  const command = resolveDefaultLCodeAgentCommand({ workspacePath: root, workspaceKey: root });
  // 只用本机随包 JS 入口；不执行工作区或自定义 Agent 指定的命令。
  if (!command?.storagePreparationEntry) throw new Error("Bundled CLI unavailable");
  return runLspStatusInWorker(command.storagePreparationEntry, root, {
    ...process.env,
    ...command.env,
    LCODE_DATA_BASE_DIR: dataBaseDir,
  });
}

export function attachLspSettings(
  overrides: Map<string, unknown>,
  services: ServiceCollection,
  mode: LCodeAgentV4ClientMode,
  kind: "local" | "remote",
) {
  if (kind !== "local" || mode !== "desktop-continuous") return;
  const settings = services.getOptional(ISettingService);
  if (!settings) return;
  // 重连和临时 attachment 共用同一 Host 的检查记录，生命周期不跟随某个设置页。
  let owner = byHost.get(services);
  if (!owner) {
    owner = createLspSettings(
      () => settings.get(),
      inspectLanguageServers,
      undefined,
      undefined,
      getLocalLspConnections(services.getOptional(ILCodeAgentService)),
    );
    byHost.set(services, owner);
    registerServiceResourceDisposer(services, owner.dispose);
  }
  overrides.set(ISettingService.channelName, {
    ...settings,
    getLspSettings: owner.getLspSettings,
    getLspWorkspaceStatuses: owner.getLspWorkspaceStatuses,
    onDynamicLspWorkspaceStatusesChanged: owner.onDynamicLspWorkspaceStatusesChanged,
    updateLspSettings: owner.updateLspSettings,
    notifyLspWorkspaceActivated: owner.notifyLspWorkspaceActivated,
  });
}
