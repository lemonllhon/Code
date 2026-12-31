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
      async listTargetWindows() {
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
  return { base, submit, sent, reads, helper };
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
    assert.equal(sent.at(-1)?.requestedDelivery, "queue", text);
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
