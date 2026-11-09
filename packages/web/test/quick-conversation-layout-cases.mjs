import assert from "node:assert/strict";

export async function wakeQuickConversation(page) {
  await page.waitForFunction(() => typeof globalThis.__quickWake === "function");
  await page.evaluate(() => globalThis.__quickWake());
}

export async function assertQuickComposerBottom(page, surfaceId) {
  const geometry = await page.getByTestId(surfaceId).evaluate((surface) => {
    const slot = surface.querySelector('[data-testid="quick-conversation-composer"]');
    const info = surface.querySelector('[data-testid="quick-conversation-content"]');
    const send = surface.querySelector('[data-testid="v4-composer-send"]');
    const frame = surface.getBoundingClientRect();
    const bottom =
      frame.bottom - parseFloat(getComputedStyle(surface).paddingBottom) - surface.clientTop;
    const before = slot.getBoundingClientRect();
    info.scrollTop = info.scrollHeight;
    return {
      gap: bottom - before.bottom,
      moved: slot.getBoundingClientRect().top - before.top,
      scrollTop: info.scrollTop,
      overflow: info.scrollHeight - info.clientHeight,
      shellOverflow: surface.scrollHeight - surface.clientHeight,
      sendVisible:
        send.getBoundingClientRect().bottom <= bottom &&
        send.getBoundingClientRect().top >= frame.top,
    };
  });
  assert.ok(Math.abs(geometry.gap) <= 1, `输入区应贴底：${JSON.stringify(geometry)}`);
  assert.ok(geometry.shellOverflow <= 1, "外壳不应滚动");
  assert.equal(geometry.sendVisible, true, "发送按钮始终在面板内");
  assert.equal(geometry.moved, 0, "上方滚动不能移动输入区");
  if (geometry.overflow > 1) assert.ok(geometry.scrollTop > 0, "上方溢出内容应可滚动");
}

export async function assertNativeQuickComposerBottom(popup, electron, owner) {
  const resize = (size) =>
    electron.evaluate(({ BrowserWindow }, [width, height]) => {
      BrowserWindow.getAllWindows().find(globalThis.isQuickWindow).setContentSize(width, height);
    }, size);
  const editor = popup.getByTestId("v4-composer-input");
  const draft = await editor.innerText();
  await editor.evaluate((node) => {
    globalThis.__quickLayoutEditor = node;
  });
  for (const size of [
    [520, 700],
    [360, 320],
    [640, 820],
  ]) {
    await resize(size);
    await popup.waitForFunction(
      ([w, h]) => Math.abs(innerWidth - w) <= 1 && Math.abs(innerHeight - h) <= 1,
      size,
    );
    await owner.evaluate(() => globalThis.__sendFixture.reply(""));
    await popup.getByTestId("quick-conversation-reply").waitFor({ state: "hidden" });
    await assertQuickComposerBottom(popup, "quick-conversation-native");
    await owner.evaluate(() => globalThis.__sendFixture.reply("长回复内容。".repeat(600)));
    await popup.getByTestId("quick-conversation-reply").waitFor();
    await editor.fill("保留多行草稿\n第二行\n第三行\n第四行");
    await assertQuickComposerBottom(popup, "quick-conversation-native");
    assert.equal(await editor.evaluate((node) => node === globalThis.__quickLayoutEditor), true);
  }
  await editor.fill(draft);
  await owner.evaluate(() => globalThis.__sendFixture.reply(""));
  await resize([520, 700]);
  await assertQuickStylesStable(popup, owner);
  assert.equal(await owner.evaluate(() => globalThis.__sendFixture.calls.length), 0);
}

async function assertQuickStylesStable(popup, owner) {
  await owner.evaluate(() => {
    const style = document.createElement("style");
    style.id = "quick-style-stability";
    style.textContent = ".quick-style-probe { display: flex; color: rgb(17, 34, 51) }";
    document.head.append(style);
  });
  await popup.locator("#quick-style-stability").waitFor({ state: "attached" });
  await popup.evaluate(() => {
    globalThis.__stableQuickStyle = document.getElementById("quick-style-stability");
  });
  await owner.evaluate(() => {
    const style = document.createElement("style");
    style.id = "quick-stream-style";
    style.textContent = ".streaming-token { opacity: 1 }";
    document.head.append(style);
    const meta = document.createElement("meta");
    meta.id = "quick-stream-meta";
    meta.name = "streaming";
    document.head.append(meta);
    globalThis.__sendFixture.reply("**流式回复**\n\n样式保持稳定。");
  });
  await popup.locator("#quick-stream-style").waitFor({ state: "attached" });
  assert.equal(
    await popup.evaluate(
      () =>
        globalThis.__stableQuickStyle === document.getElementById("quick-style-stability") &&
        globalThis.__stableQuickStyle.isConnected,
    ),
    true,
    "流式 head 更新不能卸载基础样式",
  );
  await owner.evaluate(() => {
    document.getElementById("quick-stream-style").textContent = ".streaming-token { opacity: .8 }";
  });
  await popup.waitForFunction(() =>
    document.getElementById("quick-stream-style").textContent.includes(".8"),
  );
  assert.equal(await popup.evaluate(() => globalThis.__stableQuickStyle.isConnected), true);
  await owner.evaluate(() =>
    globalThis.__sendFixture.reply(
      "| 步骤 | 处理内容 | 其他内容 |\n|---|---|---|\n" +
        Array.from(
          { length: 24 },
          (_, i) => `| ${i} | ${"LongUnbrokenMethodName".repeat(8)} | 表格正文 |`,
        ).join("\n"),
    ),
  );
  await popup.locator("[data-markdown-table-frame]").waitFor();
  await popup.waitForFunction(
    () =>
      document
        .querySelector("[data-markdown-table-frame]")
        .getAttribute("data-markdown-table-virtual-scroll-sticky") === "false",
  );
  const tableGeometry = await popup.locator("[data-markdown-table-frame]").evaluate((frame) => {
    const table = frame.querySelector("table");
    const track = frame.querySelector("[data-markdown-table-virtual-scroll-track]");
    const viewport = frame.closest('[data-testid="quick-conversation-reply"]');
    viewport.scrollTop = 120;
    return { bottom: table.getBoundingClientRect().bottom, bar: track.getBoundingClientRect().top };
  });
  assert.ok(tableGeometry.bar >= tableGeometry.bottom, "横向滚动条不能被上移到表体里");
  await owner.evaluate(() => {
    for (const id of ["quick-style-stability", "quick-stream-style", "quick-stream-meta"])
      document.getElementById(id)?.remove();
    globalThis.__sendFixture.reply("");
  });
}
