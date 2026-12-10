import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

async function selectProvider(page, name) {
  const nav = page.locator('[data-model-provider-navigation-scroll="true"]');
  const item = nav.getByText(name, { exact: true }).first();
  if (await item.isVisible()) {
    await item.click();
    return;
  }
  await page.getByRole("combobox", { name: "供应商", exact: true }).click();
  await page.getByRole("option", { name, exact: true }).click();
}

test(
  "RPC Proxy and uncached Proxy keep API quota and routing diagnostics single-shot with zero React #185 on Tooltip Portal",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);

    for (const mode of ["rpcProxy", "hostileProxy"]) {
      for (const width of [1280, 390]) {
        await t.test(
          `${mode} (${width}px) 额度查询、路由诊断与侧栏 Tooltip Portal 稳定无循环`,
          async () => {
            const page = await browser.newPage({ viewport: { width, height: 820 } });
            page.setDefaultTimeout(20_000);
            const errors = [];
            page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
            page.on("console", (message) => {
              if (message.type() === "error") errors.push(message.text());
            });

            try {
              await page.goto(
                `http://127.0.0.1:${port}/test/fixtures/provider-quota-proxy-stability.html?mode=${mode}`,
                { timeout: 60_000 },
              );

              // 1. 默认进入 API 供应商概览 Tab，等待余额卡渲染
              const quotaCard = page.getByTestId("api-provider-quota");
              try {
                await quotaCard.waitFor();
                await quotaCard.getByText("42.5 CNY").waitFor();
              } catch (error) {
                throw new Error(
                  `Quota fixture wait failed (${mode}/${width}): ${error instanceof Error ? error.message : String(error)}\nErrors:\n${errors.join("\n")}`,
                );
              }

              // 静置 350ms，确认不会像修复前那样产生每秒千次 RPC 风暴
              await page.waitForTimeout(350);
              const initialMetrics = await page.evaluate(() => ({
                apiQuotaCalls: window.__quotaProxyFixture.apiQuotaCalls(),
                settingsStable: window.__quotaProxyFixture.providerSettingsIdentityStable(),
                accountStable: window.__quotaProxyFixture.providerAccountIdentityStable(),
              }));
              assert.equal(
                initialMetrics.apiQuotaCalls,
                1,
                `${mode} 下首次进入 API 供应商页 getApiKeyQuotas 应仅调用 1 次，实际 ${initialMetrics.apiQuotaCalls}`,
              );
              if (mode === "rpcProxy") {
                assert.equal(
                  initialMetrics.settingsStable,
                  true,
                  "RPC Proxy 方法与事件引用必须稳定",
                );
                assert.equal(
                  initialMetrics.accountStable,
                  true,
                  "RPC Proxy 方法与事件引用必须稳定",
                );
              }

              // 2. 桌面宽屏悬停多个可排序导航项，触发 ControlHintTooltip -> TooltipPortal -> Portal 挂载
              if (width >= 1280) {
                const navItems = page.locator(
                  '[data-model-provider-navigation-scroll="true"] [data-testid^="model-provider-nav-item"]',
                );
                const count = await navItems.count();
                assert.ok(count >= 3, `应渲染至少 3 个可排序供应商导航项，实际 ${count}`);
                for (let index = 0; index < count; index += 1) {
                  await navItems.nth(index).hover();
                  await page.locator('[data-slot="tooltip-content"]').first().waitFor();
                }
                await page.mouse.move(10, 10);
              }

              // 3. 点击手动刷新只额外增加 1 次 RPC
              await page.getByTestId("api-quota-refresh").click();
              await page.waitForTimeout(250);
              assert.equal(
                await page.evaluate(() => window.__quotaProxyFixture.apiQuotaCalls()),
                2,
                `${mode} 下手动刷新应仅增加 1 次 getApiKeyQuotas 调用`,
              );

              // 4. 切到 OAuth 供应商并打开「诊断」Tab，验证 useProviderRoutingDiagnostics 无死循环
              await selectProvider(page, "Fixture Codex OAuth");
              try {
                await page.getByRole("tab", { name: "诊断", exact: true }).click();
                await page.getByTestId("provider-routing-diagnostics").waitFor();
              } catch (error) {
                const bodyText = await page
                  .locator("body")
                  .innerText()
                  .catch(() => "");
                throw new Error(
                  `Diagnostics tab wait failed (${mode}/${width}): ${error instanceof Error ? error.message : String(error)}\nErrors:\n${errors.join("\n")}\nBody:\n${bodyText.slice(0, 600)}`,
                );
              }
              await page.waitForTimeout(350);
              assert.equal(
                await page.evaluate(() => window.__quotaProxyFixture.routingDiagnosticsCalls()),
                1,
                `${mode} 下打开诊断页 getRoutingDiagnostics 应仅调用 1 次`,
              );
              await page.getByTestId("routing-diagnostics-refresh").click();
              await page.waitForTimeout(250);
              assert.equal(
                await page.evaluate(() => window.__quotaProxyFixture.routingDiagnosticsCalls()),
                2,
                `${mode} 下手动刷新诊断应仅增加 1 次 getRoutingDiagnostics 调用`,
              );

              // 5. 全程未命中 ScopedErrorBoundary，且控制台零错误
              assert.equal(
                await page.getByText("这块界面出了点问题").count(),
                0,
                "不应触发错误边界降级卡",
              );
              assert.deepEqual(errors, []);
            } finally {
              await page.close();
            }
          },
        );
      }
    }
  },
);
