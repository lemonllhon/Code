import { DuMatePlugin } from "../vendor/dumate/index.mjs.source";
import reference from "../vendor/dumate/models.default.json.source";
import { readDuMateDesktop, sanitizeDuMateModels } from "./dumate-local.mjs";

const baseURL = "https://dumate-svc.baidu.com/gateway/apis/v1";
export async function createDuMatePlugin(input) {
  const hooks = await DuMatePlugin(input);
  const readDesktop = (expectedAccountId) =>
    readDuMateDesktop({ directory: input.dumateDirectory, expectedAccountId });
  const write = (grant) => input.client.auth.set({ path: { id: "dumate" }, body: grant });
  const current = (getAuth) => async () => {
    const auth = await getAuth();
    if (auth.source !== "desktop") return auth;
    let desktop;
    try {
      desktop = await readDesktop(auth.accountId);
    } catch (error) {
      // 缺少客户端时保留已授权快照；身份切换必须阻断，不能跟随另一个账号。
      if (error.signIn === "expired") throw error;
      return auth;
    }
    const next = {
      ...auth,
      ...desktop,
      access: "cookie:" + desktop.cookies.map((c) => `${c.name}=${c.value}`).join("; "),
    };
    if (JSON.stringify(desktop.cookies) !== JSON.stringify(auth.cookies)) {
      const probe = await originalMethods[1].authorize();
      const verified = await probe.callback(
        desktop.cookies.map((c) => `${c.name}=${c.value}`).join("; "),
      );
      if (verified.type !== "success" || verified.accountId !== auth.accountId)
        throw Object.assign(
          new Error("DuMate renewed Cookie does not match this account. Connect again."),
          { signIn: "expired" },
        );
    }
    if (JSON.stringify(next) !== JSON.stringify(auth)) await write(next);
    return next;
  };
  hooks.config = async (config) => {
    config.provider ??= {};
    config.provider.dumate = {
      name: "Baidu DuMate",
      npm: "@ai-sdk/openai-compatible",
      api: baseURL,
      models: {},
    };
  };
  hooks.provider.models = async (_provider, { auth }) => {
    const own = await current(async () => auth)();
    const models = sanitizeDuMateModels(own.catalog);
    if (Object.keys(models).length) return models;
    const fallback = sanitizeDuMateModels(reference.models);
    Object.defineProperty(fallback, Symbol.for("magpie.fellBack"), { value: true });
    return fallback;
  };
  for (const name of ["loader", "usage", "checkin"]) {
    const original = hooks.auth[name];
    hooks.auth[name] = (getAuth, ...args) => original(current(getAuth), ...args);
  }
  // Cookie 没有 refresh_token；同账号桌面续用由上述原凭据通道处理，不新建全局刷新 owner。
  delete hooks.auth.refresh;
  const originalMethods = hooks.auth.methods;
  hooks.auth.methods = [
    {
      type: "oauth",
      label: "Import DuMate desktop sign-in",
      authorize: async () => ({
        method: "auto",
        instructions:
          "Read the signed-in DuMate account on this Host. Desktop files are read-only. No CLI is required.",
        callback: async () => {
          const desktop = await readDesktop();
          const probe = await originalMethods[1].authorize();
          const verified = await probe.callback(
            desktop.cookies.map((c) => `${c.name}=${c.value}`).join("; "),
          );
          if (verified.type !== "success" || verified.accountId !== desktop.accountId)
            throw new Error(
              "DuMate desktop Cookie does not match the active account, or the sign-in has expired. Sign in to DuMate again.",
            );
          return {
            type: "success",
            ...desktop,
            source: "desktop",
            access: "cookie:" + desktop.cookies.map((c) => `${c.name}=${c.value}`).join("; "),
            refresh: "",
            expires: 0,
          };
        },
      }),
    },
    ...originalMethods.slice(1).map((method, index) => ({
      ...method,
      label: index === 0 ? "Browser sign-in, then paste Cookie" : "Paste request-header Cookie",
      authorize: async (...args) => {
        const challenge = await method.authorize(...args);
        return {
          ...challenge,
          // 方式 2 原先缺少 url，补齐官方登录地址并抑制自动弹窗，方便用户在等待态一键复制链接到任意浏览器登录取 Cookie。
          url:
            challenge.url ||
            "https://login.bce.baidu.com/?from=oa_dumate&redirect=https%3A%2F%2Fconsole.bce.baidu.com%2F",
          ...(index === 1 ? { suppressAutoOpen: true } : {}),
          instructions:
            "Sign in at console.bce.baidu.com. In browser DevTools > Network, copy the complete Cookie request header and paste it here. Do not use document.cookie: it omits required httpOnly cookies. No desktop app or CLI is required.",
          callback: async (code) => {
            const result = await challenge.callback(code);
            if (
              result.type === "success" &&
              (!result.accountId || result.accountId === "百度搭子 DuMate")
            )
              throw new Error("DuMate did not return a verified account identity");
            return result;
          },
        };
      },
    })),
  ];
  return hooks;
}
