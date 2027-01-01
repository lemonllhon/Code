import assert from "node:assert/strict";
import test from "node:test";
import type { ICuaPermissionService, ILCodeAgentService } from "@lcode/services";
import {
  dispatchAssistantModeSubmission,
  handleAssistantTargetPreviewRequest,
} from "./desktopAssistantModeSubmission.js";
import { createDesktopAssistantTargetPreviewStore } from "./desktopAssistantTargetPreviewStore.js";

const browser = {
  pid: 71,
  windowId: 7,
  appDisplayName: "Google Chrome",
  windowTitle: "Keep - Chrome",
  focused: false,
  backgroundTabCandidate: true,
};
const foreground = {
  pid: 42,
  windowId: 9,
  appDisplayName: "Chat",
  windowTitle: "Unrelated window",
  focused: true,
};
const edge = {
  ...browser,
  pid: 72,
  windowId: 8,
  windowTitle: "Private - Edge",
  appDisplayName: "msedge.exe",
};
type Candidate = typeof foreground & { backgroundTabCandidate?: boolean };
const behind = "聊天窗口的后边应该是浏览器，你把其他的标签页都进行关闭";

function fixture(windows: Candidate[]) {
  const sent: { text: string; toolDisallowlist?: string[] }[] = [];
  const queries: unknown[] = [];
  const base = {
    workspacePath: "/test",
    workspaceIdentity: "local:test",
    sessionId: "s",
    bindingId: "bind",
    bindingGeneration: 1,
    requestId: "req",
    targetStore: createDesktopAssistantTargetPreviewStore(),
    modeCapabilities: { ask: true, look: true, act: true },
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
      async listTargetWindows(path: string, identity: string, query: unknown) {
        assert.equal(path, "/test");
        assert.equal(identity, "local:test");
        queries.push(query);
        return { ok: true, windows, pointerContextAvailable: false };
      },
    } as unknown as ICuaPermissionService,
  };
  return {
    base,
    sent,
    queries,
    submit: (text: string, mode: "auto" | "act" | "ask" = "auto") =>
      dispatchAssistantModeSubmission({ ...base, mode, text, autoResolveTarget: true }),
  };
}

test("后台标签语音只绑定已验证的唯一外部浏览器，忽略前台和没有几何证据的同应用窗口", async () => {
  for (const text of [
    behind,
    "微信后面的浏览器，把其它的标签页都关了吧",
    "把后台浏览器里的其余选项卡全部关闭",
    "请关闭后台的 Chrome 其他标签页",
    "请在后台关闭 Chrome 的其它标签页",
    "请把 Chrome 的后台窗口其他标签页都关闭",
    "在后台把谷歌浏览器的其他标签页都关掉",
    "Close other tabs in the background browser",
  ]) {
    for (const mode of ["auto", "act"] as const) {
      const { submit, sent, queries } = fixture([
        foreground,
        { ...browser, windowId: 99, backgroundTabCandidate: false },
        browser,
      ]);
      assert.equal((await submit(text, mode)).status, "accepted", text);
      assert.deepEqual(queries, [{ foregroundOnly: false, backgroundBrowserOnly: true }], text);
      assert.equal(sent.length, 1);
      assert.match(sent[0]!.text, /pid=71, window_id=7/);
      assert.match(
        sent[0]!.text,
        /app\.closeOtherTabs\(expectedWindowTitle,\s*\{\s*background:\s*true\s*\}\)/u,
      );
      assert.doesNotMatch(
        sent[0]!.text,
        /pid=42|window_id=99|Unrelated window|app\.background|Ctrl\+W|listApps/,
      );
      assert.equal(sent[0]!.toolDisallowlist, undefined);
    }
  }
});

test("后台无证据、歧义、外部名称不匹配或前台变化均不能改向其他窗口", async () => {
  const { backgroundTabCandidate, ...noFlag } = browser;
  for (const windows of [
    [],
    [foreground],
    [{ ...foreground, backgroundTabCandidate }],
    [noFlag],
    [{ ...browser, focused: true }],
    [browser, edge],
    [browser, { ...browser, windowId: 11 }],
  ]) {
    const { submit, sent } = fixture(windows);
    assert.equal((await submit(behind)).status, "rejected");
    assert.equal(sent.length, 0);
  }
  const { submit, sent } = fixture([browser, edge]);
  assert.equal((await submit("把后台 Edge 浏览器的其他标签页关闭")).status, "accepted");
  assert.match(sent[0]!.text, /pid=72, window_id=8/);
  assert.doesNotMatch(sent[0]!.text, /Keep - Chrome|pid=71/);
  assert.equal((await submit("关闭后台火狐浏览器的其他标签页")).status, "rejected");
  assert.equal(sent.length, 1);
});

test("前台标签关闭保留原有作用域，问句和输入正文不触发批量关闭", async () => {
  for (const text of [
    "你把其他的标签页都进行关闭",
    "把其它标签页面都关掉",
    "关闭 Chrome 的其余标签页",
    "帮我把浏览器其他选项卡全关了",
  ]) {
    const { submit, queries, sent } = fixture([{ ...browser, focused: true }]);
    assert.equal((await submit(text)).status, "accepted");
    assert.deepEqual(queries, [{ foregroundOnly: true }]);
    assert.match(sent[0]!.text, /app\.closeOtherTabs\(expectedWindowTitle\)/u);
    assert.doesNotMatch(sent[0]!.text, /background:/);
  }
  const wrong = fixture([{ ...edge, focused: true }]);
  assert.equal((await wrong.submit("关闭 Chrome 其他标签页")).status, "rejected");
  for (const text of [
    "关闭当前标签页",
    "把所有标签页都关闭",
    "关闭后台的浏览器窗口",
    "输入关闭后台 Chrome 其他标签页",
    "别关闭后台浏览器其他标签页",
    "后台浏览器怎么关闭其他标签页",
    "关闭其他标签页吗？",
    "“把其他标签页都关了”",
    "关闭其他标签页但保留工作页",
  ]) {
    const { submit, sent } = fixture([{ ...browser, focused: true }]);
    await submit(text);
    assert.doesNotMatch(sent[0]?.text ?? "", /app\.closeOtherTabs/, text);
  }
});

test("禁止语句、引号、指针或有歧义的相对位置不会回退到通用操作", async () => {
  for (const text of [
    "别关闭其他标签页",
    "“把其他标签页都关闭”",
    "怎么把其他标签都关了？",
    "工具窗口后面的浏览器，先关闭其他标签页然后刷新",
    "微信后面的浏览器，把其他标签页都关了吧？",
  ]) {
    const { submit, sent, queries } = fixture([{ ...browser, focused: true }]);
    await submit(text);
    assert.deepEqual(queries, [], text);
    assert.deepEqual(sent[0]?.toolDisallowlist, ["*"], text);
  }
  const { base, sent, queries } = fixture([foreground, browser]);
  await dispatchAssistantModeSubmission({
    ...base,
    text: behind,
    mode: "auto",
    pointerRequested: true,
  });
  assert.deepEqual(queries, []);
  assert.deepEqual(sent[0]?.toolDisallowlist, ["*"]);
});

test("后台标签关闭仍需执行权限，手动确认不能换窗或重复使用", async () => {
  const windows: Candidate[] = [foreground, browser];
  const { base, sent, submit, queries } = fixture(windows);
  await submit(behind, "ask");
  assert.deepEqual(sent[0]?.toolDisallowlist, ["*"]);
  assert.equal(
    (
      await dispatchAssistantModeSubmission({
        ...base,
        text: behind,
        mode: "auto",
        modeCapabilities: { ...base.modeCapabilities, act: false },
      })
    ).reasonCode,
    "mode_not_allowed",
  );
  assert.deepEqual(queries, []);
  const preview = async () =>
    (
      await handleAssistantTargetPreviewRequest({
        ...base,
        mode: "act",
        locale: "zh-CN",
        selectedWindow: browser,
      })
    ).selectedTarget!.refId;
  const send = (ref: string) =>
    dispatchAssistantModeSubmission({ ...base, text: behind, mode: "act", targetRefId: ref });
  const stale = await preview();
  windows[1] = { ...browser, windowTitle: "Changed" };
  assert.equal((await send(stale)).reasonCode, "target_changed");
  assert.equal(sent.length, 1);
  const ref = await preview();
  assert.equal((await send(ref)).status, "accepted");
  assert.equal((await send(ref)).status, "rejected");
  assert.equal(sent.length, 2);
});
