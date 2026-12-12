import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

register();
const { createAuthDriver } = await import("../../provider-node/src/index.ts");
const { PROVIDER_AUTH_CHANNELS } =
  await import("../../services/src/domains/providers/model-provider/providerAccountStoreSchema.ts");
const channels = [];
for (const id of [
  "gemini",
  "antigravity-cli",
  "grok",
  "claude",
  "kiro",
  "bigmodel",
  "zai",
  "qoder",
  "qoder-cn",
  "trae-cn",
  "trae-global",
]) {
  const channel = PROVIDER_AUTH_CHANNELS.find((channel) => channel.id === id);
  assert.ok(channel);
  const driver = await createAuthDriver(id);
  try {
    channels.push({ ...channel, methods: await driver.methods() });
  } finally {
    await driver.dispose?.();
  }
}
const artifacts = new URL("../../../.artifacts/oauth-readiness/", import.meta.url);

for (const [width, locale] of [
  [1280, "zh-CN"],
  [320, "en-US"],
])
  test(
    `authorization prerequisites, conditional inputs and method semantics (${width}/${locale})`,
    { timeout: 90000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const page = await browser.newPage({ viewport: { width, height: 960 } });
      page.setDefaultTimeout(7000);
      // 冷启动编译的导航等待与交互分开，沿用现有授权 E2E 的导航预算。
      page.setDefaultNavigationTimeout(30000);
      await page.addInitScript((c) => {
        window.__providerAuthorizationChannels = c;
      }, channels);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/provider-accounts.html?locale=${locale}`,
      );
      await page.getByRole("tab", { name: "OAuth", exact: true }).click();
      assert.equal(
        PROVIDER_AUTH_CHANNELS.some((channel) => channel.id === "antigravity"),
        false,
      );
      assert.equal(await page.getByTestId("oauth-channel-antigravity").count(), 0);
      assert.equal(await page.getByTestId("oauth-channel-agy-cli").count(), 0);
      await page
        .getByTestId("oauth-channel-antigravity-cli")
        .getByText("Antigravity CLI", { exact: true })
        .waitFor();
      for (const [id, description] of [
        ["gemini", "Gemini Code Assist"],
        ["antigravity-cli", locale === "zh-CN" ? "本机 Antigravity CLI" : "Local Antigravity CLI"],
      ]) {
        const card = page.getByTestId("oauth-channel-" + id);
        await card.getByText(description, { exact: false }).waitFor();
        assert.equal(await card.locator("img").count(), 1);
        assert.ok(await card.evaluate((node) => node.scrollWidth <= node.clientWidth));
      }
      await mkdir(artifacts, { recursive: true });
      await page.screenshot({
        path: fileURLToPath(new URL(`google-channels-${width}.png`, artifacts)),
        fullPage: true,
      });
      const methodLabel = locale === "zh-CN" ? "授权方式" : "Authorization method";
      const startLabel = locale === "zh-CN" ? "开始授权" : "Start authorization";
      for (const [channel, dependency] of [
        ["antigravity-cli", "cli"],
        ["antigravity-cli", "download"],
        ["antigravity-cli", "checksum"],
        ["antigravity-cli", "install"],
        ["antigravity-cli", "platform"],
        ["antigravity-cli", "bridge"],
        ["antigravity-cli", "keyring"],
        ["grok", "cli"],
        ["claude", "cli"],
      ]) {
        await page.getByTestId("oauth-channel-" + channel).click();
        const dialog = page.getByRole("dialog");
        if (channel === "antigravity-cli")
          await dialog
            .getByText(
              locale === "zh-CN" ? /官方来源自动下载/ : /downloads the official CLI if missing/,
            )
            .waitFor();
        const installationErrors = {
          download: "OAUTH_AGY_DOWNLOAD_FAILED",
          checksum: "OAUTH_AGY_CHECKSUM_FAILED",
          install: "OAUTH_AGY_INSTALL_FAILED",
          platform: "OAUTH_AGY_PLATFORM_UNSUPPORTED",
        };
        const error =
          installationErrors[dependency] ??
          (dependency === "bridge"
            ? "OAUTH_AGY_BRIDGE_REQUIRED"
            : dependency === "keyring"
              ? "OAUTH_AGY_KEYRING_REQUIRED"
              : channel === "antigravity-cli"
                ? "OAUTH_AGY_CLI_REQUIRED"
                : channel === "grok"
                  ? "OAUTH_GROK_CLI_REQUIRED"
                  : "OAUTH_CLAUDE_CLI_REQUIRED");
        await page.evaluate(
          ({ channel, error }) => {
            window.__providerAccounts.authorizationStartResult = {
              attemptId: "fixture-" + channel,
              channelId: channel,
              methodId: channel === "claude" ? "browser" : "0",
              method: "auto",
              status: "failed",
              error,
              diagnostic: {
                phase: "preparing",
                code: "dependency",
                retryable: false,
                credentialsSaved: false,
              },
            };
          },
          { channel, error },
        );
        await dialog
          .getByRole("button", {
            name:
              channel === "antigravity-cli"
                ? locale === "zh-CN"
                  ? "读取客户端登录"
                  : "Read local sign-in"
                : startLabel,
            exact: true,
          })
          .click();
        const notice = dialog.getByTestId("oauth-authorization-dependency");
        await notice.waitFor();
        assert.equal(await notice.getAttribute("role"), "status");
        assert.match(
          await notice.innerText(),
          dependency === "bridge"
            ? /.NET Framework/
            : dependency === "keyring"
              ? /secret-tool/
              : channel === "antigravity-cli"
                ? /Antigravity CLI/
                : channel === "grok"
                  ? /Grok Build CLI/
                  : /Claude Code CLI/,
        );
        assert.doesNotMatch(await dialog.innerText(), /授权失败|Authorization failed/i);
        if (installationErrors[dependency]) {
          const expected = {
            download: locale === "zh-CN" ? /下载失败/ : /download failed/i,
            checksum: locale === "zh-CN" ? /校验失败/ : /checksum verification failed/i,
            install: locale === "zh-CN" ? /安装失败/ : /installation failed/i,
            platform: locale === "zh-CN" ? /不支持/ : /unsupported/i,
          };
          assert.match(await notice.innerText(), expected[dependency]);
          assert.match(
            await notice.innerText(),
            locale === "zh-CN" ? /手动安装/ : /install.*manually/i,
          );
          assert.ok(await notice.evaluate((node) => node.scrollWidth <= node.clientWidth));
        }
        assert.equal(
          await notice.evaluate((el) => el.classList.contains("text-destructive")),
          false,
        );
        await mkdir(artifacts, { recursive: true });
        await page.screenshot({
          path: fileURLToPath(new URL(`${channel}-missing-${dependency}-${width}.png`, artifacts)),
          fullPage: true,
        });
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
      }
      // RPC 直接返回固定错误码时也使用同一个准备提示，不提供无效的刷新重试按钮。
      for (const [channel, error] of [
        ["grok", "OAUTH_GROK_CLI_REQUIRED"],
        ["antigravity-cli", "OAUTH_AGY_DOWNLOAD_FAILED"],
      ]) {
        await page.getByTestId("oauth-channel-" + channel).click();
        const dialog = page.getByRole("dialog");
        await page.evaluate((error) => {
          window.__providerAccounts.startFailure = error;
        }, error);
        await dialog
          .getByRole("button", {
            name:
              channel === "grok"
                ? startLabel
                : locale === "zh-CN"
                  ? "读取客户端登录"
                  : "Read local sign-in",
            exact: true,
          })
          .click();
        const rpcNotice = dialog
          .getByTestId("provider-login-authorization")
          .getByTestId("oauth-accounts-dependency");
        await rpcNotice.waitFor();
        assert.equal(await rpcNotice.getAttribute("role"), "status");
        assert.match(
          await rpcNotice.innerText(),
          channel === "grok"
            ? /Grok Build CLI/
            : locale === "zh-CN"
              ? /下载失败/
              : /download failed/i,
        );
        assert.doesNotMatch(await dialog.innerText(), /授权失败|Authorization failed/i);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
      }

      await page.getByTestId("oauth-channel-kiro").click();
      let dialog = page.getByRole("dialog");
      for (const [choice, value] of [
        ["AWS Builder ID", "builderid"],
        ["IAM Identity Center (organization Start URL)", "enterprise"],
        ["Kiro sign-in page", "portal"],
      ]) {
        await dialog.getByRole("combobox").nth(1).click();
        await page.getByRole("option").filter({ hasText: choice }).first().click();
        const fields = dialog.locator('input[type="text"]');
        assert.equal(await fields.count(), value === "enterprise" ? 2 : 0);
        if (value === "enterprise") {
          assert.equal(
            await dialog.getByRole("button", { name: startLabel, exact: true }).isEnabled(),
            false,
          );
          await fields.nth(0).fill("https://d-fixture.awsapps.com/start");
          assert.equal(await fields.nth(1).getAttribute("required"), null);
          assert.equal(await fields.nth(1).inputValue(), "");
        }
        assert.equal(
          await dialog.getByRole("button", { name: startLabel, exact: true }).isEnabled(),
          true,
        );
        if (value === "builderid")
          await page.screenshot({
            path: fileURLToPath(new URL(`kiro-ready-${width}.png`, artifacts)),
            fullPage: true,
          });
        await dialog.getByRole("button", { name: startLabel, exact: true }).click();
        await dialog.getByTestId("oauth-authorization-pending").waitFor();
        const sent = await page.evaluate(() => window.__providerAccounts.starts.at(-1));
        assert.deepEqual(sent, {
          channelId: "kiro",
          methodId: "0",
          inputs: {
            loginMethod: value,
            ...(value === "enterprise"
              ? { startUrl: "https://d-fixture.awsapps.com/start", region: "" }
              : {}),
          },
        });
        await dialog
          .getByRole("button", {
            name: locale === "zh-CN" ? "取消授权" : "Cancel authorization",
            exact: true,
          })
          .click();
      }
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      for (const id of ["trae-cn", "trae-global"]) {
        await page.getByTestId("oauth-channel-" + id).click();
        dialog = page.getByRole("dialog");
        await dialog.getByLabel(methodLabel, { exact: true }).click();
        const enterprise = page.getByRole("option").filter({ hasText: /enterprise|企业/i });
        assert.equal(await enterprise.count(), 1);
        await page.screenshot({
          path: fileURLToPath(new URL(`${id}-methods-${width}.png`, artifacts)),
          fullPage: true,
        });
        await enterprise.click();
        await dialog.getByRole("button", { name: startLabel, exact: true }).click();
        await dialog.getByTestId("oauth-authorization-pending").waitFor();
        const sent = await page.evaluate(() => window.__providerAccounts.starts.at(-1));
        assert.equal(sent.channelId, id);
        assert.equal(sent.methodId, "1");
        await dialog
          .getByRole("button", {
            name: locale === "zh-CN" ? "取消授权" : "Cancel authorization",
            exact: true,
          })
          .click();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
      }
      await page.getByTestId("oauth-channel-qoder").click();
      dialog = page.getByRole("dialog");
      const preference = dialog.getByRole("combobox").last();
      assert.equal(await preference.innerText(), locale === "zh-CN" ? "停止请求" : "Stop");
      await preference.click();
      await page
        .getByRole("option", {
          name:
            locale === "zh-CN"
              ? "允许此账号消耗 Qoder 积分"
              : "Allow this account to spend Qoder credits",
        })
        .click();
      await dialog.getByRole("button", { name: startLabel, exact: true }).click();
      await dialog.getByTestId("oauth-authorization-pending").waitFor();
      const qoderStart = await page.evaluate(() => window.__providerAccounts.starts.at(-1));
      assert.equal(qoderStart.inputs.qoderPaidCredits, "on");
      await dialog
        .getByRole("button", {
          name: locale === "zh-CN" ? "取消授权" : "Cancel authorization",
          exact: true,
        })
        .click();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      for (const id of ["gemini", "grok", "bigmodel", "zai", "qoder", "qoder-cn"]) {
        await page.getByTestId("oauth-channel-" + id).click();
        dialog = page.getByRole("dialog");
        await dialog.getByLabel(methodLabel, { exact: true }).click();
        const labels = await page.getByRole("option").allTextContents();
        assert.equal(new Set(labels).size, labels.length, id);
        if (id === "grok") assert.match(labels[2], /CPA/);
        if (id === "qoder-cn") {
          assert.match(labels[1], /PAT/);
          assert.match(labels[2], /VPC/);
          assert.match(labels[3], locale === "zh-CN" ? /专属域/ : /dedicated/i);
        }
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
      }
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
    },
  );
