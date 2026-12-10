import assert from "node:assert/strict";

export async function runMultiSessionSendCases(t, browser, url) {
  for (const width of [1280, 390]) {
    for (const [firstMode, secondMode] of [
      ["local", "local"],
      ["local", "worktree"],
      ["worktree", "local"],
      ["worktree", "worktree"],
    ]) {
      await t.test(`${width}px 多窗口 ${firstMode}/${secondMode} 的发送等待互不影响`, async () => {
        const first = await browser.newPage({ viewport: { width, height: 800 } });
        const second = await browser.newPage({ viewport: { width, height: 800 } });
        try {
          await first.goto(
            `${url}?existing&session=window-A&${firstMode === "worktree" ? "worktree" : ""}`,
          );
          await second.goto(
            `${url}?existing&session=window-B&${secondMode === "worktree" ? "worktree" : ""}`,
          );
          await first.evaluate(() => {
            globalThis.__sendFixture.hold = true;
          });
          const firstEditor = first.getByTestId("v4-composer-input");
          await firstEditor.fill("会话 A 正在提交");
          await firstEditor.press("Enter");
          await first.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
          const secondEditor = second.getByTestId("v4-composer-input");
          await secondEditor.fill("会话 B 独立发送");
          await secondEditor.press("Enter");
          await second
            .locator('[data-v4-timeline-message-layer="true"]')
            .getByText("会话 B 独立发送", { exact: true })
            .waitFor();
          assert.equal(await secondEditor.textContent(), "");
          assert.equal((await firstEditor.innerText()).trim(), "");
          assert.equal(await first.getByTestId("v4-composer-send").isDisabled(), true);
          assert.equal(
            await first
              .locator('[data-v4-timeline-message-layer="true"]')
              .getByText("会话 A 正在提交", { exact: true })
              .count(),
            0,
          );
          assert.equal(
            await first
              .locator('[data-v4-timeline-message-layer="true"]')
              .getByText("会话 B 独立发送", { exact: true })
              .count(),
            0,
          );
          await first.evaluate(() => {
            globalThis.__sendFixture.release();
          });
          await first
            .locator('[data-v4-timeline-message-layer="true"]')
            .getByText("会话 A 正在提交", { exact: true })
            .waitFor();
        } finally {
          await first.close();
          await second.close();
        }
      });
    }
  }
}

export async function runExistingSessionSubmitCases(t, page, url) {
  await t.test("发送失败保留原输入，明确错误后可以重试", async () => {
    await page.goto(url);
    await page.getByTestId("v4-composer-input").waitFor();
    await page.evaluate(() => {
      globalThis.__sendFixture.fail = true;
    });
    const editor = page.getByTestId("v4-composer-input");
    await editor.fill("失败时保留内容");
    await editor.press("Enter");
    await page.getByRole("alert").waitFor();
    assert.equal(await editor.innerText(), "失败时保留内容");
    await page.evaluate(() => {
      globalThis.__sendFixture.fail = false;
    });
    await page.getByTestId("v4-composer-send").click();
    await page
      .locator('[data-v4-timeline-message-layer="true"]')
      .getByText("失败时保留内容", { exact: true })
      .waitFor();
  });
  await t.test("等待发送结果期间不重复发送，也不清除新输入", async () => {
    await page.goto(`${url}?existing`);
    const editor = page.getByTestId("v4-composer-input");
    await editor.waitFor();
    await page.evaluate(() => {
      globalThis.__sendFixture.hold = true;
    });
    await editor.fill("等待结果的消息");
    await editor.press("Enter");
    await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
    assert.equal((await editor.innerText()).trim(), "");
    assert.equal(await page.getByTestId("v4-composer-send").isDisabled(), true);
    await editor.fill("发送期间的新输入");
    await page.evaluate(() => globalThis.__sendFixture.release());
    await page
      .locator('[data-v4-timeline-message-layer="true"]')
      .getByText("等待结果的消息", { exact: true })
      .waitFor();
    assert.equal(await editor.innerText(), "发送期间的新输入");
    assert.equal(await page.evaluate(() => globalThis.__sendFixture.calls.length), 1);
  });
  await t.test("已有会话中文 IME 落字后立即回车即时清空且不残留，失败可回滚", async () => {
    await page.goto(`${url}?existing`);
    const editor = page.getByTestId("v4-composer-input");
    await editor.waitFor();
    await page.evaluate(() => {
      globalThis.__sendFixture.hold = true;
    });
    await editor.focus();
    await editor.fill("你当前是什么项目 是谁的分支 ");
    // 模拟中文输入法组合落字写入 Lexical 文本节点后同一同步栈立即按 Enter 提交
    await editor.evaluate((element) => {
      element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      const lexicalSpan = element.querySelector('[data-lexical-text="true"]');
      const textNode = lexicalSpan?.firstChild;
      if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
        throw new Error("missing lexical text node");
      }
      textNode.nodeValue = `${textNode.nodeValue ?? ""}工作树`;
      const selection = window.getSelection();
      const range = document.createRange();
      range.setStart(textNode, textNode.nodeValue.length);
      range.collapse(true);
      selection?.removeAllRanges();
      selection?.addRange(range);
      element.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          data: "工作树",
          inputType: "insertCompositionText",
        }),
      );
      element.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "工作树" }),
      );
      element.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
          code: "Enter",
        }),
      );
    });
    await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
    assert.equal((await editor.innerText()).trim(), "");
    await page.evaluate(() => globalThis.__sendFixture.release());
    await page
      .locator('[data-v4-timeline-message-layer="true"]')
      .getByText("你当前是什么项目 是谁的分支 工作树", { exact: true })
      .waitFor();
    assert.equal((await editor.innerText()).trim(), "");

    // 已有会话乐观清空后若发送失败，等待期间先清空，失败返回且无新输入时原样恢复草稿
    await page.evaluate(() => {
      globalThis.__sendFixture.fail = true;
      globalThis.__sendFixture.hold = true;
    });
    await editor.fill("旧会话发送失败恢复");
    await editor.press("Enter");
    await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 2);
    assert.equal((await editor.innerText()).trim(), "");
    await page.evaluate(() => globalThis.__sendFixture.release());
    await page.getByRole("alert").waitFor();
    assert.equal(await editor.innerText(), "旧会话发送失败恢复");
    await page.evaluate(() => {
      globalThis.__sendFixture.fail = false;
      globalThis.__sendFixture.hold = false;
    });
  });
}
