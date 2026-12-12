import { execFile } from "node:child_process";
import { promisify } from "node:util";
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

async function inspectLanguageServers(root: string, dataBaseDir: string) {
  const command = resolveDefaultLCodeAgentCommand({ workspacePath: root, workspaceKey: root });
  // 只用本机随包 JS 入口；不执行工作区或自定义 Agent 指定的命令。
  if (!command?.storagePreparationEntry) throw new Error("Bundled CLI unavailable");
  const { stdout } = await promisify(execFile)(
    command.command,
    [command.storagePreparationEntry, "--lsp-status", root],
    {
      env: { ...process.env, ...command.env, LCODE_DATA_BASE_DIR: dataBaseDir },
      encoding: "utf8",
      windowsHide: true,
      timeout: 15_000,
      maxBuffer: 128 * 1024,
    },
  );
  return JSON.parse(stdout) as unknown;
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
