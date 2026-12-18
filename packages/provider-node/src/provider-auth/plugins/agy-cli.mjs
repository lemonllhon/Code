import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { agyCandidates, ownAgyPath } from "../vendor/agy-cli/platform.mjs.source";
import { homeIdOfAuth, homeOf, inAccount } from "../vendor/agy-cli/account.mjs.source";
import { readStoredIdentity } from "../vendor/agy-cli/signin.mjs.source";
import mcpSource from "../vendor/agy-cli/mcp-server.mjs.source?text";
import {
  agyBridgeCacheRoot,
  agyMcpShell,
  buildWindowsAgyMcp,
  ensureCachedWindowsAgyMcp,
} from "./agy-windows-mcp.mjs";
import { createWindowsAgySignInReader } from "./agy-windows-cred.mjs";
import { readLinuxAgySignIn } from "./agy-linux-signin.mjs";
import { ensureManagedAgy, agyPlatform } from "./agy-cli-install.mjs";
import { runAgyStartup, readAgyStartupDiagnostic } from "./agy-cli-startup.mjs";

const baseURL = "https://agy.lcode.invalid/v1";
const MCP_SOURCE_HASH = createHash("sha256").update(mcpSource).digest("hex").slice(0, 16);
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
const email = (value) => (typeof value === "string" ? value.trim().toLowerCase() : "");

async function isExecutableFile(file) {
  try {
    await access(file, constants.X_OK);
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

async function hasNonEmptyFile(file) {
  try {
    return (await stat(file)).size > 0;
  } catch {
    return false;
  }
}

async function ensureCachedMcpScript() {
  const buildAt = async (dir) => {
    const target = join(dir, "mcp-server.mjs");
    if (await hasNonEmptyFile(target)) return target;
    await mkdir(dir, { recursive: true });
    const temp = join(dir, `mcp-server-${process.pid}-${randomUUID().slice(0, 8)}.tmp`);
    await writeFile(temp, mcpSource, { mode: 0o600 });
    try {
      await rename(temp, target);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      if (!(await hasNonEmptyFile(target))) throw error;
    }
    return target;
  };
  const primary = join(agyBridgeCacheRoot(), `mcp-${MCP_SOURCE_HASH}`);
  try {
    return await buildAt(primary);
  } catch {
    return buildAt(join(tmpdir(), `lcode-agy-mcp-${MCP_SOURCE_HASH}`));
  }
}

export async function createAgyCliPlugin(input = {}) {
  let cachedCliKey = "";
  let cachedCliPath = "";
  async function findCli(fixtureDirectory) {
    const env = process.env;
    const home = homedir();
    const searchKey = JSON.stringify([
      fixtureDirectory || "",
      env.AGY_PATH,
      env.PATH,
      env.Path,
      env.LOCALAPPDATA,
      env.XDG_DATA_HOME,
      home,
    ]);
    // 根因：每次校验都遍历所有候选路径执行 access+stat；缓存最近命中的路径后先做单路径校验。
    if (cachedCliPath && cachedCliKey === searchKey && (await isExecutableFile(cachedCliPath))) {
      return cachedCliPath;
    }
    cachedCliPath = "";
    cachedCliKey = searchKey;
    const candidates = fixtureDirectory
      ? [env.AGY_PATH, ownAgyPath(env, home)]
      : agyCandidates(env, home);
    for (const file of candidates) {
      if (file && (await isExecutableFile(file))) {
        cachedCliPath = file;
        return file;
      }
    }
    return undefined;
  }
  async function requireCli(fixtureDirectory) {
    if (!(await findCli(fixtureDirectory))) throw missing();
  }
  async function identity(grant) {
    const result = await inAccount(homeOf(homeIdOfAuth(grant)), () => readStoredIdentity());
    // 根因：系统钥匙串锁屏/超时等瞬态不可读（state === "unknown"）原先与未登录统一返回空串，
    // 导致误抛 signIn="expired" 并由 Host 持久化落盘为“登录已过期”。
    // 修复依据：仅明确缺失（missing）或账号邮箱切换时上报 signIn="expired"；unknown 返回可重试瞬态错误。
    if (result.state === "unknown") {
      throw Object.assign(
        new Error(
          "Could not read the local agy keyring right now (locked or timed out). Unlock your system keyring and retry.",
        ),
        { code: "OAUTH_AGY_KEYRING_UNAVAILABLE", retryable: true },
      );
    }
    const own = email(result.email);
    if (result.state !== "present" || !own || (grant?.accountId && own !== email(grant.accountId)))
      throw Object.assign(
        new Error(
          "The local agy account changed or is signed out; connect the current account again",
        ),
        { signIn: "expired" },
      );
    return own;
  }

  globalThis.__lcodeReadLinuxAgySignIn = readLinuxAgySignIn;
  globalThis.__lcodeReadWindowsAgySignIn =
    process.platform === "win32" && !input.agyDirectory
      ? createWindowsAgySignInReader()
      : undefined;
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

  // 根因：原先每个 Worker 初始化（含启动期探测 methods）都建删随机临时目录并重编 nc.exe。
  // 修复依据：生产模式惰性复用内容哈希持久化缓存；夹具模式惰性在夹具目录创建并在 dispose 时清理。
  let fixtureFolder;
  let fixtureFolderPromise;
  const ensureFixtureFolder = () =>
    (fixtureFolderPromise ??= mkdtemp(join(input.agyDirectory, "lcode-agy-mcp-")).then((dir) => {
      fixtureFolder = dir;
      return dir;
    }));

  let mcpScriptPromise;
  const ensureMcpScript = () => {
    mcpScriptPromise ??= (async () => {
      if (input.agyDirectory) {
        const dir = await ensureFixtureFolder();
        const script = join(dir, "mcp-server.mjs");
        await writeFile(script, mcpSource, { mode: 0o600 });
        return script;
      }
      return ensureCachedMcpScript();
    })();
    mcpScriptPromise.catch(() => {
      mcpScriptPromise = undefined;
    });
    return mcpScriptPromise;
  };

  let bridgePromise;
  const prepareBridge = () => {
    bridgePromise ??= (async () => {
      await ensureMcpScript();
      if (process.platform !== "win32") {
        return input.agyDirectory ? ensureFixtureFolder() : agyBridgeCacheRoot();
      }
      if (input.agyDirectory) {
        return buildWindowsAgyMcp(await ensureFixtureFolder());
      }
      return ensureCachedWindowsAgyMcp();
    })();
    bridgePromise.catch(() => {
      bridgePromise = undefined;
    });
    return bridgePromise;
  };

  globalThis.__lcodeAgyMcpPath = "";
  globalThis.__lcodeEnsureAgyMcpScript = ensureMcpScript;
  globalThis.__lcodeAgyMcpShell = agyMcpShell;
  globalThis.__lcodeAgyWindowsNcDir = prepareBridge;

  try {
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

    // 根因：单次 Worker RPC 中 loader 与 fetch/models 会连续两次调用 current()，
    // 导致 Windows/macOS/Linux 每次请求重复查询系统凭据库（Windows 上触发双次外部进程）。
    // 修复依据：以当次 RPC 唯一的 operationSignal 为作用域去重；跨 RPC 调用仍每次重新校验，不引入漂移窗口。
    const verifiedByOperation = new WeakMap();
    const verifyCurrent = async (getAuth) => {
      const grant = await getAuth();
      const signal = input.operationSignal?.();
      const scopeKey = `${homeIdOfAuth(grant) || ""}\0${email(grant?.accountId)}`;
      const runCheck = async () => {
        await requireCli(input.agyDirectory);
        if (!grant?.accountId) throw new Error("Reconnect agy to verify its account identity");
        await identity(grant);
        return grant;
      };
      if (signal && grant?.accountId) {
        let bucket = verifiedByOperation.get(signal);
        if (!bucket) {
          bucket = new Map();
          verifiedByOperation.set(signal, bucket);
        }
        const existing = bucket.get(scopeKey);
        if (existing) return existing;
        const pending = runCheck().catch((error) => {
          if (bucket.get(scopeKey) === pending) bucket.delete(scopeKey);
          throw error;
        });
        bucket.set(scopeKey, pending);
        return pending;
      }
      return runCheck();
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
            ...(challenge.method === "code" && !challenge.instructions
              ? {
                  instructions:
                    "Open or copy the link to sign in with Google, then paste the authorization code (or callback URL) shown on the page.",
                }
              : {}),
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
      const grant = await verifyCurrent(getAuth);
      const loaded = await loader(async () => grant);
      return {
        ...loaded,
        baseURL,
        fetch: async (...args) => {
          await verifyCurrent(getAuth);
          await prepareBridge();
          return loaded.fetch(...args);
        },
      };
    };
    const usage = hooks.auth.usage;
    hooks.auth.usage = async (getAuth, provider, options) => {
      const grant = await verifyCurrent(getAuth);
      // 保留 Host 手动查询的 printOnly 和取消域，不能降级为后台读取；额度查询不依赖 MCP 桥接。
      return usage(async () => grant, provider, options);
    };
    const models = hooks.provider.models;
    hooks.provider.models = async (provider, context) => {
      const grant = await verifyCurrent(async () => context.auth);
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
    hooks.dispose = async () => {
      if (fixtureFolderPromise) {
        const dir = await fixtureFolderPromise.catch(() => fixtureFolder);
        if (dir) await removeBridgeFolder(dir);
      }
    };
    return hooks;
  } catch (error) {
    if (fixtureFolderPromise) {
      const dir = await fixtureFolderPromise.catch(() => fixtureFolder);
      if (dir) await removeBridgeFolder(dir).catch(() => {});
    }
    throw error;
  }
}
