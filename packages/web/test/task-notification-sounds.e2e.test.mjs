import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";
import { listenFree } from "../../../scripts/test-support/free-port.mjs";
import { launchBrowser } from "./fixtures/mobile-pairing-browser.mjs";

// 由测试生成短 PCM 音频，实际交给 Chromium 解码和播放。无须用户音频文件或系统通知权限。
function wav(seconds) {
  const rate = 8000;
  const samples = rate * seconds;
  const file = Buffer.alloc(44 + samples);
  file.write("RIFF");
  file.writeUInt32LE(36 + samples, 4);
  file.write("WAVEfmt ", 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate, 28);
  file.writeUInt16LE(1, 32);
  file.writeUInt16LE(8, 34);
  file.write("data", 36);
  file.writeUInt32LE(samples, 40);
  for (let i = 0; i < samples; i++) file[44 + i] = 128 + 10 * Math.sin((i * Math.PI) / 10);
  return file;
}

async function openSounds(page, english = false) {
  await page.getByTestId("task-settings-button").click();
  await page.getByText(english ? "Notification sound" : "通知声音", { exact: true }).waitFor();
  const configure = page.getByRole("button", {
    name: english ? "Customize notification sounds" : "配置通知声音",
    exact: true,
  });
  assert.equal(await configure.count(), 1, "通知声音行提供分事件配置入口");
  await configure.press("Enter");
  const panel = page.getByTestId("notification-sound-settings");
  await panel.waitFor();
  assert.equal(await panel.getByRole("combobox").count(), 6);
  return panel;
}

async function assertLayout(page, panel, width) {
  await page.setViewportSize({ width, height: 844 });
  const issues = await panel.evaluate((root) => {
    const bounds = root.getBoundingClientRect();
    return [root, ...root.querySelectorAll("button")].flatMap((el) => {
      const box = el.getBoundingClientRect();
      return box.width === 0 ||
        box.left < Math.max(0, bounds.left) - 1 ||
        box.right > Math.min(innerWidth, bounds.right) + 1 ||
        el.scrollWidth > el.clientWidth + 1
        ? [el.getAttribute("aria-label") || el.textContent.slice(0, 80)]
        : [];
    });
  });
  assert.deepEqual(issues, [], `settings controls clipped at ${width}px`);
}

async function playNotification(page, status) {
  return page.evaluate(async (event) => {
    const { playTaskNotificationSound } = await import("/@id/@lcode/ui");
    const count = window.played.length;
    await playTaskNotificationSound(event);
    return window.played[count] ?? null;
  }, status);
}

test("per-event task sounds in application settings", { timeout: 180_000 }, async (t) => {
  const vite = await createViteServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    logLevel: "error",
    server: { middlewareMode: true, hmr: false },
  });
  const server = createServer(vite.middlewares);
  let browser;
  t.after(async () => {
    await browser?.close();
    await vite.close();
    await new Promise((done) => server.close(done));
  });
  const origin = `http://127.0.0.1:${await listenFree(server)}`;
  browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const errors = [];
  context.on("page", (tab) => tab.on("pageerror", (error) => errors.push(error.message)));
  await context.addInitScript(() => {
    window.played = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      const playing = play.call(this);
      window.played.push(
        playing.then(
          () => ({ src: this.currentSrc, duration: this.duration }),
          () => null,
        ),
      );
      window.lastAudio = this;
      return playing;
    };
  });
  const url = `${origin}/test/fixtures/settings-entry.html?lsp&web`;
  const page = await context.newPage();
  await page.goto(`${url}&lang=zh&theme=zai-dark`);
  const panel = await openSounds(page);
  const select = (event) => panel.getByTestId(`notification-sound-${event}`);
  const button = (name) => panel.getByRole("button", { name, exact: true });
  const choose = async (event, tone) => {
    const trigger = select(event);
    await trigger.click();
    await page.getByRole("option", { name: tone, exact: true }).click();
    await trigger.filter({ hasText: tone }).waitFor();
    await page.getByRole("listbox").waitFor({ state: "hidden" });
  };
  const defaults = {
    completed: "上扬",
    failed: "下降",
    interrupted: "气泡",
    permission_request: "轻敲",
    elicitation_request: "铃音",
    plan_approval: "涟漪",
  };
  const sources = new Map();
  for (const [event, label] of Object.entries(defaults)) {
    await select(event).filter({ hasText: label }).waitFor();
    const clip = await playNotification(page, event);
    assert.ok(clip?.duration > 0, event);
    sources.set(event, clip.src);
  }
  assert.equal(new Set(sources.values()).size, 6);
  await choose("failed", "静音");
  assert.ok(await button("试听任务失败").isDisabled());
  assert.equal(await playNotification(page, "failed"), null);
  await choose("completed", "铃音");
  assert.equal(
    (await playNotification(page, "completed"))?.src,
    sources.get("elicitation_request"),
  );
  const file = panel.locator('input[type="file"]');
  const upload = (name, buffer) => file.setInputFiles({ name, mimeType: "audio/wav", buffer });
  const name = "project-completion-sound-custom.wav";
  const seconds = 24;
  await upload(name, wav(seconds));
  const remove = button(`删除${name}`);
  await remove.waitFor();
  await upload("copy.wav", wav(seconds));
  await panel.getByRole("status").filter({ hasText: name }).waitFor();
  assert.equal(await panel.getByRole("button", { name: /^删除/ }).count(), 1);
  await choose("completed", name);
  await choose("plan_approval", name);
  await upload(name, wav(2));
  const duplicate = "project-completion-sound-custom (2).wav";
  await button(`删除${duplicate}`).waitFor();
  await page.reload();
  await openSounds(page);
  for (const event of ["completed", "plan_approval"]) {
    await select(event).filter({ hasText: name }).waitFor();
    assert.equal((await playNotification(page, event))?.duration, seconds);
  }
  assert.equal(await playNotification(page, "failed"), null);
  await upload("invalid.wav", Buffer.from("not audio"));
  await panel.getByRole("alert").filter({ hasText: "无法读取音频" }).waitFor();
  await upload("long.wav", wav(31));
  await panel.getByRole("alert").filter({ hasText: "音频过长" }).waitFor();
  await upload("big.wav", Buffer.alloc(5 * 1024 * 1024 + 1));
  await panel.getByRole("alert").filter({ hasText: "文件过大" }).waitFor();
  assert.equal((await playNotification(page, "completed"))?.duration, seconds);

  for (const toggle of ["任务通知", "通知声音"]) {
    const control = page.getByRole("switch", { name: toggle, exact: true });
    await control.click();
    assert.equal(await playNotification(page, "completed"), null);
    const before = await page.evaluate(() => window.played.length);
    await button("试听任务完成").click();
    await page.waitForFunction((index) => window.played.length > index, before);
    assert.equal((await page.evaluate(() => window.played.at(-1)))?.duration, seconds);
    if (toggle === "任务通知") {
      await button("停止试听任务完成").click();
    } else {
      const configure = page.getByRole("button", { name: "配置通知声音", exact: true });
      await configure.click();
      await panel.waitFor({ state: "detached" });
      await configure.click();
      await panel.waitFor();
    }
    await page.waitForFunction(() => window.lastAudio.paused && !window.lastAudio.ended);
    assert.equal(await panel.getByRole("alert").count(), 0);
    await control.click();
  }
  for (const width of [390, 320]) await assertLayout(page, panel, width);
  const second = await context.newPage();
  await second.goto(`${url}&lang=en&theme=zai-light`);
  const peer = await openSounds(second, true);
  for (const width of [320, 390, 1200]) await assertLayout(second, peer, width);
  const peerCompleted = peer.getByTestId("notification-sound-completed");
  await peerCompleted.filter({ hasText: name }).waitFor();
  await remove.click();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await peer.getByRole("button", { name: "Preview Task completed", exact: true }).click();
  await second.waitForFunction(() => window.lastAudio && !window.lastAudio.paused);
  assert.equal((await second.evaluate(() => window.played.at(-1)))?.duration, seconds);
  await remove.click();
  await page.getByTestId("confirm-dialog-confirm").click();
  await remove.waitFor({ state: "detached" });
  await peerCompleted.filter({ hasText: "Chime" }).waitFor();
  // 另一窗口收到失效通知后，视图和停止试听的 effect 可先后更新。自然播放结束不算主动停止。
  await second.waitForFunction(() => window.lastAudio.paused && !window.lastAudio.ended);
  assert.equal((await playNotification(page, "completed"))?.src, sources.get("completed"));
  for (const event of ["completed", "plan_approval"])
    await select(event).filter({ hasText: defaults[event] }).waitFor();
  await select("failed").filter({ hasText: "静音" }).waitFor();
  await button("恢复默认").click();
  await select("failed").filter({ hasText: defaults.failed }).waitFor();
  await peer
    .getByTestId("notification-sound-failed")
    .filter({ hasText: "Descending tone" })
    .waitFor();
  await choose("permission_request", duplicate);
  assert.equal((await playNotification(page, "permission_request"))?.duration, 2);
  assert.deepEqual(errors, []);
});
