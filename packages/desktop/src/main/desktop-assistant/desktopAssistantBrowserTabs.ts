import type { CuaTargetWindowSummary } from "@lcode/services";
import { uniqueNamedWindow } from "./desktopAssistantNamedApp.js";

export interface OtherTabsIntent {
  background: boolean;
  app?: string;
}

const BROWSER_APP =
  /^(?:google chrome|chrome|msedge|microsoft edge|edge|brave(?: browser)?|firefox|mozilla firefox|vivaldi|opera)(?:\.exe)?$/iu;
const OTHER_TABS_RE =
  /^(.*?)(?:所有|全部)?(?:其他|其它|其余|剩下)的?(?:浏览器的?)?(?:标签页面?|标签|选项卡)(.*)$/u;
const CLOSE_RE = /^(?:都|全部|全)?(?:给我)?(?:进行)?(?:关闭|关掉|关了|关上)(?:一下)?$/u;
const REQUEST_RE = /^(?:(?:请你?|你|帮我|给我|麻烦你?|去|嗯)[，,、]*)*(?:把|将|在)?/u;
const BEHIND_RE =
  /^(?:(?:微信|聊天|钉钉|飞书|QQ|WeChat|记事本|文件管理器|资源管理器)(?:窗口)?的?)?(?:后边|后面|背后|后头)(?:应该|可能|好像)?(?:是|的|有个?)?/iu;
const BROWSER_NAME_RE =
  /^(浏览器|(?:谷歌|火狐)浏览器|(?:chrome|googlechrome|edge|msedge|microsoftedge|firefox|brave|opera|vivaldi)(?:浏览器)?)(?:窗口)?(?:里面?|中|内)?的?[，,、]*$/iu;

function browserAlias(name: string) {
  if (name === "浏览器") return undefined;
  return name
    .replace(/(?<=[a-z])浏览器$/iu, "")
    .replace(/^googlechrome$/iu, "chrome")
    .replace(/^microsoftedge$/iu, "edge");
}

// 语音可能先描述相对位置，再说“你把其他的标签页都进行关闭”。只接受完整的单一动作，
// 不能从输入正文、引号、否定、问句或附带例外条件的句子里抽取批量关闭权限。
export function otherTabsIntent(text: string): OtherTabsIntent | undefined {
  const normalized = text
    .trim()
    .replace(/[。！!.,，]+$/u, "")
    .trim();
  const english =
    /^(?:please )?close (?:all )?(?:the )?other (?:browser )?tabs( in the background browser)?$/iu.exec(
      normalized,
    );
  if (english) return { background: Boolean(english[1]) };
  const command = normalized.replaceAll(/\s/gu, "").replace(/吧$/u, "").replace(REQUEST_RE, "");
  const match = OTHER_TABS_RE.exec(command);
  if (!match) return;
  let before = match[1]!.replace(/^后台的?(关闭|关掉)/u, "$1后台");
  const after = match[2]!;
  if (after) {
    if (!CLOSE_RE.test(after)) return;
  } else {
    // “关闭 Chrome 其他标签页”或“在浏览器里关闭其他标签页”。
    const verb = /^(?:关闭|关掉)|(?:关闭|关掉)$/u;
    if (!verb.test(before)) return;
    before = before.replace(verb, "");
  }
  if (!before) return { background: false };
  const backgroundWindow = /的?后台窗口的?$/u;
  if (backgroundWindow.test(before)) before = "后台" + before.replace(backgroundWindow, "");
  const location = BEHIND_RE.exec(before)?.[0] ?? /^后台的?/u.exec(before)?.[0];
  const address = before
    .slice(location?.length ?? 0)
    .replace(REQUEST_RE, "")
    .replace(/[，,、]*(?:你|请|帮我|给我)*(?:把|将)?$/u, "");
  const name = BROWSER_NAME_RE.exec(address)?.[1];
  if (!name) return;
  return { background: !!location, app: browserAlias(name) };
}

// 歧义的相对位置、语音反问和引号不能落入默认前台操作。指针线索同样不能授权批量关页。
export function ambiguousTabClose(command: string, pointer: boolean) {
  return (
    (pointer ||
      /后边|后面|背后|后头|别关|[“”「」‘’"？?]|怎么|如何|为什么|吗[。!！]?$/u.test(command)) &&
    /关闭|关掉|关了|关上/iu.test(command) &&
    OTHER_TABS_RE.test(command.replaceAll(/\s/gu, ""))
  );
}

type WindowIdentity = Pick<
  CuaTargetWindowSummary,
  "pid" | "windowId" | "windowTitle" | "appDisplayName"
>;
export function resolveTabWindow(
  intent: OtherTabsIntent,
  windows: CuaTargetWindowSummary[],
  confirmed?: WindowIdentity,
) {
  // 不能根据窗口顺序或标题猜测“后面”的应用。仅 Host 核验过有效几何的后台窗口可参与。
  const candidates = intent.background
    ? windows.filter(
        (w) =>
          w.backgroundTabCandidate === true &&
          w.focused === false &&
          BROWSER_APP.test(w.appDisplayName.trim()),
      )
    : windows.filter((w) => w.focused === true);
  const chosen =
    intent.app && intent.background
      ? uniqueNamedWindow(candidates, intent.app)
      : candidates.length === 1
        ? candidates[0]
        : undefined;
  if (
    !chosen ||
    !BROWSER_APP.test(chosen.appDisplayName.trim()) ||
    (!intent.background && intent.app && !uniqueNamedWindow([chosen], intent.app))
  )
    return { ok: false, reasonCode: "browser_target_required" } as const;
  if (
    confirmed &&
    (chosen.pid !== confirmed.pid ||
      chosen.windowId !== confirmed.windowId ||
      chosen.windowTitle !== confirmed.windowTitle ||
      chosen.appDisplayName !== confirmed.appDisplayName)
  )
    return { ok: false, reasonCode: "target_changed" } as const;
  const label = `${JSON.stringify(chosen.appDisplayName)} — ${JSON.stringify(chosen.windowTitle)}`;
  const action = intent.background
    ? "app.closeOtherTabs(expectedWindowTitle, {background:true})"
    : "app.closeOtherTabs(expectedWindowTitle)";
  return {
    ok: true,
    forceReadOnlyTools: false,
    contextAppendix: [
      `[Desktop Assistant ${confirmed ? "Confirmed" : "Smooth"} Target Window: ${label} (pid=${chosen.pid}, window_id=${chosen.windowId}); stay in this browser window.]`,
      "[Native browser tab strip only. Keep the currently selected tab. After Computer Use bootstrap, bind the given PID and window_id using await agent.computerUse.getApp({pid, window_id}) in this same cell.",
      `Call await ${action} once with the exact supplied window title as inert data.`,
      ...(intent.background
        ? ["Use only native background controls. Do not activate, focus or send global input."]
        : []),
      "Respect approvals. If blocked, ambiguous, unsupported or partial, stop and report the result. Do not use the embedded browser, shortcuts, guessed coordinates, scripts, or a retry loop.]",
    ].join(" "),
  } as const;
}
