// 阶段 3 桌面助手确定性本地快捷意图分类与运行中动态纠偏（steer / guide）策略。
// 高危动词（删除/清空/付款/发送/密码等）一律禁止走本地快捷直通，强制交由审批链处理。

const HIGH_RISK_RE =
  /删除|清空|回收站|付款|支付|转账|下单|提交订单|发送|发邮件|密码|秘钥|密钥|token|delete|remove|empty trash|pay|checkout|purchase|send|password/iu;
const STEER_PHRASE_RE =
  /^(?:不对|不是|换|改|改成|改为|别|不要|先|等等|改一下|重新|actually|wait|instead|no,|change to|switch to)/iu;

export type LocalReflexIntent =
  | { kind: "stop" }
  | { kind: "scroll"; direction: "up" | "down"; amount: number }
  | { kind: "launchHint"; appDisplayName: string; canonicalId: string };

const SAFE_LAUNCH_APPS: ReadonlyArray<{ re: RegExp; canonicalId: string; appDisplayName: string }> =
  [
    {
      re: /^(?:打开|启动|open|launch)\s*(?:计算器|calculator)$/iu,
      canonicalId: "calculator",
      appDisplayName: "Calculator",
    },
    {
      re: /^(?:打开|启动|open|launch)\s*(?:记事本|notepad)$/iu,
      canonicalId: "notepad",
      appDisplayName: "Notepad",
    },
    {
      re: /^(?:打开|启动|open|launch)\s*(?:系统设置|设置|settings)$/iu,
      canonicalId: "settings",
      appDisplayName: "Settings",
    },
    {
      re: /^(?:打开|启动|open|launch)\s*(?:资源管理器|文件管理器|下载|downloads|explorer)$/iu,
      canonicalId: "explorer",
      appDisplayName: "File Explorer",
    },
  ];

export function classifyLocalDesktopReflex(text: string): LocalReflexIntent | null {
  const norm = text
    .trim()
    .replace(/[。！!.,，?？]+$/gu, "")
    .trim();
  if (!norm || HIGH_RISK_RE.test(norm)) return null;
  if (/^(?:停|停止|停下|别动|不要动|stop|abort)$/iu.test(norm)) {
    return { kind: "stop" };
  }
  if (/^(?:向下滚|往下滚|往下翻|向下翻|scroll down)$/iu.test(norm)) {
    return { kind: "scroll", direction: "down", amount: 5 };
  }
  if (/^(?:向上滚|往上滚|往上翻|向上翻|scroll up)$/iu.test(norm)) {
    return { kind: "scroll", direction: "up", amount: 5 };
  }
  for (const entry of SAFE_LAUNCH_APPS) {
    if (entry.re.test(norm)) {
      return {
        kind: "launchHint",
        canonicalId: entry.canonicalId,
        appDisplayName: entry.appDisplayName,
      };
    }
  }
  return null;
}

/**
 * 运行中提交新文本时，若处于智能/执行模式或显式纠偏语句，优先使用 V4 `requestedDelivery: "guide"`
 * 注入当前执行轮次（边做边改口），而非排在队尾空等旧步骤跑完；显式 `ask` 模式仍保持 `queue` 隔离。
 */
export function resolveAssistantRequestedDelivery(params: {
  text: string;
  mode: "auto" | "ask" | "look" | "act";
  sessionRunning: boolean;
}): "guide" | "queue" {
  if (!params.sessionRunning || params.mode === "ask" || params.mode === "look") {
    return "queue";
  }
  if (STEER_PHRASE_RE.test(params.text.trim()) || params.mode === "auto") {
    return "guide";
  }
  return "queue";
}
