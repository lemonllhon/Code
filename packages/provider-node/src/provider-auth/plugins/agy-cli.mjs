import { access, stat, mkdtemp, writeFile, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { agyCandidates, ownAgyPath } from "../vendor/agy-cli/platform.mjs.source";
import { homeIdOfAuth, homeOf, inAccount } from "../vendor/agy-cli/account.mjs.source";
import { storedEmail } from "../vendor/agy-cli/signin.mjs.source";
import mcpSource from "../vendor/agy-cli/mcp-server.mjs.source?text";
import { buildWindowsAgyMcp, agyMcpShell } from "./agy-windows-mcp.mjs";
import { readLinuxAgySignIn } from "./agy-linux-signin.mjs";
import { ensureManagedAgy, agyPlatform } from "./agy-cli-install.mjs";
import { runAgyStartup, readAgyStartupDiagnostic } from "./agy-cli-startup.mjs";

const baseURL = "https://agy.lcode.invalid/v1";
// Windows 在编译器/子进程 close 后仍可能短暂锁定 nc.exe，实测 rm 报 EPERM。
// 仅重试原目录的文件删除；父 transport 的子树确认与关闭预算不变，最终失败仍向上传递。
const removeBridgeFolder = (folder) =>
  rm(folder, {
    recursive: true,
    force: true,
    ...(process.platform === "win32" ? { maxRetries: 3, retryDelay: 25 } : {}),
  });
const missing = () =>
  Object.assign(new Error("OAUTH_AGY_CLI_REQUIRED"), { code: "OAUTH_AGY_CLI_REQUIRED" });
async function findCli(fixtureDirectory) {
  const candidates = fixtureDirectory
    ? [process.env.AGY_PATH, ownAgyPath(process.env, homedir())]
    : agyCandidates(process.env, homedir());
  for (const file of candidates) {
    try {
      await access(file, constants.X_OK);
      if (!(await stat(file)).isFile()) continue;
      return file;
    } catch {}
  }
}
async function requireCli(fixtureDirectory) {
  if (!(await findCli(fixtureDirectory))) throw missing();
}
const email = (value) => (typeof value === "string" ? value.trim().toLowerCase() : "");
async function identity(grant) {
  const own = await inAccount(homeOf(homeIdOfAuth(grant)), () => storedEmail());
  if (!email(own) || (grant?.accountId && email(own) !== email(grant.accountId)))
    throw Object.assign(
      new Error(
        "The local agy account changed or is signed out; connect the current account again",
      ),
      { signIn: "expired" },
    );
  return email(own);
}

export async function createAgyCliPlugin(input = {}) {
  globalThis.__lcodeReadLinuxAgySignIn = readLinuxAgySignIn;
  globalThis.__lcodeAgyToolContinuation = (report) => input.reportToolContinuation?.(report);
  globalThis.__lcodeAgyStartupDiagnostic = readAgyStartupDiagnostic;
  globalThis.__lcodeAgyStartup = (proc, step, budgetMs) =>
    runAgyStartup(proc, step, {
      budgetMs,
      signal: input.operationSignal?.(),
      // 外层 stop 可能早于异步 mkdtemp 返回；迟到清理需在准备真正结束后再做。
      onLate: async () => {
        await proc.stop();
        if (proc.workspace) await rm(proc.workspace, { recursive: true, force: true });
      },
    });
  // 夹具路径只由 Host 内部测试注入，Renderer 不能指定可执行文件或账号目录。
  if (input.agyDirectory) {
    // Worker 夹具隔离用户的真实安装与登录；只能使用 Host 注入的临时目录。
    process.env.PATH = "";
    delete process.env.Path;
    process.env.HOME = input.agyDirectory;
    process.env.USERPROFILE = input.agyDirectory;
    process.env.LOCALAPPDATA = join(input.agyDirectory, "data");
    process.env.XDG_DATA_HOME = join(input.agyDirectory, "data");
    process.env.XDG_STATE_HOME = join(input.agyDirectory, "state");
    process.env.AGY_PATH = join(
      input.agyDirectory,
      process.platform === "win32" ? "agy.cmd" : "agy",
    );
  }
  const folder = await mkdtemp(join(input.agyDirectory || tmpdir(), "lcode-agy-mcp-"));
  try {
    const script = join(folder, "mcp-server.mjs");
    await writeFile(script, mcpSource, { mode: 0o600 });
    globalThis.__lcodeAgyMcpPath = script;
    globalThis.__lcodeAgyMcpShell = agyMcpShell;
    let bridge;
    const prepareBridge = () =>
      process.platform === "win32"
        ? (bridge ??= buildWindowsAgyMcp(folder))
        : Promise.resolve(folder);
    globalThis.__lcodeAgyWindowsNcDir = prepareBridge;
    process.env.LCODE_AGY_MCP_NODE = process.execPath;
    process.env.LCODE_AGY_MCP_SERVER = script;
    const { AntigravityBridgePlugin } = await import("../vendor/agy-cli/index.mjs.source");
    const hooks = await AntigravityBridgePlugin();
    const prepareCli = async () => {
      if (await findCli(input.agyDirectory)) return;
      const signal = AbortSignal.any(
        [input.operationSignal?.(), AbortSignal.timeout(10 * 60_000)].filter(Boolean),
      );
      const install = () =>
        ensureManagedAgy({
          bin: ownAgyPath(process.env, homedir()),
          platform: agyPlatform(),
          signal,
        });
      // 安装只来自显式授权，目录/额度/推理缺失依赖仍直接返回原依赖事实。
      await (input.withDependencyPreparation
        ? input.withDependencyPreparation(install)
        : install());
      signal.throwIfAborted();
      await requireCli(input.agyDirectory);
      if (input.agyDirectory) process.env.AGY_PATH = ownAgyPath(process.env, homedir());
    };
    // 仅适配 LCode 的公开渠道；上游包、账号目录和真正的 agy 可执行文件保持原身份。
    hooks.auth.provider = "antigravity-cli";
    hooks.provider.id = "antigravity-cli";
    const methods = hooks.auth.methods;
    const current = async (getAuth) => {
      await requireCli(input.agyDirectory);
      await prepareBridge();
      const grant = await getAuth();
      if (!grant?.accountId) throw new Error("Reconnect agy to verify its account identity");
      await identity(grant);
      return grant;
    };
    hooks.auth.methods = [
      {
        type: "oauth",
        label: "Import current agy sign-in",
        authorize: async () => {
          await prepareCli();
          await prepareBridge();
          return {
            method: "auto",
            instructions:
              "Read the current agy Google sign-in on this Host. LCode downloads the official CLI if missing; this import still requires an existing sign-in.",
            callback: async () => ({ type: "success", key: "agy", accountId: await identity() }),
          };
        },
      },
      ...methods.map((method) => ({
        ...method,
        authorize: async (...args) => {
          await prepareCli();
          await prepareBridge();
          const challenge = await method.authorize(...args);
          if (!challenge?.callback) return challenge;
          return {
            ...challenge,
            callback: async (...values) => {
              const result = await challenge.callback(...values);
              if (result.type !== "success") return result;
              return { ...result, accountId: await identity(result) };
            },
          };
        },
      })),
    ];
    delete hooks.auth.cli;
    delete hooks.auth.import;
    delete hooks.auth.importFrom;
    delete hooks.auth.importFroms;
    const loader = hooks.auth.loader;
    hooks.auth.loader = async (getAuth) => {
      const grant = await current(getAuth);
      const loaded = await loader(async () => grant);
      return {
        ...loaded,
        baseURL,
        fetch: async (...args) => {
          await current(getAuth);
          return loaded.fetch(...args);
        },
      };
    };
    const usage = hooks.auth.usage;
    hooks.auth.usage = async (getAuth, provider, options) => {
      const grant = await current(getAuth);
      // 保留 Host 手动查询的 printOnly 和取消域，不能降级为后台读取。
      return usage(async () => grant, provider, options);
    };
    const models = hooks.provider.models;
    hooks.provider.models = async (provider, context) => {
      const grant = await current(async () => context.auth);
      const catalog = await models(provider, { ...context, auth: grant });
      for (const model of Object.values(catalog)) {
        model.api = { ...model.api, url: baseURL };
        model.tool_call = true;
        model.routingPortability = "provider-session-bound";
        if (model.reasoning) model.reasoningEfforts = Object.keys(model.variants ?? {});
      }
      return catalog;
    };
    hooks.config = async (config) => {
      config.provider ??= {};
      config.provider["antigravity-cli"] = {
        name: "Antigravity CLI",
        npm: "@ai-sdk/anthropic",
        api: baseURL,
        models: {},
      };
    };
    hooks.dispose = () => removeBridgeFolder(folder);
    return hooks;
  } catch (error) {
    await removeBridgeFolder(folder);
    throw error;
  }
}
