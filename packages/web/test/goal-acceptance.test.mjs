import test from "node:test";
import assert from "node:assert/strict";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";
import { strictGoalCommandPayloadSchema } from "../../shared/src/lcode-protocol-v4/goal-command.ts";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
test(
  "desktop and mobile goal check editor previews exact inputs and retries only on user action",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 320]) {
      const page = await browser.newPage({
        viewport: { width, height: 720 },
        hasTouch: width === 320,
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/goal-acceptance.html${width === 320 ? "?english" : ""}`,
      );
      const open = page.getByTestId("goal-check-open");
      await open.click();
      const editor = page.getByTestId("goal-check-json");
      const submit = page.getByTestId("goal-check-send");
      await editor.fill("{}");
      assert.equal(await submit.isDisabled(), true);
      const data = {
        policy: "strict",
        requirements: [
          {
            id: "check",
            description: "compile",
            source: "Bash",
            command: "pnpm typecheck",
            inputPaths: ["src/main.ts"],
            artifactPaths: [],
          },
        ],
      };
      await page.getByTestId("goal-check-file").setInputFiles({
        name: "acceptance.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(data)),
      });
      await page.getByText("pnpm typecheck", { exact: true }).waitFor();
      assert.equal(await page.getByTestId("sent").innerText(), "");
      await editor.fill(JSON.stringify(data).replace("src/main.ts", "../wrong.ts"));
      assert.equal(await submit.isDisabled(), true);
      await editor.fill(JSON.stringify(data));
      await submit.click();
      await page.getByTestId("goal-check-error").waitFor();
      assert.equal(await editor.inputValue(), JSON.stringify(data));
      assert.equal(await page.getByTestId("sent").innerText(), "");
      assert.equal(
        await page.getByRole("dialog").evaluate((el) => el.scrollWidth > el.clientWidth + 1),
        false,
      );
      if (process.env.LCODE_CHECK_SCREENSHOTS) {
        await mkdir(process.env.LCODE_CHECK_SCREENSHOTS, { recursive: true });
        await page.screenshot({ path: join(process.env.LCODE_CHECK_SCREENSHOTS, width + ".png") });
      }
      await submit.click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      const command = JSON.parse(await page.getByTestId("sent").innerText());
      assert.equal(command.type, "sendStrictGoalCommand");
      assert.deepEqual(strictGoalCommandPayloadSchema.parse(command.payload).acceptance, data);
      assert.equal(command.payload.text, "check workspace");
      assert.deepEqual(errors, []);
      await open.click();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await page.close();
    }
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(12000);
    const url = "http://127.0.0.1:" + port + "/test/fixtures/conversation-send.html";
    await page.goto(url + "?projectless&strict-first", { timeout: 30000 });
    await page.getByRole("button", { name: "Project draft", exact: true }).click();
    const input = page.getByTestId("v4-composer-input");
    await input.fill("/goal repair");
    const open = page.getByTestId("goal-check-open");
    await open.click();
    await page.locator("dialog summary,[role=dialog] summary").click();
    await page.getByTestId("goal-check-command").fill("pnpm test");
    await page.getByTestId("goal-check-paths").fill("src/a.ts\nsrc/b.ts");
    await page.getByTestId("goal-check-add").click();
    const send = page.getByTestId("goal-check-send");
    await send.click();
    await page.getByTestId("goal-check-error").waitFor();
    assert.equal(await input.innerText(), "/goal repair");
    const commands = () =>
      page.evaluate(() =>
        window.__projectlessSend.commands.filter((c) =>
          ["sendText", "sendGoalCommand", "sendStrictGoalCommand", "createSession"].includes(
            c.type,
          ),
        ),
      );
    const first = await commands();
    assert.deepEqual(
      first.map((c) => c.type),
      ["createSession", "sendStrictGoalCommand"],
    );
    assert.equal(first[1].sessionId, "strict-new");
    assert.deepEqual(
      strictGoalCommandPayloadSchema.parse(first[1].payload).acceptance.requirements[0].inputPaths,
      ["src/a.ts", "src/b.ts"],
    );
    await send.click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    const retried = await commands();
    assert.deepEqual(
      retried.map((c) => c.type),
      ["createSession", "sendStrictGoalCommand", "sendStrictGoalCommand"],
    );
    assert.equal(retried[2].sessionId, first[1].sessionId);
    assert.deepEqual(retried[2].payload, first[1].payload);
    await input.fill("/goal new");
    await open.click();
    await page.getByTestId("goal-check-json").fill("unsaved");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Same-path remote draft", exact: true }).click();
    await input.fill("/goal new");
    await open.click();
    assert.equal(await page.getByTestId("goal-check-json").inputValue(), "");
    await page.keyboard.press("Escape");
    await page.goto(url + "?projectless&strict-first&lost-ack");
    await page.getByRole("button", { name: "Project draft", exact: true }).click();
    await input.fill("/goal lost ack");
    await open.click();
    await page.getByTestId("goal-check-json").fill(JSON.stringify(first[1].payload.acceptance));
    await send.click();
    await page.getByTestId("goal-check-error").waitFor();
    assert.equal(await page.getByTestId("goal-check-json").isDisabled(), true);
    await send.click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.deepEqual(
      (await commands()).map((c) => c.type),
      ["createSession", "sendStrictGoalCommand"],
    );
    await page.goto(url + "?existing");
    await input.fill("/goal ordinary");
    await page.getByTestId("v4-composer-send").click();
    await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
    assert.equal(
      await page.evaluate(() => globalThis.__sendFixture.calls[0].options.goalAcceptance),
      undefined,
    );
    await page.close();
  },
);
