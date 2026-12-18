import {
  ZCodeAuthPlugin,
  authorizeChina,
  _internal as zcodeInternal,
} from "../vendor/zcode/index.mjs.source";

// 一个账号只初始化自己的供应商；完整静态 bundle 不等于要执行所有 vendor 的模块副作用。
const lazy =
  (load, name) =>
  async (...args) =>
    (await load())[name](...args);

async function zcodePlugin(options, china = false) {
  const hooks = await ZCodeAuthPlugin(options);
  // 修复：0.1.24 插入团队入口后本机/API 编号后移；保留旧编号，避免本机检测误走团队登录。
  const [team] = hooks.auth.methods.splice(2, 1);
  hooks.auth.methods.push(team);
  if (china)
    hooks.auth.methods.push(
      { type: "oauth", label: "Z.ai China (BigModel)", authorize: () => authorizeChina(false) },
      {
        type: "oauth",
        label: "Z.ai China (BigModel Teams)",
        authorize: () => authorizeChina(true),
      },
    );
  return hooks;
}

async function cursorPlugin(options) {
  const { CursorAuthPlugin } = await import("../vendor/cursor/index.mjs.source");
  const hooks = await CursorAuthPlugin(options);
  // 修复：cursor 0.2.87 在 index 1 插入桌面端登录导致既有 cursor-agent/API 索引后移；
  // 将桌面端方法移至末尾，保持已发布索引契约稳定且保留桌面只读导入能力。
  const desktopIndex = hooks.auth.methods.findIndex((method) =>
    /desktop app/i.test(String(method?.label ?? "")),
  );
  if (desktopIndex === 1) {
    const [desktop] = hooks.auth.methods.splice(desktopIndex, 1);
    hooks.auth.methods.push(desktop);
  }
  return hooks;
}

export const plugins = {
  "aws-quick": lazy(() => import("./aws-quick.mjs"), "createAwsQuickPlugin"),
  "antigravity-cli": lazy(() => import("./agy-cli.mjs"), "createAgyCliPlugin"),
  cline: lazy(() => import("../vendor/cline/index.mjs.source"), "ClinePlugin"),
  "commandcode-plan": lazy(
    () => import("../vendor/commandcode/index.mjs.source"),
    "CommandCodePlugin",
  ),
  cursor: cursorPlugin,
  devin: lazy(() => import("../vendor/devin/index.mjs.source"), "DevinAuthPlugin"),
  dumate: lazy(() => import("./dumate.mjs"), "createDuMatePlugin"),
  factory: lazy(() => import("../vendor/factory/index.mjs.source"), "FactoryAuthPlugin"),
  grok: lazy(() => import("../vendor/grok/index.mjs.source"), "GrokAuthPlugin"),
  kiro: lazy(() => import("../vendor/kiro/index.mjs.source"), "KiroAuthPlugin"),
  "minimax-code": lazy(() => import("../vendor/minimax/index.mjs.source"), "MiniMaxCodeAuthPlugin"),
  "minimax-code-global": lazy(
    () => import("../vendor/minimax/index.mjs.source"),
    "MiniMaxCodeGlobalAuthPlugin",
  ),
  "mimo-app": lazy(() => import("../vendor/mimo/index.mjs.source"), "MimoAuthPlugin"),
  qoder: lazy(() => import("../vendor/qoder/index.mjs.source"), "QoderAuthPlugin"),
  "qoder-cn": lazy(() => import("../vendor/qoder/index.mjs.source"), "QoderCNAuthPlugin"),
  "qoder-team": lazy(() => import("../vendor/qoder/index.mjs.source"), "QoderTeamAuthPlugin"),
  "trae-cn": lazy(() => import("../vendor/trae/index.mjs.source"), "TraeCNAuthPlugin"),
  "trae-global": lazy(() => import("../vendor/trae/index.mjs.source"), "TraeGlobalAuthPlugin"),
  workbuddy: lazy(() => import("../vendor/workbuddy/index.mjs.source"), "WorkBuddyAuthPlugin"),
  "workbuddy-ai": lazy(
    () => import("../vendor/workbuddy/index.mjs.source"),
    "WorkBuddyAIAuthPlugin",
  ),
  bigmodel: (options) => zcodePlugin(options, true),
  zai: zcodePlugin,
  zed: lazy(() => import("../vendor/zed/index.mjs.source"), "ZedAuthPlugin"),
  "opencode-zen-free": lazy(() => import("../vendor/zen-free/index.mjs.source"), "ZenFreePlugin"),
};

export function assertGrantChannel(channel, grant) {
  if (channel !== "zai" && channel !== "bigmodel") return;
  const state = grant?.type === "oauth" ? JSON.parse(grant.refresh || "{}") : grant?.metadata;
  const current = state?.source === "zcode" ? zcodeInternal.ownSignIn() : state;
  if (current?.site && current.site !== channel) {
    throw new Error(
      `The imported ZCode account belongs to ${current.site}; use its matching channel`,
    );
  }
}

export function workerEnvironment(channel) {
  const base = { directory: "", worktree: "" };
  return channel === "cursor"
    ? { ...base, magpie: { chatSearches: true, searchCards: true } }
    : base;
}
