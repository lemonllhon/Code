import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { startPetWindowFixture } from "./desktop-pet-window-fixture.mjs";
import { desktopRoot } from "./main-runtime-test-fixture.mjs";

test(
  "桌宠气泡展示当前会话实时操作，计划真实、空闲收起且不重建窗口",
  { timeout: 180000 },
  async (t) => {
    const { app, page } = await startPetWindowFixture(t);
    await page.waitForURL(/conversation-send/);
    await page.getByTestId("v4-composer-input").waitFor();
    const opened = app.waitForEvent("window", {
      predicate: (target) =>
        target.evaluate(() => window.name.startsWith("lcode-pet-")).catch(() => false),
    });
    await page.evaluate(async () => {
      await window.lcode.petLibraryCommand({ action: "install", id: "codex-pets:mochi" });
      await window.lcode.petLibraryCommand({ action: "select", id: "codex-pets:mochi" });
      globalThis.__sendFixture.activity("running");
    });
    let pet = await opened;
    pet.setDefaultTimeout(15000);
    const bubble = pet.getByTestId("desktop-pet-bubble");
    await bubble.waitFor();
    await page.evaluate(() => {
      const turnId = "pet-turn";
      const rows = [
        {
          kind: "turnHeader",
          rowId: 1,
          turnId,
          state: "running",
          startedAt: Date.now() - 65000,
          createdAt: 1,
        },
        {
          kind: "toolCall",
          rowId: 2,
          turnId,
          toolName: "Read",
          toolCallId: "read",
          status: "success",
          inputText: "",
          input: { file_path: "configuration/config-file.mdx" },
        },
        { kind: "reasoning", rowId: 3, turnId, state: "complete", text: "hidden reasoning" },
        {
          kind: "toolCall",
          rowId: 4,
          turnId,
          toolName: "Bash",
          toolCallId: "bash",
          status: "success",
          inputText: "",
          input: { command: "pnpm typecheck" },
        },
        { kind: "assistantText", rowId: 5, turnId, state: "streaming", text: "hidden answer" },
      ];
      globalThis.petActivityRows = rows;
      globalThis.__sendFixture.petDetails({
        meta: { title: "检查当前项目的配置文件", titleSource: "user" },
        rows: { window: rows, totalCount: rows.length, firstRowId: 1 },
        plan: {
          updatedAt: 1,
          items: [
            { id: "a", content: "read", status: "completed" },
            { id: "b", content: "check", status: "inProgress" },
            { id: "c", content: "reply", status: "pending" },
          ],
        },
      });
    });
    await pet.mouse.move(-10, -10);
    await bubble.getByText("检查当前项目的配置文件", { exact: true }).waitFor();
    await bubble.getByText("正在回复…", { exact: true }).waitFor();
    assert.match(await bubble.innerText(), /demo/);
    assert.match(await bubble.innerText(), /1 分/);
    assert.match(await bubble.innerText(), /configuration\/config-file.mdx/);
    assert.match(await bubble.innerText(), /近期 2 步/);
    assert.doesNotMatch(await bubble.innerText(), /hidden/);
    assert.equal(await bubble.getByRole("progressbar").getAttribute("aria-valuenow"), "33");
    assert.equal(await bubble.evaluate((node) => getComputedStyle(node).visibility), "visible");
    const bounds = await pet.getByTestId("desktop-pet-body").boundingBox();
    const bubbleBounds = await bubble.boundingBox();
    assert.ok(bubbleBounds.y + bubbleBounds.height <= bounds.y, "气泡必须在宠物上方");
    assert.ok(bubbleBounds.x >= 4 && bubbleBounds.width <= 272);
    await bubble.evaluate((node) => {
      globalThis.petBubbleNode = node;
      globalThis.petBaseStyle = document.querySelector('style,link[rel="stylesheet"]');
    });
    await page.evaluate(() =>
      globalThis.__sendFixture.petDetails({
        rows: {
          window: globalThis.petActivityRows
            .slice(0, -1)
            .map((row) => (row.toolCallId === "bash" ? { ...row, status: "running" } : row)),
          totalCount: 4,
          firstRowId: 1,
        },
        plan: null,
      }),
    );
    await bubble.getByText("正在执行工具…", { exact: true }).waitFor();
    assert.equal(await bubble.getByRole("progressbar").getAttribute("aria-valuenow"), null);
    assert.equal(
      await bubble.evaluate(
        (node) => node === globalThis.petBubbleNode && document.contains(globalThis.petBaseStyle),
      ),
      true,
    );
    assert.ok(
      Math.abs((await pet.getByTestId("desktop-pet-body").boundingBox()).y - bounds.y) <= 1,
    );
    await page.evaluate(() => globalThis.__sendFixture.activity("running", true));
    await bubble.getByText("等待输入", { exact: true }).waitFor();
    await page.evaluate(() => globalThis.__sendFixture.activity("completedSuccess"));
    await pet.waitForFunction(
      () =>
        getComputedStyle(document.querySelector('[data-testid="desktop-pet-bubble"]'))
          .visibility === "hidden",
    );
    await pet.getByTestId("desktop-pet-body").hover();
    await pet.waitForFunction(
      () =>
        getComputedStyle(document.querySelector('[data-testid="desktop-pet-bubble"]'))
          .visibility === "visible",
    );
    assert.equal(await pet.getByTestId("pet-sprite").getAttribute("data-action"), "waving");
    await page.evaluate(() => globalThis.__sendFixture.projectionStatus("connecting"));
    await bubble.getByText("离线", { exact: true }).waitFor();
    assert.doesNotMatch(await bubble.innerText(), /config-file|pnpm typecheck/);
    await page.evaluate(() => {
      globalThis.__sendFixture.projectionStatus("live");
      globalThis.__sendFixture.activity("running");
    });
    await pet.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(
      await pet
        .locator(".pet-task-indeterminate")
        .evaluate((node) => getComputedStyle(node).animationName),
      "none",
    );
    await mkdir(join(desktopRoot, ".e2e-artifacts"), { recursive: true });
    await pet.screenshot({
      path: join(desktopRoot, ".e2e-artifacts/desktop-pet-activity-dark.png"),
      omitBackground: true,
    });
    const reopened = app.waitForEvent("window", {
      predicate: (target) =>
        target.evaluate(() => window.name.startsWith("lcode-pet-")).catch(() => false),
    });
    await page.goto(page.url().replace("theme=zai-dark", "theme=zai-light") + "&english");
    pet = await reopened;
    await page.getByTestId("v4-composer-input").waitFor();
    await page.evaluate(() => globalThis.__sendFixture.activity("running"));
    await pet.getByTestId("desktop-pet-bubble").getByText("Working…", { exact: true }).waitFor();
    assert.ok(await pet.locator("html.theme-zai-light").count());
    await pet.screenshot({
      path: join(desktopRoot, ".e2e-artifacts/desktop-pet-activity-light.png"),
      omitBackground: true,
    });
  },
);
