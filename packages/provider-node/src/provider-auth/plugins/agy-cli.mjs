import { access, mkdtemp, writeFile, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { agyCandidates } from "../vendor/agy-cli/platform.mjs.source";
import { homeIdOfAuth, homeOf, inAccount } from "../vendor/agy-cli/account.mjs.source";
import { storedEmail } from "../vendor/agy-cli/signin.mjs.source";
import mcpSource from "../vendor/agy-cli/mcp-server.mjs.source?text";
import { buildWindowsAgyMcp, agyMcpShell } from "./agy-windows-mcp.mjs";
import { readLinuxAgySignIn } from "./agy-linux-signin.mjs";

const baseURL = "https://agy.lcode.invalid/v1";
const missing = () =>
  Object.assign(new Error("OAUTH_AGY_CLI_REQUIRED"), { code: "OAUTH_AGY_CLI_REQUIRED" });
async function requireCli() {
  for (const file of agyCandidates(process.env, homedir())) {
    try {
      await access(file, constants.X_OK);
      return;
    } catch {}
  }
  throw missing();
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
  // 夹具路径只由 Host 内部测试注入，Renderer 不能指定可执行文件或账号目录。
  if (input.agyDirectory) {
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
    // 仅适配 LCode 的公开渠道；上游包、账号目录和真正的 agy 可执行文件保持原身份。
    hooks.auth.provider = "antigravity-cli";
    hooks.provider.id = "antigravity-cli";
    const methods = hooks.auth.methods;
    const current = async (getAuth) => {
      await requireCli();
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
          await requireCli();
          await prepareBridge();
          return {
            method: "auto",
            instructions:
              "Read the current agy Google sign-in on this Host. Antigravity CLI must already be installed and signed in.",
            callback: async () => ({ type: "success", key: "agy", accountId: await identity() }),
          };
        },
      },
      ...methods.map((method) => ({
        ...method,
        authorize: async (...args) => {
          await requireCli();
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
    hooks.auth.usage = async (getAuth) => {
      const grant = await current(getAuth);
      return usage(async () => grant);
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
    hooks.dispose = () => rm(folder, { recursive: true, force: true });
    return hooks;
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}
