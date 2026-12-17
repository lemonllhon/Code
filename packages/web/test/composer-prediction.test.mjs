import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "composer predictions: live transition, clear-to-restore, Tab/Space/Enter two-step accept, stale guards and mobile",
  { timeout: 180_000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const artifact = fileURLToPath(
      new URL("../../../.lcode/composer-prediction/", import.meta.url),
    );
    await mkdir(artifact, { recursive: true });
    const errors = [];
    const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(15_000);
    const load = async (query = "") => {
      await page.goto(`http://127.0.0.1:${port}/test/fixtures/composer-prediction.html?${query}`);
      await page.getByTestId("setting").filter({ hasText: "true" }).waitFor();
    };
    const editor = page.getByTestId("prediction-editor");
    const ghost = page.getByTestId("composer-prediction");
    // 原因：Playwright 对 contenteditable 直接调用 fill("") 会绕过 Lexical 更新事务并与其异步 DOM 对账竞争，偶发残留末尾字符；
    // 修复依据：通过编辑器桥驱动真实 Lexical 状态并同步等待 React draft 提交完成。
    const setEditorText = async (value) => {
      await editor.evaluate((element, next) => element.__lcodeLexicalInputE2E.setText(next), value);
      await page.waitForFunction(
        (expected) => document.querySelector('[data-testid="draft"]')?.textContent === expected,
        value,
      );
    };
    const complete = async () => {
      await page.getByTestId("complete").click();
      await ghost.waitFor();
    };
    await t.test(
      "recovery has zero requests; Enter/Space/Tab fill editable text, clearing restores gray suggestion without extra calls",
      async () => {
        await load("recovery");
        assert.equal(await ghost.count(), 0);
        assert.equal(await page.evaluate(() => window.__prediction.calls), 0);
        await page.getByTestId("start").click();
        await complete();
        assert.equal((await editor.innerText()).trim(), "");
        assert.ok(
          (await page.evaluate(() => window.__prediction.drafts)).every((text) => text === ""),
        );
        // 灰字须显著淡于正式输入文本色。
        const colors = await page.evaluate(() => ({
          ghost: getComputedStyle(document.querySelector('[data-testid="composer-prediction"]'))
            .color,
          editor: getComputedStyle(document.querySelector('[data-testid="prediction-editor"]'))
            .color,
        }));
        assert.notEqual(colors.ghost, colors.editor);

        // 1. 首次按 Enter：将灰字填入输入框变为可编辑正文，不直接发送。
        await editor.focus();
        await page.keyboard.press("Enter");
        await page.getByTestId("draft").filter({ hasText: "补充断线重连的回归验证" }).waitFor();
        assert.equal(await ghost.count(), 0);
        assert.deepEqual(await page.evaluate(() => window.__prediction.submits), []);

        // 2. 清空已接受的建议 → 同一轮的灰字建议自动重新显示，不发第二次模型请求。
        await setEditorText("");
        await ghost.waitFor();
        assert.equal(await page.evaluate(() => window.__prediction.calls), 1);

        // 3. 输入别的文本再清空 → 同一轮的灰字建议同样恢复显示，不发第二次模型请求。
        await setEditorText("临时想法");
        await ghost.waitFor({ state: "detached" });
        await setEditorText("");
        await ghost.waitFor();
        assert.equal(await page.evaluate(() => window.__prediction.calls), 1);

        // 4. 空框按 Space：填入完整建议（无多余前导空格），不直接发送；清空后仍可按 Tab 接受并回车发送。
        await editor.focus();
        await page.keyboard.press("Space");
        await page.getByTestId("draft").filter({ hasText: "补充断线重连的回归验证" }).waitFor();
        assert.equal(await editor.innerText(), "补充断线重连的回归验证");
        assert.deepEqual(await page.evaluate(() => window.__prediction.submits), []);

        await setEditorText("");
        await ghost.waitFor();
        await editor.focus();
        await page.keyboard.press("Tab");
        await page.getByTestId("draft").filter({ hasText: "补充断线重连的回归验证" }).waitFor();
        assert.equal(await ghost.count(), 0);
        assert.deepEqual(await page.evaluate(() => window.__prediction.submits), []);
        assert.equal(
          await editor.evaluate((element) => element === document.activeElement),
          true,
          "Tab acceptance retains editor focus",
        );
        await page.keyboard.press("End");
        await page.keyboard.type(", mobile checks");
        await page.getByTestId("draft").filter({ hasText: "mobile checks" }).waitFor();
        await page.keyboard.press("Enter");
        assert.equal((await page.evaluate(() => window.__prediction.submits)).length, 1);
        assert.equal(await page.evaluate(() => window.__prediction.calls), 1);
      },
    );
    await t.test(
      "desktop pointer clicks only focus and leave free input independent of the suggestion",
      async () => {
        for (const target of ["text", "blank", "hint"]) {
          await load();
          await complete();
          const area = await editor.boundingBox();
          const point =
            target === "blank"
              ? { x: area.x + area.width / 2, y: area.y + area.height - 3 }
              : await ghost
                  .locator(target === "text" ? "span" : "kbd")
                  .boundingBox()
                  .then((box) => ({ x: box.x + 4, y: box.y + 4 }));
          await page.mouse.click(point.x, point.y);
          assert.equal((await editor.innerText()).trim(), "", `${target} click must not accept`);
          assert.ok(
            (await page.evaluate(() => window.__prediction.drafts)).every((value) => value === ""),
          );
          assert.equal(
            await editor.evaluate((element) => element === document.activeElement),
            true,
          );
          assert.equal(await page.getByTestId("composer-prediction-accept").isVisible(), false);
          await page.keyboard.insertText("我自己的输入 " + target);
          await page
            .getByTestId("draft")
            .filter({ hasText: "我自己的输入 " + target })
            .waitFor();
          assert.equal(await editor.innerText(), "我自己的输入 " + target);
          assert.deepEqual(await page.evaluate(() => window.__prediction.submits), []);
          await ghost.waitFor({ state: "detached" });
        }
      },
    );
    await t.test(
      "Escape dismisses for the rest of the turn; Shift+Tab and IME behave cleanly",
      async () => {
        await load();
        await complete();
        await editor.focus();
        await page.keyboard.press("Shift+Tab");
        assert.equal((await editor.innerText()).trim(), "");
        await editor.focus();
        await page.keyboard.press("Escape");
        await ghost.waitFor({ state: "detached" });
        // 按 Escape 显式放弃后，即使再输入并清空，本轮不再重新冒出。
        await setEditorText("abc");
        await setEditorText("");
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
        assert.equal(await ghost.count(), 0);

        await page.getByTestId("start").click();
        await complete();
        await editor.focus();
        const ime = await page.context().newCDPSession(page);
        await ime.send("Input.imeSetComposition", {
          text: "中",
          selectionStart: 1,
          selectionEnd: 1,
        });
        await ghost.waitFor({ state: "detached" });
        await ime.send("Input.insertText", { text: "中文" });
        await page.getByTestId("draft").filter({ hasText: "中文" }).waitFor();
        assert.deepEqual(await page.evaluate(() => window.__prediction.submits), []);
        await ime.detach();
      },
    );
    await t.test(
      "recovery completion never generates; post-completion snapshot sync preserves cached suggestion",
      async () => {
        await load();
        await page.getByTestId("recover").click();
        assert.equal(await page.evaluate(() => window.__prediction.calls), 0);
        assert.equal(await ghost.count(), 0);
        await page.getByTestId("start").click();
        await complete();
        assert.equal(await page.evaluate(() => window.__prediction.calls), 1);
        // 完成后收到一次非 delta 快照刷新，不能把同轮已生成的建议抹掉。
        await page.getByTestId("recover").click();
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
        assert.equal(await ghost.count(), 1);
      },
    );
    await t.test(
      "late results after scope or setting changes are discarded; typing and clearing restores resolved suggestion",
      async () => {
        for (const action of ["type", "switch-session", "switch-workspace", "setting"]) {
          await load();
          await page.getByTestId("hold").click();
          await page.getByTestId("complete").click();
          await page.waitForFunction(() => window.__prediction.calls === 1);
          if (action === "type") {
            await setEditorText("my draft");
            await setEditorText("");
          } else await page.getByTestId(action).click();
          await page.getByTestId("release").click();
          await page.waitForFunction(() => window.__prediction.settled === 1);
          if (action === "type") {
            await ghost.waitFor();
          } else {
            await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
            assert.equal(await ghost.count(), 0);
          }
          assert.equal(await page.evaluate(() => window.__prediction.calls), 1);
        }
      },
    );
    await t.test(
      "pending queue suppresses the request; mobile click accepts without sending",
      async () => {
        await load();
        await page.getByTestId("queue").click();
        await page.getByTestId("complete").click();
        assert.equal(await page.evaluate(() => window.__prediction.calls), 0);
        const mobile = await browser.newPage({
          viewport: { width: 320, height: 700 },
          isMobile: true,
          hasTouch: true,
        });
        mobile.on("pageerror", (error) => errors.push(error.message));
        await mobile.goto(`http://127.0.0.1:${port}/test/fixtures/composer-prediction.html`);
        await mobile.getByTestId("setting").filter({ hasText: "true" }).waitFor();
        await mobile.getByTestId("complete").tap();
        const mobileGhost = mobile.getByTestId("composer-prediction");
        await mobileGhost.waitFor();
        assert.equal(await mobileGhost.locator("kbd").isVisible(), false);
        await mobile.screenshot({ path: `${artifact}/mobile.png` });
        const touchText = await mobileGhost.locator("span").boundingBox();
        await mobile.touchscreen.tap(touchText.x + 4, touchText.y + 4);
        assert.equal((await mobile.getByTestId("prediction-editor").innerText()).trim(), "");
        assert.equal(
          await mobile
            .getByTestId("prediction-editor")
            .evaluate((element) => element === document.activeElement),
          true,
        );
        await mobile.keyboard.insertText("触屏自由输入");
        await mobile.getByTestId("draft").filter({ hasText: "触屏自由输入" }).waitFor();
        assert.equal(await mobile.getByTestId("prediction-editor").innerText(), "触屏自由输入");
        await mobileGhost.waitFor({ state: "detached" });
        await mobile.reload();
        await mobile.getByTestId("setting").filter({ hasText: "true" }).waitFor();
        await mobile.getByTestId("complete").tap();
        await mobileGhost.waitFor();
        await mobile.getByTestId("composer-prediction-accept").tap();
        await mobile.getByTestId("draft").filter({ hasText: "补充断线重连的回归验证" }).waitFor();
        assert.deepEqual(await mobile.evaluate(() => window.__prediction.submits), []);
        assert.equal(
          await mobile.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
        );
        await mobile.close();
      },
    );
    await t.test(
      "background window completion, delayed subagent settlement, and transient boundary refresh still deliver suggestion once",
      async () => {
        // 1. 窗口在后台（visibilityState === 'hidden'）完成时先挂起零请求，切回前台后自动补发一次。
        await load();
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            get: () => "hidden",
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await page.getByTestId("complete").click();
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
        assert.equal(await page.evaluate(() => window.__prediction.calls), 0);
        assert.equal(await ghost.count(), 0);

        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            get: () => "visible",
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await ghost.waitFor();
        assert.equal(await page.evaluate(() => window.__prediction.calls), 1);

        // 2. 主轮先进入 completedSuccess、子智能体晚一帧收口时，收口后自动触发一次建议。
        await page.getByTestId("start").click();
        await page.getByTestId("subagent-running").click();
        await page.getByTestId("complete").click();
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
        assert.equal(await page.evaluate(() => window.__prediction.calls), 1);
        assert.equal(await ghost.count(), 0);
        await page.getByTestId("subagent-running").click();
        await ghost.waitFor();
        assert.equal(await page.evaluate(() => window.__prediction.calls), 2);

        // 3. 在途请求期间若发生同轮瞬时状态刷新，不误杀在途请求，收口后正常展示。
        await page.getByTestId("start").click();
        await page.getByTestId("hold").click();
        await page.getByTestId("complete").click();
        await page.waitForFunction(() => window.__prediction.calls === 3);
        await page.getByTestId("subagent-running").click();
        await page.getByTestId("subagent-running").click();
        await page.getByTestId("release").click();
        await ghost.waitFor();
        assert.equal(await page.evaluate(() => window.__prediction.calls), 3);
        await page.getByTestId("hold").click();
      },
    );
    await t.test(
      "manual Tab requests on recovery/empty/failed/dismissed turns, joins in-flight auto, supports Escape cancel, and preserves normal Tab when ineligible",
      async () => {
        const loading = page.getByTestId("composer-prediction-loading");
        const afterEditor = page.getByTestId("after-editor");
        const isFocused = (locator) => locator.evaluate((el) => el === document.activeElement);
        const state = () => page.evaluate(() => window.__prediction);

        // 1. 冷恢复/首屏无自动请求；空输入框按 Tab 保留焦点、显示淡灰加载提示并以 trigger="manual" 主动请求一次，返回后可再次按 Tab 接受。
        await load("recovery");
        assert.equal((await state()).calls, 0);
        await page.getByTestId("hold").click();
        await editor.focus();
        await page.keyboard.press("Tab");
        await loading.waitFor();
        assert.equal(await isFocused(editor), true, "Manual Tab request keeps focus in editor");
        // 加载期间连按 Tab 不得重复发起第二次请求，点击加载提示只聚焦编辑器。
        await page.keyboard.press("Tab");
        assert.equal((await state()).calls, 1);
        assert.equal((await state()).requests[0]?.trigger, "manual");
        const loadingBox = await loading.boundingBox();
        await page.mouse.click(loadingBox.x + 8, loadingBox.y + 8);
        assert.equal(await isFocused(editor), true);
        await page.getByTestId("release").click();
        await loading.waitFor({ state: "detached" });
        await ghost.waitFor();
        await editor.focus();
        await page.keyboard.press("Tab");
        await page.getByTestId("draft").filter({ hasText: "补充断线重连的回归验证" }).waitFor();
        assert.deepEqual((await state()).submits, []);

        // 2. 自动建议返回空或失败后，按 Tab 主动请求一次即可出建议。
        for (const mode of ["empty", "fail"]) {
          await load();
          await page.evaluate((m) => {
            if (m === "empty") window.__prediction.nextText = "";
            else window.__prediction.failNext = true;
          }, mode);
          await page.getByTestId("complete").click();
          await page.waitForFunction(() => window.__prediction.settled === 1);
          assert.equal(await ghost.count(), 0);
          assert.equal((await state()).requests[0]?.trigger, undefined);
          await editor.focus();
          await page.keyboard.press("Tab");
          await ghost.waitFor();
          assert.equal((await state()).calls, 2);
          assert.equal((await state()).requests[1]?.trigger, "manual");
        }

        // 3. 按 Escape 放弃后清空输入不自动复现，但显式按 Tab 可重新请求出建议。
        await editor.focus();
        await page.keyboard.press("Escape");
        await ghost.waitFor({ state: "detached" });
        await setEditorText("临时文字");
        await setEditorText("");
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
        assert.equal(await ghost.count(), 0);
        await editor.focus();
        await page.keyboard.press("Tab");
        await ghost.waitFor();
        assert.equal((await state()).calls, 3);

        // 4. 自动请求尚在途时按 Tab：复用该在途请求并展示加载提示，绝不发起第二次模型调用。
        await load();
        await page.getByTestId("hold").click();
        await page.getByTestId("complete").click();
        await page.waitForFunction(() => window.__prediction.calls === 1);
        assert.equal(await loading.count(), 0);
        await editor.focus();
        await page.keyboard.press("Tab");
        await loading.waitFor();
        assert.equal((await state()).calls, 1);
        await page.getByTestId("release").click();
        await loading.waitFor({ state: "detached" });
        await ghost.waitFor();
        assert.equal((await state()).calls, 1);

        // 5. 加载中按 Escape 立即取消在途请求并丢弃迟到响应。
        await load("recovery");
        await page.getByTestId("hold").click();
        await editor.focus();
        await page.keyboard.press("Tab");
        await loading.waitFor();
        await page.keyboard.press("Escape");
        await loading.waitFor({ state: "detached" });
        await page.waitForFunction(() => window.__prediction.aborted === 1);
        await page.getByTestId("release").click();
        await page.waitForFunction(() => window.__prediction.settled === 1);
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
        assert.equal(await ghost.count(), 0);

        // 6. 设置关闭、非空输入或队列阻塞时，Tab 不发起预测并保留原生键盘焦点行为。
        for (const guard of ["setting", "draft", "queue"]) {
          await load("recovery");
          if (guard === "setting") {
            await page.getByTestId("setting").click();
            await page.getByTestId("setting").filter({ hasText: "false" }).waitFor();
          } else if (guard === "draft") {
            await setEditorText("已有草稿");
          } else {
            await page.getByTestId("queue").click();
          }
          await editor.focus();
          await page.keyboard.press("Tab");
          assert.equal((await state()).calls, 0);
          assert.equal(await isFocused(afterEditor), true, `${guard} preserves native Tab focus`);
        }
      },
    );
    assert.deepEqual(errors, [], diagnostics());
    await page.close();
  },
);
