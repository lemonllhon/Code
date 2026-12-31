// 阶段 3 桌面助手确定性本地快捷意图分类与独立会话新指令优先策略。
// 高危动词（删除/清空/付款/发送/密码等）一律禁止走本地快捷直通，强制交由审批链处理。

const HIGH_RISK_RE =
  /删除|清空|回收站|付款|支付|转账|下单|提交订单|发送|发邮件|密码|秘钥|密钥|token|delete|remove|empty trash|pay|checkout|purchase|send|password/iu;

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

// guide 会把新语音注入仍在调用工具的旧轮，queue 又要等到整轮结束。
// 使用 CLI 的前台抢占租约。新轮仍由 CommandInbox 准入，工具权限独立计算。
export function resolveAssistantRequestedDelivery(params: {
  sessionRunning: boolean;
}): "startNow" | "queue" {
  return params.sessionRunning ? "startNow" : "queue";
}
