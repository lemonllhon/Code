import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "voice input settings, redirects, validation, Docker Compose, models, and dictation strip (1280 kraft)",
  { timeout: 90_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(10_000);
    await mkdir(".tmp/voice-input-ui", { recursive: true });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/voice-input.html?locale=zh-CN&theme=kraft`,
    );
    // 0. 总开关默认关闭：输入框内必须隐藏麦克风入口，进入设置打开开关后才显示
    await page.getByTestId("fixture-composer-input").waitFor();
    assert.equal(await page.getByTestId("voice-input-mic-button").count(), 0);
    await page.getByTestId("fixture-tab-settings").click();
    await page.getByTestId("configuration-tab-voice").click();
    const masterToggle = page.getByTestId("voice-input-enabled-toggle");
    await masterToggle.waitFor();
    assert.equal(await masterToggle.getAttribute("aria-checked"), "false");
    await masterToggle.click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="voice-input-enabled-toggle"]')
          ?.getAttribute("aria-checked") === "true",
    );
    await page.getByTestId("fixture-tab-composer").click();
    await page.getByTestId("voice-input-mic-button").waitFor();

    // 1. 空配置首击麦克风：直达「语音输入」标签页并隐藏项目选择器、保留原草稿、绝不调用 getUserMedia
    await page.getByTestId("voice-input-mic-button").click();
    await page.getByTestId("voice-input-settings-card").waitFor();
    assert.equal(await page.getByTestId("configuration-project").count(), 0);
    await page.getByTestId("configuration-tab-defaults").click();
    await page.getByTestId("configuration-project").waitFor();
    await page.screenshot({
      path: ".tmp/voice-input-ui/config-tabs-defaults-1280-kraft.png",
      fullPage: true,
    });
    await page.getByTestId("configuration-tab-execution").click();
    await page.getByTestId("configuration-project").waitFor();
    await page.screenshot({
      path: ".tmp/voice-input-ui/config-tabs-execution-1280-kraft.png",
      fullPage: true,
    });
    await page.getByTestId("configuration-tab-voice").click();
    await page.getByTestId("voice-input-settings-card").waitFor();
    assert.equal(await page.getByTestId("configuration-project").count(), 0);
    const mediaCalls = await page.evaluate(() => window.__voiceFixture.getUserMediaCalls);
    assert.equal(mediaCalls, 0);
    assert.equal(await page.getByTestId("fixture-draft-readout").innerText(), "第一段草稿内容。");

    // 2. 查看并关闭 Docker Compose 弹窗
    await page.getByTestId("voice-docker-compose-button").click();
    await page.getByTestId("voice-docker-compose-dialog").waitFor();
    const composeText = await page.getByTestId("voice-docker-compose-content").innerText();
    assert.match(composeText, /funasr-wss-server-2pass/);
    const template = await readFile(
      new URL("../../../docker/voice/compose.yml", import.meta.url),
      "utf8",
    );
    assert.equal(composeText.trim(), template.replaceAll("\r", "").trim());
    await page.keyboard.press("Escape");
    await page.getByTestId("voice-docker-compose-dialog").waitFor({ state: "detached" });

    // 3. 添加自建 FunASR：校验拒绝 URL 凭据，再填入合法地址并授权启用
    await page.getByTestId("voice-add-service-button").click();
    await page.getByTestId("voice-channel-name-input").fill("办公室 FunASR");
    await page.getByTestId("voice-channel-url-input").fill("ws://user:pass@127.0.0.1:10096");
    await page.getByTestId("voice-channel-save").click();
    await page.getByTestId("voice-channel-url-error").waitFor();

    await page.getByTestId("voice-channel-url-input").fill("ws://127.0.0.1:10096");
    await page.getByTestId("voice-remote-consent-checkbox").click();
    await page.getByTestId("voice-channel-save").click();
    await page.getByTestId("voice-channel-dialog").waitFor({ state: "detached" });

    // 4. 添加本地离线模型（未下载）与 AI 供应商（需独立确认检测）
    await page.getByTestId("voice-add-service-button").click();
    await page.getByTestId("voice-kind-local").click();
    await page.getByTestId("voice-channel-name-input").fill("本地离线中英");
    await page.getByTestId("voice-channel-save").click();
    await page.getByTestId("voice-channel-dialog").waitFor({ state: "detached" });

    await page.getByTestId("voice-add-service-button").click();
    await page.getByTestId("voice-remote-ai").click();
    await page.getByTestId("voice-channel-name-input").fill("云端 Whisper");
    await page.getByTestId("voice-ai-mode-standalone").click();
    await page.getByTestId("voice-ai-api-key-input").fill("sk-ephemeral-test-only");
    await page.getByTestId("voice-remote-consent-checkbox").click();
    await page.getByTestId("voice-channel-save").click();
    await page.getByTestId("voice-channel-dialog").waitFor({ state: "detached" });

    // 确保 localStorage 未保存任何明文 API 密钥
    const stored = await page.evaluate(
      () => localStorage.getItem("lcode-voice-input-config-v1") ?? "",
    );
    assert.equal(stored.includes("sk-ephemeral-test-only"), false);

    // 5. 批量检测应跳过付费 AI 供应商与未下载本地模型（仅检测自建 FunASR）
    await page.getByTestId("voice-probe-batch-button").click();
    await page.waitForFunction(() => window.__voiceFixture.probedIds.length === 1);

    // 启用自建 FunASR（刚才创建时未开 switch，启用后即为可用首选）
    const firstRowToggle = page.locator('[data-testid^="voice-channel-toggle-"]').first();
    await firstRowToggle.click();
    await page.waitForFunction(() =>
      document
        .querySelector('[data-testid="voice-effective-primary"]')
        ?.textContent?.includes("办公室 FunASR"),
    );

    // 付费端单独点击检测应弹确认框
    const aiProbeButton = page.locator('[data-testid^="voice-channel-probe-"]').last();
    await aiProbeButton.click();
    await page.getByTestId("voice-paid-probe-dialog").waitFor();
    await page.getByTestId("voice-paid-probe-confirm").click();
    await page.getByTestId("voice-paid-probe-dialog").waitFor({ state: "detached" });
    await page.waitForFunction(() => window.__voiceFixture.probedIds.length === 2);
    await page.waitForTimeout(250);

    // 截图：设置卡片（含 3 类服务、优先级摘要、当前可用首选）
    await page.screenshot({ path: ".tmp/voice-input-ui/settings-1280-kraft.png", fullPage: true });

    // 6. 打开离线模型下载弹窗并验证进度条与取消
    await page.getByTestId("voice-manage-models-button").click();
    await page.getByTestId("voice-local-models-dialog").waitFor();
    await page.getByTestId("voice-model-download-x-asr-480ms-punct-int8").click();
    await page.getByTestId("voice-model-cancel-x-asr-480ms-punct-int8").waitFor();
    await page.screenshot({ path: ".tmp/voice-input-ui/models-1280-kraft.png" });
    await page.getByTestId("voice-model-cancel-x-asr-480ms-punct-int8").click();
    await page.keyboard.press("Escape");

    // 7. 点击「返回输入框」，启动模拟听写，验证波形、实时预览、切换备用、发送锁定与冲突保护
    await page.getByTestId("voice-return-to-composer").click();
    await page.getByTestId("voice-input-mic-button").click();
    await page.getByTestId("voice-input-active-strip").waitFor();
    await page.evaluate(() => {
      window.__voiceFixture.emitFallback("主节点超时", "办公室 FunASR (备用)");
      window.__voiceFixture.emitInterim("请帮我分析启动流程");
      window.__voiceFixture.emitLevel(0.72);
    });
    await page.getByTestId("voice-input-interim-preview").waitFor();
    await page.getByTestId("voice-input-fallback-chip").waitFor();
    assert.equal(await page.getByTestId("fixture-send-button").count(), 0);
    // 临时预览绝不能污染编辑器正文
    assert.equal(await page.getByTestId("fixture-draft-readout").innerText(), "第一段草稿内容。");
    await page.screenshot({ path: ".tmp/voice-input-ui/composer-recording-1280-kraft.png" });

    // 验证空草稿时的原地预览覆盖层（零额外高度，直接贴合占位位置）
    await page.keyboard.press("Escape");
    await page.getByTestId("voice-input-active-strip").waitFor({ state: "detached" });
    await page.getByTestId("fixture-composer-input").click();
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Backspace");
    await page.getByTestId("voice-input-mic-button").click();
    await page.getByTestId("voice-input-active-strip").waitFor();
    await page.evaluate(() => {
      window.__voiceFixture.emitInterim("请帮我分析启动流程，看看哪里卡住了");
      window.__voiceFixture.emitLevel(0.68);
    });
    await page.locator("[data-voice-inline-overlay]").waitFor();
    await page.screenshot({ path: ".tmp/voice-input-ui/composer-recording-empty-1280-kraft.png" });
    await page.keyboard.press("Escape");
    await page.getByTestId("voice-input-active-strip").waitFor({ state: "detached" });
    await page.getByTestId("fixture-composer-input").click();
    await page.keyboard.type("第一段草稿内容。");
    await page.getByTestId("voice-input-mic-button").click();
    await page.getByTestId("voice-input-active-strip").waitFor();
    await page.evaluate(() => window.__voiceFixture.emitInterim("请帮我分析启动流程"));

    // 模拟录音期间用户手动改稿 → 定稿应弹出冲突横幅而不覆盖
    await page.getByTestId("fixture-composer-input").click();
    await page.keyboard.type(" 手动补充");
    await page.evaluate(() => window.__voiceFixture.emitFinal("请帮我分析启动流程。"));
    await page.getByTestId("voice-input-conflict-banner").waitFor();
    await page.getByTestId("voice-conflict-insert").click();
    await page.waitForFunction(() =>
      document
        .querySelector('[data-testid="fixture-draft-readout"]')
        ?.textContent?.includes("请帮我分析启动流程。"),
    );

    // 8. Esc 优先取消听写且未发送任何消息
    await page.getByTestId("voice-input-mic-button").click();
    await page.getByTestId("voice-input-active-strip").waitFor();
    await page.keyboard.press("Escape");
    await page.getByTestId("voice-input-active-strip").waitFor({ state: "detached" });
    const sentCount = await page.evaluate(() => window.__voiceFixture.sentTexts.length);
    assert.equal(sentCount, 0);

    // 9. 关闭总开关后，返回输入框必须重新隐藏麦克风按钮
    await page.getByTestId("fixture-tab-settings").click();
    await page.getByTestId("configuration-tab-voice").click();
    await page.getByTestId("voice-input-enabled-toggle").click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="voice-input-enabled-toggle"]')
          ?.getAttribute("aria-checked") === "false",
    );
    await page.getByTestId("fixture-tab-composer").click();
    await page.getByTestId("voice-input-mic-button").waitFor({ state: "detached" });

    assert.deepEqual(errors, []);
  },
);

test(
  "voice input unattached notice & responsive 390px layout (light)",
  { timeout: 90_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    page.setDefaultTimeout(10_000);
    await mkdir(".tmp/voice-input-ui", { recursive: true });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/voice-input.html?locale=zh-CN&theme=light&view=settings&mode=unattached&web=1`,
    );
    await page.getByTestId("configuration-tabs").waitFor();
    await page.getByTestId("configuration-tab-voice").click();
    await page.getByTestId("voice-adapter-pending-notice").waitFor();
    await page.getByTestId("voice-add-service-button").click();
    await page.getByTestId("voice-channel-name-input").fill("Home FunASR");
    await page.getByTestId("voice-channel-url-input").fill("ws://127.0.0.1:10096");
    await page.getByTestId("voice-remote-consent-checkbox").click();
    await page.getByTestId("voice-channel-save").click();
    await page.getByTestId("voice-channel-dialog").waitFor({ state: "detached" });
    await page.waitForTimeout(250);

    await page.screenshot({ path: ".tmp/voice-input-ui/settings-390-light.png", fullPage: true });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    assert.equal(overflow, 0, `expected zero horizontal overflow on 390px, got ${overflow}px`);
    assert.deepEqual(errors, []);
  },
);

test(
  "FunASR WSS URLs keep tokens separate from recipient, channel and storage",
  { timeout: 90_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const mobile = width === 390;
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        isMobile: mobile,
        hasTouch: mobile,
      });
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const endpoint = "wss://voice.example.test/asr";
      const token = "fixture-only+1";
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/voice-input.html?mode=host&view=settings&web=${Number(mobile)}&locale=${mobile ? "en-US" : "zh-CN"}`,
      );
      await page.getByTestId("configuration-tab-voice").click();
      const edit = page.getByTestId("voice-channel-edit-host-1");
      await edit.click();
      const dialog = page.getByTestId("voice-channel-dialog");
      const url = page.getByTestId("voice-channel-url-input");
      const password = page.getByTestId("voice-funasr-token-input");
      const consent = page.getByTestId("voice-remote-consent-checkbox");
      const save = page.getByTestId("voice-channel-save");
      const link = endpoint + "?token=" + encodeURIComponent(token);
      // 默认地址未选中时也应接管整段链接，不操作系统剪贴板。
      await url.evaluate((input, text) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", text);
        input.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
        );
      }, link);
      assert.equal(await url.inputValue(), endpoint);
      assert.equal(await password.getAttribute("type"), "password");
      assert.equal(await password.inputValue(), token);
      assert.ok((await dialog.innerText()).includes(endpoint));
      assert.doesNotMatch(await dialog.innerText(), /fixture-only/);
      assert.equal(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth), 0);
      await consent.click();
      await url.fill("wss://other.example.test/asr");
      assert.equal(await password.inputValue(), "");
      assert.equal(await consent.getAttribute("aria-checked"), "false");

      await url.fill(link + "&token=second");
      await save.click();
      await page.getByTestId("voice-channel-url-error").waitFor();
      assert.doesNotMatch(await dialog.innerText(), /fixture-only/);
      assert.deepEqual(await page.evaluate(() => window.__voiceFixture.saves), []);

      await url.fill(link);
      await consent.click();
      await save.click();
      await dialog.waitFor({ state: "detached" });
      assert.doesNotMatch(await page.locator("body").innerText(), /fixture-only/);
      await edit.click();
      await page.getByTestId("voice-funasr-token-status").waitFor();
      assert.equal(await url.inputValue(), endpoint);
      assert.equal(await password.inputValue(), "");
      await page.getByTestId("voice-funasr-token-clear").click();
      await save.click();
      await dialog.waitFor({ state: "detached" });
      const saves = await page.evaluate(() => window.__voiceFixture.saves);
      assert.equal(saves.length, 2);
      const [[, added, credential], [, cleared, replacement]] = saves;
      assert.equal(added[0].funasr.url, endpoint);
      assert.deepEqual(credential, { channelId: "host-1", apiKey: token });
      assert.equal(cleared[0].funasr.credentialConfigured, false);
      assert.equal(replacement, undefined);
      assert.doesNotMatch(JSON.stringify([added, cleared]), /fixture-only/);
      assert.doesNotMatch(
        await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
        /fixture-only/,
      );
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);

test(
  "production voice adapter sends real microphone frames in order and discards late permission",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      // 模拟的是麦克风设备和 Host，重采样、Worklet、顺序传输和编辑器均走正式代码。
      navigator.mediaDevices.getUserMedia = async () => {
        const ctx = new AudioContext({ sampleRate: 48000 });
        const source = ctx.createOscillator();
        const output = ctx.createMediaStreamDestination();
        source.connect(output);
        source.start();
        await ctx.resume();
        window.__inputStream = output.stream;
        if (window.__delayPermission)
          await new Promise((resolve) => {
            window.__grant = resolve;
          });
        return output.stream;
      };
    });
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/voice-input.html?mode=host&view=settings`,
    );
    await page.getByTestId("configuration-tab-voice").click();
    await page.getByTestId("voice-input-enabled-toggle").click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="voice-input-enabled-toggle"]')
          ?.getAttribute("aria-checked") === "true",
    );
    await page.getByTestId("voice-channel-edit-host-1").click();
    await page.getByTestId("voice-channel-url-input").fill("ws://127.0.0.1:3001");
    assert.equal(
      await page.getByTestId("voice-remote-consent-checkbox").getAttribute("aria-checked"),
      "false",
    );
    await page.keyboard.press("Escape");
    await page.getByTestId("voice-return-to-composer").click();
    await page.getByTestId("voice-input-mic-button").click();
    await page.waitForFunction(() => window.__voiceFixture.frames.length >= 3);
    await page.getByTestId("voice-input-mic-button").click();
    await page.waitForFunction(() => window.__voiceFixture.finished);
    await page.waitForFunction(() =>
      document
        .querySelector('[data-testid="fixture-draft-readout"]')
        ?.textContent?.includes("实际回填"),
    );
    const frames = await page.evaluate(() => window.__voiceFixture.frames);
    assert.ok(frames.some((f) => f.sound));
    frames.forEach((f, index) => {
      assert.equal(f.seq, index);
      if (index < frames.length - 1) assert.equal(f.length, 3200);
      else assert.ok(f.length > 0 && f.length <= 3200 && f.length % 2 === 0);
    });
    assert.equal(await page.evaluate(() => window.__inputStream.active), false);
    await page.evaluate(() => {
      window.__delayPermission = true;
    });
    await page.getByTestId("voice-input-mic-button").click();
    await page.waitForFunction(() => !!window.__grant);
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.__grant());
    await page.waitForFunction(() => !window.__inputStream.active);
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException("denied", "NotAllowedError");
      };
    });
    await page.getByTestId("voice-input-mic-button").click();
    await page.getByTestId("voice-input-error-banner").waitFor();
    assert.match(await page.getByTestId("voice-input-error-banner").innerText(), /麦克风权限/);
    assert.equal(await page.evaluate(() => window.__voiceFixture.hostStarts), 1);
    assert.equal(await page.evaluate(() => window.__voiceFixture.sentTexts.length), 0);
    assert.deepEqual(errors, []);
  },
);

test("the packaged microphone worklet is a same-origin file, never an inline data URL", async () => {
  const { build } = await import("vite");
  const input = fileURLToPath(
    new URL("../../ui/src/features/voice-input/composer/voiceAudioLevel.ts", import.meta.url),
  );
  const result = await build({
    configFile: false,
    envFile: false,
    logLevel: "silent",
    build: {
      write: false,
      assetsInlineLimit: 4096,
      rolldownOptions: { input, preserveEntrySignatures: "strict" },
    },
  });
  const output = [result].flat().flatMap((item) => item.output);
  const file = output.find(
    (asset) => asset.type === "asset" && /voiceCaptureProcessor.*\.js$/.test(asset.fileName),
  );
  assert.ok(file, "The desktop CSP blocks data: worklet modules");
  assert.ok(output.some((entry) => entry.type === "chunk" && entry.code.includes(file.fileName)));
});
