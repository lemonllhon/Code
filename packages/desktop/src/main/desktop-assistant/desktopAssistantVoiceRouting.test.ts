import assert from "node:assert/strict";
import test from "node:test";
import type { ICuaPermissionService, ILCodeAgentService } from "@lcode/services";
import { classifyAutoAssistantIntent } from "./desktopAssistantAutoRouter.js";
import {
  dispatchAssistantModeSubmission,
  handleAssistantTargetPreviewRequest,
} from "./desktopAssistantModeSubmission.js";
import { createDesktopAssistantTargetPreviewStore } from "./desktopAssistantTargetPreviewStore.js";

const caps = { ask: true, look: true, act: true } as const;
const active = {
  pid: 42,
  windowId: 7,
  appDisplayName: "Notes",
  windowTitle: "Draft",
  focused: true,
};
const other = {
  pid: 43,
  windowId: 9,
  appDisplayName: "Editor",
  windowTitle: "Test",
  focused: false,
};
type WindowList = Awaited<ReturnType<NonNullable<ICuaPermissionService["listTargetWindows"]>>>;
type ReadResult = Awaited<
  ReturnType<NonNullable<ICuaPermissionService["readConfirmedTargetScope"]>>
>;

function fixture() {
  const sent: { text: string; toolDisallowlist?: string[]; requestedDelivery: string }[] = [];
  const reads: { pid: number; windowId: number; scope: string }[] = [];
  const foregroundOnly: boolean[] = [];
  const helper: { list: WindowList; read: ReadResult; queries: number } = {
    list: { ok: true, windows: [other, active], pointerContextAvailable: true },
    read: {
      ok: true,
      appDisplayName: "Notes",
      windowTitle: "Draft",
      scope: "pointer",
      contextText: 'Pointer control: role=button, name="Find"',
      scopeSummary: "Find",
    },
    queries: 0,
  };
  const base = {
    workspacePath: "/test",
    bindingId: "bind-1",
    bindingGeneration: 1,
    sessionId: "session",
    requestId: "req-1",
    targetStore: createDesktopAssistantTargetPreviewStore(),
    modeCapabilities: caps,
    agentService: {
      async sendConversationCommandV4({
        envelope,
      }: {
        envelope: { commandId: string; payload: (typeof sent)[number] };
      }) {
        sent.push(envelope.payload);
        return { status: "accepted", commandId: envelope.commandId };
      },
    } as unknown as ILCodeAgentService,
    cuaPermissionService: {
      async probeAssistantCapabilities() {
        return {
          cuaEnabled: true,
          helperCompatible: true,
          permissionsReady: true,
          pointerContextAvailable: false,
        };
      },
      async listTargetWindows(_ws: string, _id?: string, query?: { foregroundOnly?: boolean }) {
        foregroundOnly.push(query?.foregroundOnly === true);
        helper.queries++;
        return helper.list;
      },
      async readConfirmedTargetScope(
        _ws: string,
        _id: string | undefined,
        target: (typeof reads)[number],
      ) {
        reads.push(target);
        return helper.read;
      },
    } as unknown as ICuaPermissionService,
  };
  const submit = (text: string, mode: "act" | "auto" | "look" = "auto") =>
    dispatchAssistantModeSubmission({ ...base, mode, text, autoResolveTarget: true });
  return { base, submit, sent, reads, helper, foregroundOnly };
}

test("voice distinguishes pointer, named controls, focus and literal input", () => {
  for (const text of ["点这里", "点一下这个按钮", "双击这里", "click here"]) {
    assert.deepEqual(
      classifyAutoAssistantIntent(text, caps),
      {
        effectiveMode: "act",
        preferPointer: true,
        targetPolicy: "foreground",
        keepFullSessionTools: true,
      },
      text,
    );
  }
  for (const text of [
    "点击搜索框，输入明天的天气",
    "当前输入框里输入 abc",
    "按 Ctrl+C",
    "输入点这里",
    "输入点击后台运行",
    "输入你好吗？",
    "点击搜索框，输入为什么会下雨？",
    "type How are you?",
    "点搜索框",
  ]) {
    const decision = classifyAutoAssistantIntent(text, caps);
    assert.equal(decision.effectiveMode, "act", text);
    assert.equal(decision.preferPointer, false, text);
    assert.equal(decision.targetPolicy, "foreground", text);
  }
});

test("voice never elevates negations, questions or a standalone acknowledgement to desktop actions", async () => {
  const { base, sent, helper } = fixture();
  for (const text of [
    "对。",
    "好的",
    "确认",
    "发送消息好吗？",
    "要发送消息吗？",
    "请不要查看微信",
    "别看看微信",
    "别查一下微信",
    "先别查看微信",
    "查一下微信好吗？",
    "查一下微信吗？",
    "查看微信，可以吗？",
    "看看微信好吗？",
    "不要切到微信",
    "看看微信，点击按钮会怎样？",
    "提交的记录能删除吗？",
    "不要点击这里",
    "在微信里别发消息",
    "在微信里别给小明发消息",
    "这里不要点击",
    "我不想打开计算器",
    "点击这里会怎样？",
    "输入什么？",
    "怎么点击这个按钮？",
    "如何打开计算器",
    "解释一下点击会怎样",
    "Don't click here",
    "How do I type this?",
  ]) {
    assert.notEqual(classifyAutoAssistantIntent(text, caps).effectiveMode, "act", text);
    await dispatchAssistantModeSubmission({ ...base, text, mode: "auto", sessionRunning: true });
    assert.deepEqual(sent.at(-1)?.toolDisallowlist, ["*"], text);
    assert.equal(sent.at(-1)?.requestedDelivery, "startNow", text);
    assert.doesNotMatch(sent.at(-1)?.text ?? "", /Fast-Path|Smooth Act|Smooth Target/);
  }
  const blocked = await dispatchAssistantModeSubmission({
    ...base,
    mode: "auto",
    text: "点这里",
    modeCapabilities: { ...caps, act: false },
  });
  assert.equal(blocked.status, "rejected");
  assert.equal(
    (
      await dispatchAssistantModeSubmission({
        ...base,
        mode: "auto",
        text: "点这里",
        modeCapabilities: { ...caps, look: false },
      })
    ).status,
    "rejected",
  );
  assert.equal(helper.queries, 0);
});

test("询问已发送或已提交的内容不注入操作目标，也不禁用普通会话工具", async () => {
  const { submit, sent, helper } = fixture();
  for (const text of ["发送的消息是你收到的吗", "刚发送的图片能看到吗", "刚提交的表单正确吗"]) {
    const intent = classifyAutoAssistantIntent(text, caps);
    assert.equal(intent.effectiveMode, "ask", text);
    assert.equal(intent.keepFullSessionTools, true, text);
    assert.equal((await submit(text)).status, "accepted");
    assert.equal(sent.at(-1)?.toolDisallowlist, undefined);
    assert.doesNotMatch(sent.at(-1)!.text, /Smooth Target|Smooth Act|Fast-Path/);
  }
  assert.equal(helper.queries, 0);
  for (const text of ["帮我发送这条消息", "点击刚发送的图片", "请提交表单"]) {
    assert.equal(classifyAutoAssistantIntent(text, caps).effectiveMode, "act", text);
  }
});

test("点名查看区分应用名、观察动词、附带否定和动作疑问", async () => {
  const { submit, sent, reads } = fixture();
  for (const text of [
    "看看微信里有哪些通知，别回复",
    "查看微信，别操作",
    "查看微信，别读内容",
    "看看微信，点击按钮会怎样？",
  ]) {
    assert.equal((await submit(text)).status, "accepted", text);
    assert.deepEqual(sent.at(-1)?.toolDisallowlist, ["*"], text);
    assert.equal(classifyAutoAssistantIntent(text, caps).effectiveMode, "ask", text);
  }
  assert.equal(reads.length, 0);
});

test("自动点名查看只定位运行中的应用，不继承已有前台或操作提示", async () => {
  const { base, submit, sent, helper, reads } = fixture();
  helper.list = {
    ok: true,
    windows: [{ ...active, appDisplayName: "Chrome" }],
    pointerContextAvailable: true,
  };
  for (const text of [
    "那你去看看微信吧，然后找找有没有新提醒。",
    "嗯，那你去看看微信有没有提醒。",
    "帮我看看微信消息",
    "查看微信上有没有通知",
    "看看微信有谁发了通知",
    "查看微信有哪些提醒",
    "查一下微信有没有消息？",
    "看看计算器的历史记录？",
    "帮我看一下微信里的未读消息",
    "麻烦看下微信",
    "请查看「测试通讯录」",
    "查一下 Firefox",
    "帮我看微信",
    "看看计算器",
  ]) {
    const intent = classifyAutoAssistantIntent(text, caps);
    assert.equal(intent.effectiveMode, "act", text);
    assert.equal(intent.targetPolicy, "existing", text);
    const lookOnly = classifyAutoAssistantIntent(text, { ...caps, act: false });
    assert.equal(lookOnly.effectiveMode, "look", text);
    assert.equal(lookOnly.keepFullSessionTools, false, text);
    assert.equal((await submit(text)).status, "accepted", text);
    assert.equal(sent.at(-1)?.toolDisallowlist, undefined);
    const message = sent.at(-1)!.text;
    assert.match(message, /listApps\(\).*list_windows/s);
    assert.match(message, /do not launch/iu);
    assert.match(message, /read.only.*(?:click|type).*send/isu);
    assert.doesNotMatch(
      message,
      /pid=42|Chrome|Smooth Target|Fast-Path|app\.click|Pointer control/,
    );
    assert.deepEqual(
      await dispatchAssistantModeSubmission({
        ...base,
        text,
        mode: "auto",
        modeCapabilities: { ...caps, look: false },
      }),
      { status: "rejected", reasonCode: "mode_not_allowed" },
    );
  }
  assert.equal(reads.length, 0);
  assert.equal(classifyAutoAssistantIntent("看看微信这里", caps).preferPointer, true);
});

test("仅查看权限按应用名唯一匹配并核验回执，拒绝缺失、歧义和无关前台", async () => {
  const { base, sent, helper, reads, foregroundOnly } = fixture();
  const submit = (text = "那你去看看微信吧，找找有几条通知。") =>
    dispatchAssistantModeSubmission({
      ...base,
      text,
      mode: "auto",
      modeCapabilities: { ...caps, act: false },
    });
  const foreground = { ...active, windowTitle: "微信", appDisplayName: "Chrome" };
  const chat = { ...other, appDisplayName: "WeChat.exe" };
  for (const windows of [
    [foreground],
    [foreground, { ...other, appDisplayName: "微信助手" }],
    [foreground, chat, { ...chat, windowId: 10 }],
  ]) {
    helper.list = { ok: true, windows, pointerContextAvailable: true };
    assert.deepEqual(await submit(), { status: "rejected", reasonCode: "no_target_window" });
  }
  assert.equal(reads.length, 0);
  assert.equal(sent.length, 0);
  helper.list = { ok: true, windows: [foreground, chat], pointerContextAvailable: true };
  const summary = {
    ok: true,
    scope: "windowSummary",
    appDisplayName: chat.appDisplayName,
    windowTitle: chat.windowTitle,
    contextText: "Fixture chat summary",
    scopeSummary: "Fixture",
  } as const;
  helper.read = { ...summary, appDisplayName: "Chrome", contextText: "Unrelated" };
  assert.equal((await submit()).status, "rejected");
  assert.equal(sent.length, 0);
  helper.read = summary;
  assert.equal((await submit()).status, "accepted");
  assert.deepEqual(reads.at(-1), {
    pid: chat.pid,
    windowId: chat.windowId,
    scope: "windowSummary",
  });
  assert.match(sent[0]!.text, /Fixture chat summary/);
  assert.doesNotMatch(sent[0]!.text, /Unrelated|Chrome|pid=42|listApps/);
  assert.deepEqual(sent[0]!.toolDisallowlist, ["*"]);
  assert.equal((await submit("请查看「WeChat」")).status, "accepted");
  assert.deepEqual(sent[1]!.toolDisallowlist, ["*"]);
  assert.ok(foregroundOnly.every((value) => !value));
});

test("点名查看不覆盖显式目标预览，也不会为手动模式新增工具权限", async () => {
  const { base, sent, reads, helper } = fixture();
  const text = "看看微信";
  for (const mode of ["look", "act"] as const) {
    const preview = await handleAssistantTargetPreviewRequest({
      ...base,
      mode,
      locale: "zh-CN",
      selectedWindow: active,
    });
    helper.read = {
      ok: true,
      scope: "windowSummary",
      appDisplayName: active.appDisplayName,
      windowTitle: active.windowTitle,
      contextText: "Selected window",
      scopeSummary: "Fixture",
    };
    const submitted = await dispatchAssistantModeSubmission({
      ...base,
      mode,
      text,
      targetRefId: preview.selectedTarget?.refId,
    });
    assert.equal(submitted.status, "accepted");
    assert.deepEqual(sent.at(-1)?.toolDisallowlist, ["*"]);
    assert.doesNotMatch(sent.at(-1)!.text, /listApps/);
  }
  assert.deepEqual(reads, [{ pid: active.pid, windowId: active.windowId, scope: "windowSummary" }]);
  assert.match(sent[0]!.text, /Selected window/);
});

test("voice binds the unique foreground target and requests managed input in a single submission", async () => {
  const { submit, sent, reads } = fixture();
  const text = "点击搜索框，输入 hello  world ";
  assert.equal((await submit(text)).status, "accepted");
  assert.equal(sent[0]?.text.startsWith(text + "\n\n"), true);
  assert.match(sent[0]!.text, /pid=42, window_id=7/);
  assert.match(sent[0]!.text, /app.getState\(\).*app.clickAndType\(index, text\)/s);
  assert.doesNotMatch(sent[0]!.text, /pid=43/);
  assert.equal((await submit("当前输入框输入你好")).status, "accepted");
  assert.match(sent[1]!.text, /app.typeAtFocus\(text\)/);
  assert.doesNotMatch(sent[1]!.text, /click\(/);
  assert.equal((await submit("按 Ctrl+C")).status, "accepted");
  assert.match(sent[2]!.text, /pressKey/);
  assert.deepEqual(reads, []);
  assert.equal((await submit("点这里")).status, "accepted");
  assert.deepEqual(reads, [{ pid: 42, windowId: 7, scope: "pointer" }]);
  assert.match(sent[3]!.text, /name="Find"/);
  assert.match(sent[3]!.text, /app.click\(index, \{ strategy: "event" \}\)/);
  assert.equal(sent.length, 4);
});

test("manual target confirmation remains required and voice cannot substitute a different foreground target", async () => {
  const { base, helper, sent } = fixture();
  const preview = await handleAssistantTargetPreviewRequest({
    ...base,
    mode: "act",
    locale: "zh-CN",
  });
  assert.equal(preview.selectedTarget?.pid, 42);
  helper.list = {
    ok: true,
    windows: [
      { ...active, focused: false },
      { ...other, focused: true },
    ],
    pointerContextAvailable: true,
  };
  const res = await dispatchAssistantModeSubmission({
    ...base,
    text: "点这里",
    mode: "act",
    targetRefId: preview.selectedTarget?.refId,
  });
  assert.equal(res.status, "rejected");
  assert.equal(sent.length, 0);
});

test("named field and launch-and-type do not redirect input into the prior focus", async () => {
  const { submit, sent, helper } = fixture();
  assert.equal((await submit("在搜索框输入明天的天气")).status, "accepted");
  assert.match(sent[0]!.text, /app\.clickAndType/);
  assert.doesNotMatch(sent[0]!.text, /app\.typeAtFocus/);
  assert.equal((await submit("打开记事本并输入你好")).status, "accepted");
  assert.doesNotMatch(sent[1]!.text, /pid=42/);
  assert.match(sent[1]!.text, /launch only the requested app/);
  assert.equal((await submit("在这里输入你好")).status, "rejected");
  assert.equal(sent.length, 2);
  helper.list = {
    ok: true,
    windows: [active, { ...other, focused: true }],
    pointerContextAvailable: true,
  };
  assert.equal((await submit("打开计算器")).status, "rejected");
});

test("missing or ambiguous focus never selects a background window, only explicit app launch can proceed", async () => {
  const { submit, helper, sent } = fixture();
  for (const windows of [[other], [], [active, { ...other, focused: true }]]) {
    helper.list = { ok: true, windows, pointerContextAvailable: true };
    for (const text of ["输入 123", "点这里", "打开菜单", "打开 README.md", "打开设置菜单"]) {
      assert.equal((await submit(text)).status, "rejected", text);
      assert.equal((await submit(text, "act")).status, "rejected", text);
    }
  }
  assert.equal(sent.length, 0);
  helper.list = { ok: true, windows: [], pointerContextAvailable: false };
  assert.equal((await submit("打开计算器")).status, "accepted");
  for (const reason of [
    "permission-required",
    "window-list-failed",
    "helper-incompatible",
  ] as const) {
    helper.list = { ok: false, reason };
    assert.deepEqual(await submit("打开计算器"), { status: "rejected", reasonCode: reason });
  }
  assert.equal(sent.length, 1);
});

test("pointer actions, read-only queries and previews never silently switch to another scope", async () => {
  const { base, submit, helper, sent, reads } = fixture();
  helper.list = { ok: true, windows: [active], pointerContextAvailable: false };
  assert.equal((await submit("点这里")).status, "rejected");
  assert.equal((await submit("这个按钮是什么？")).status, "rejected");
  assert.notEqual(
    (
      await handleAssistantTargetPreviewRequest({
        ...base,
        mode: "look",
        locale: "zh-CN",
        requestedScope: "pointer",
      })
    ).status,
    "ready",
  );
  assert.equal(reads.length, 0);
  helper.list.pointerContextAvailable = true;
  helper.read = { ok: false, reason: "pointer_unavailable" };
  for (const text of ["点击这个输入框，输入你好", "在这里输入你好"]) {
    assert.deepEqual(await submit(text), { status: "rejected", reasonCode: "pointer_unavailable" });
  }
  for (const reason of [
    "pointer_unavailable",
    "protected_field",
    "window_changed",
    "permission_required",
  ] as const) {
    helper.read = { ok: false, reason };
    assert.equal((await submit("点这里")).status, "rejected");
    assert.equal((await submit("这里是什么？")).status, "rejected");
  }
  assert.equal(
    reads.every((read) => read.scope === "pointer"),
    true,
  );
  assert.equal(sent.length, 0);
});

test("spoken launch fillers and direct execution discipline are preserved", async () => {
  for (const text of ["嗯，打开微信。", "打开youtube", "帮我打开浏览器"]) {
    const decision = classifyAutoAssistantIntent(text, caps);
    assert.equal(decision.effectiveMode, "act", text);
    assert.equal(decision.targetPolicy, "launch", text);
  }
  const { submit, sent } = fixture();
  const ack = await submit("点搜索框");
  assert.equal(ack.status, "accepted");
  assert.match(sent[0]!.text, /Do not call TodoWrite/);
  assert.match(sent[0]!.text, /Never write PowerShell\/shell\/user32 input scripts/);
});

test("外部浏览器关闭其他标签只允许绑定保留页所在前台浏览器，不能关闭当前页", async () => {
  for (const text of [
    "关闭浏览器的其他标签页",
    "帮我关闭其他浏览器的标签页。",
    "把浏览器其余标签关掉",
    "关闭其他标签页",
    "Close other tabs",
  ]) {
    const { helper, submit, sent } = fixture();
    assert.deepEqual(
      await submit(text),
      { status: "rejected", reasonCode: "browser_target_required" },
      text,
    );
    assert.equal(sent.length, 0);
    helper.list = {
      ok: true,
      windows: [{ ...active, appDisplayName: "Google Chrome" }],
      pointerContextAvailable: true,
    };
    assert.equal((await submit(text)).status, "accepted");
    assert.match(sent[0]!.text, /closeOtherTabs/);
    assert.match(sent[0]!.text, /pid=42, window_id=7/);
    assert.doesNotMatch(sent[0]!.text, /Ctrl\+W|prefer Browser Use/iu);
  }
});
test("否定、文字、关闭窗口、关闭当前页不能被改写成关闭其他标签", async () => {
  for (const text of [
    "不要关闭其他标签页",
    "如何关闭其他标签页",
    "输入关闭其他标签页",
    "关闭浏览器的其他窗口",
    "关闭当前标签",
    "关闭其他标签页但保留文档",
  ]) {
    const { helper, submit, sent } = fixture();
    helper.list = {
      ok: true,
      windows: [{ ...active, appDisplayName: "Chrome" }],
      pointerContextAvailable: true,
    };
    await submit(text);
    assert.doesNotMatch(sent[0]?.text ?? "", /closeOtherTabs/);
  }
});
test("stop association observes the exact sendText command id before dispatch", async () => {
  const { base, sent } = fixture();
  let observed: string | undefined;
  const response = await dispatchAssistantModeSubmission({
    ...base,
    mode: "auto",
    text: "点击查找",
    onDispatch(sessionId, commandId) {
      assert.equal(sent.length, 0);
      assert.equal(sessionId, "session");
      observed = commandId;
    },
  });
  assert.ok(observed);
  assert.equal(response.commandId, observed);
});

test("点名应用独立于原先前台，切换和应用内操作不能自行启动或误绑其他应用", async () => {
  for (const windows of [[], [active]]) {
    const { submit, helper, sent } = fixture();
    helper.list = { ok: true, windows, pointerContextAvailable: true };
    for (const text of [
      "帮我切换到微信",
      "切换到微信窗口",
      "在微信的搜索框输入你好",
      "用微信发送消息",
      "请在 Firefox 的地址栏输入示例",
      "在 VS Code 里输入测试",
      "在记事本里输入你好",
      "在微信里输入别发消息",
      "请在文本编辑中输入 hello",
      "用微信给小明发消息",
      "切到文件管理器",
      "Switch to Firefox",
      "In TextEdit type hello",
    ]) {
      for (const mode of ["auto", "act"] as const) {
        assert.equal((await submit(text, mode)).status, "accepted", text);
        const message = sent.at(-1)!.text;
        assert.match(message, /listApps\(\)/, text);
        assert.match(message, /agent\.computerUse\.computer\.list_windows/, text);
        assert.match(message, /do not launch/iu, text);
        assert.doesNotMatch(message, /pid=42|Smooth Target Window/, text);
      }
    }
    for (const text of [
      "帮我打开微信给小明发消息",
      "打开谷歌浏览器搜索天气",
      "启动计算器，然后输入 2",
    ]) {
      assert.equal((await submit(text)).status, "accepted", text);
      assert.match(sent.at(-1)!.text, /launch only the requested app/);
      assert.doesNotMatch(sent.at(-1)!.text, /pid=42/);
    }
  }
});

test("原地指令、正文、问答、指代、歧义或权限失败均不能借点名应用绕过前台保护", async () => {
  const { submit, helper, sent, base } = fixture();
  helper.list = { ok: true, windows: [], pointerContextAvailable: true };
  for (const text of [
    "输入切到微信",
    "打开微信设置菜单",
    "切到这个窗口",
    "在搜索框输入微信",
    "在微信里点这里",
    "在微信里关闭其他标签页",
    "打开菜单",
    "切到 Chrome 的其他标签页",
  ]) {
    assert.equal((await submit(text)).status, "rejected", text);
  }
  for (const text of ["不要切到微信", "别切到微信", "怎么在微信里输入内容", "切到微信好吗？"]) {
    assert.equal(classifyAutoAssistantIntent(text, caps).effectiveMode, "ask", text);
  }
  assert.equal(
    (
      await dispatchAssistantModeSubmission({
        ...base,
        text: "切到微信",
        mode: "auto",
        modeCapabilities: { ...caps, act: false },
      })
    ).reasonCode,
    "mode_not_allowed",
  );
  helper.list = {
    ok: true,
    windows: [active, { ...other, focused: true }],
    pointerContextAvailable: true,
  };
  for (const text of ["输入 123", "切到微信", "打开计算器"]) {
    assert.deepEqual(await submit(text), {
      status: "rejected",
      reasonCode: "ambiguous_target_window",
    });
  }
  for (const reason of [
    "permission-required",
    "helper-incompatible",
    "window-list-failed",
  ] as const) {
    helper.list = { ok: false, reason };
    assert.deepEqual(await submit("切到微信"), { status: "rejected", reasonCode: reason });
  }
  assert.equal(sent.length, 0);
});

test("点名控件直接使用后台语义操作，不查询无关前台，也不附带全局输入提示", async () => {
  const { submit, helper, sent } = fixture();
  helper.list = { ok: false, reason: "window-list-failed" };
  const requests = [
    ["在后台的微信搜索框输入 你好 ", "typeText"],
    ["给后台微信输入你好", "typeText"],
    ["在微信点击刷新按钮", "click"],
    ["在Chrome滚动页面", "scroll"],
    ["在后台的微信里输入坐标 100,200", "typeText"],
    ["帮我在微信后台输入 hello", "typeText"],
    ["把后台记事本里的内容替换为 abc", "setValue"],
    ["Click the background Firefox button", "click"],
    ["请在微信里输入点这里", "typeText"],
    ["在后台点击微信的刷新按钮", "click"],
    ["在 Firefox 里向下滚动", "scroll"],
    ["在文本编辑中将内容替换为新文本", "setValue"],
    ["In the background, click Refresh in Firefox", "click"],
    ["在「自定义编辑器」里输入测试", "typeText"],
  ] as const;
  for (const [text, method] of requests) {
    assert.equal((await submit(text)).status, "accepted", text);
    const msg = sent.at(-1)!.text;
    assert.ok(msg.includes("app.background." + method), text);
    assert.match(msg, /getApp\(\{pid, window_id\}\)/);
    assert.doesNotMatch(
      msg,
      /app\.clickAndType|app\.typeAtFocus|strategy: "event"|Smooth Target Window|Verify the target is foreground/iu,
    );
    assert.ok(msg.startsWith(text));
  }
  assert.equal(helper.queries, 0);
  assert.equal(sent.length, requests.length);
});

test("后台操作仍需权限、有效目标和可支持的语义，不能削弱手动确认", async () => {
  const { base, sent, helper, submit } = fixture();
  for (const text of [
    "在后台按 Ctrl+C",
    "在后台点击坐标 100,200",
    "在后台点击(100,200)",
    "后台点击 x=100 y=200",
    "在后台点击微信搜索框然后粘贴",
    "在后台滚动，切换窗口",
    "Click at (2, 5) in the background",
    "后台点击后拖到文件夹",
    "在后台点这里",
    "在后台双击微信的头像",
    "不要在后台点击微信的刷新按钮",
  ]) {
    await submit(text);
    assert.deepEqual(sent.at(-1)?.toolDisallowlist, ["*"], text);
  }
  const blocked = sent.length;
  const text = "在后台的微信搜索框输入测试";
  for (const flag of ["cuaEnabled", "helperCompatible", "permissionsReady"]) {
    const result = await dispatchAssistantModeSubmission({
      ...base,
      mode: "auto",
      text,
      cuaPermissionService: {
        ...base.cuaPermissionService,
        probeAssistantCapabilities: async () => ({
          cuaEnabled: true,
          helperCompatible: true,
          permissionsReady: true,
          pointerContextAvailable: false,
          [flag]: false,
        }),
      },
    });
    assert.equal(result.status, "rejected", flag);
  }
  helper.list = {
    ok: true,
    windows: [active, { ...other, appDisplayName: "微信" }],
    pointerContextAvailable: false,
  };
  for (const stale of [true, false]) {
    const preview = await handleAssistantTargetPreviewRequest({
      ...base,
      mode: "act",
      locale: "zh-CN",
      selectedWindow: other,
    });
    assert.equal(preview.selectedTarget?.pid, other.pid);
    helper.list = {
      ok: true,
      windows: [
        active,
        { ...other, appDisplayName: "微信", windowTitle: stale ? "Another" : other.windowTitle },
      ],
      pointerContextAvailable: false,
    };
    const params = {
      ...base,
      mode: "act" as const,
      text,
      targetRefId: preview.selectedTarget?.refId,
    };
    assert.equal(
      (await dispatchAssistantModeSubmission(params)).status,
      stale ? "rejected" : "accepted",
    );
    assert.equal((await dispatchAssistantModeSubmission(params)).status, "rejected");
    helper.list = {
      ok: true,
      windows: [active, { ...other, appDisplayName: "微信" }],
      pointerContextAvailable: false,
    };
  }
  assert.match(sent.at(-1)!.text, /pid=43, window_id=9/);
  assert.doesNotMatch(sent.at(-1)!.text, /pid=42/);
  assert.equal(sent.length, blocked + 1);
});

test("后台任务与代码替换保留普通会话工具，不要求桌面目标", async () => {
  const { submit, helper, sent } = fixture();
  for (const text of [
    "后台任务跑到哪一步了",
    "在后台运行测试",
    "把项目里的 foo 替换为 bar",
    "检查后台服务的日志",
  ]) {
    assert.equal((await submit(text)).status, "accepted", text);
    assert.ok(sent.at(-1)?.text.startsWith(text));
    assert.doesNotMatch(sent.at(-1)!.text, /app\.background|app\.typeAtFocus|Target Window/);
    assert.equal(sent.at(-1)?.toolDisallowlist, undefined, text);
  }
  assert.equal(helper.queries, 0);
});
