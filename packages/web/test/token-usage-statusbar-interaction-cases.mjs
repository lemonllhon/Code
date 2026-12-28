import assert from "node:assert/strict";

export async function verifyCompactFooter(bar, page) {
  const geometry = await bar.evaluate((element) => {
    const shell = element.closest('[data-composer-statusbar-slot="inside"]').parentElement;
    return {
      height: element.getBoundingClientRect().height,
      bottomGap: shell.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom,
      border: getComputedStyle(element).borderTopWidth,
      background: getComputedStyle(element).backgroundColor,
      shadow: getComputedStyle(element).boxShadow,
    };
  });
  assert.ok(geometry.height <= 28, JSON.stringify(geometry));
  assert.ok(geometry.bottomGap <= 9, JSON.stringify(geometry));
  assert.equal(geometry.border, "0px");
  assert.equal(geometry.background, "rgba(0, 0, 0, 0)");
  assert.equal(geometry.shadow, "none");
  if (page) await verifyStatusBarHeightStability(page, bar, "inside");
}

export async function verifyStatusBarPlacement(composer, position) {
  const geometry = await composer.evaluate((element) => {
    const slot = element.querySelector("[data-composer-statusbar-slot]");
    const toolbar = element.querySelector("[data-composer-leading-actions]").parentElement;
    const shell = toolbar.parentElement;
    return {
      inside: shell.contains(slot),
      shell: shell.getBoundingClientRect().toJSON(),
      toolbar: toolbar.getBoundingClientRect().toJSON(),
      editor: element
        .querySelector('[data-testid="v4-composer-input"]')
        .getBoundingClientRect()
        .toJSON(),
      slot: slot.getBoundingClientRect().toJSON(),
    };
  });
  assert.equal(geometry.inside, position === "inside", JSON.stringify(geometry));
  if (position === "below") assert.ok(geometry.slot.top >= geometry.shell.bottom - 1);
  if (position === "inside") assert.ok(geometry.slot.top >= geometry.toolbar.bottom - 1);
  if (position === "above") {
    assert.ok(geometry.slot.bottom <= geometry.shell.top + 1, JSON.stringify(geometry));
  }
}

export async function verifyNewConversationStatusBar(page, composer, bar) {
  for (const scenario of ["empty", "draft"]) {
    await page.evaluate((name) => globalThis.__tokenFixture.scenario(name), scenario);
    await bar.waitFor({ state: "detached" });
    assert.ok(await composer.getByTestId("v4-composer-input").isVisible());
    assert.equal(await composer.locator("[data-composer-statusbar-slot]").isVisible(), false);
  }
  await page.evaluate(() => globalThis.__tokenFixture.scenario("first-request"));
  await bar.waitFor();
  assert.match(await bar.innerText(), /会话/);
  await verifyStatusBarPlacement(composer, "above");
  await verifyStatusBarHeightStability(page, bar, "above");
  await page.evaluate(() => globalThis.__tokenFixture.scenario("average"));
}

export async function verifyStatusBarHeightStability(page, bar, placement) {
  const measure = () =>
    bar.evaluate((element) => {
      const contextButton = element.querySelector(".token-usage-context button");
      const sessionButton = element.querySelector('[data-testid="token-usage-session"]');
      const speedButton = element.querySelector('[data-testid="token-usage-speed"]');
      return {
        barHeight: element.getBoundingClientRect().height,
        contextHeight: contextButton ? contextButton.getBoundingClientRect().height : null,
        sessionHeight: sessionButton ? sessionButton.getBoundingClientRect().height : null,
        hasSpeed: Boolean(speedButton),
        speedText: speedButton ? speedButton.textContent?.trim() : null,
      };
    });

  await page.evaluate(() => globalThis.__tokenFixture.scenario("average"));
  await bar.waitFor();
  const populated = await measure();

  await page.evaluate(() => globalThis.__tokenFixture.scenario("empty-ring-gap"));
  await bar.getByTestId("session-output-speed-pending").waitFor();
  const emptyRingGap = await measure();

  assert.equal(emptyRingGap.hasSpeed, true, JSON.stringify({ placement, emptyRingGap }));
  assert.ok(
    emptyRingGap.contextHeight !== null && emptyRingGap.sessionHeight !== null,
    JSON.stringify({ placement, emptyRingGap }),
  );
  assert.ok(
    Math.abs(emptyRingGap.contextHeight - emptyRingGap.sessionHeight) <= 1,
    JSON.stringify({ placement, populated, emptyRingGap }),
  );
  assert.ok(
    Math.abs(emptyRingGap.barHeight - populated.barHeight) <= 1,
    JSON.stringify({ placement, populated, emptyRingGap }),
  );
  if (placement === "inside") {
    assert.ok(emptyRingGap.barHeight <= 28, JSON.stringify({ placement, emptyRingGap }));
  }
  await page.evaluate(() => globalThis.__tokenFixture.scenario("average"));
}

export async function verifyTokenUsageInteractions(page, composer, bar) {
  const sessionMetric = bar.getByTestId("token-usage-session");
  const detail = page.getByTestId("token-usage-detail-session");
  const editor = composer.getByTestId("v4-composer-input");
  await editor.focus();
  await sessionMetric.hover();
  await detail.waitFor();
  assert.ok(await editor.evaluate((element) => element === document.activeElement));
  await detail.hover();
  // 等待超过跨越浮层间隙的关闭延迟，确认面板本身也属于悬停区域。
  await page.waitForTimeout(180);
  assert.ok(await detail.isVisible());
  await page.mouse.move(5, 5);
  await detail.waitFor({ state: "hidden" });
  assert.ok(await editor.evaluate((element) => element === document.activeElement));
  await sessionMetric.hover();
  await detail.waitFor();
  await bar.getByTestId("token-usage-cache").hover();
  const hoverCache = page.getByTestId("token-usage-detail-cache");
  await hoverCache.waitFor();
  await detail.waitFor({ state: "hidden" });
  await hoverCache.hover();
  await page.waitForTimeout(180);
  assert.ok(await hoverCache.isVisible());
  await page.mouse.move(5, 5);
  await hoverCache.waitFor({ state: "hidden" });
  await sessionMetric.click();
  await detail.waitFor();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(180);
  assert.ok(await detail.isVisible());
  await sessionMetric.click();
  await detail.waitFor({ state: "hidden" });
  await page.mouse.move(5, 5);
  await sessionMetric.focus();
  await page.keyboard.press("Enter");
  await detail.waitFor();
  assert.match(await detail.innerText(), /420,000/);
  assert.match(await detail.innerText(), /50,000/);
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("data-testid") === "token-usage-session",
  );
  const childSample = page.getByTestId("subagents-sample");
  await childSample.getByTestId("token-usage-subagents").click();
  const childDetail = page.getByTestId("token-usage-detail-subagents");
  await childDetail.waitFor();
  assert.match(await childDetail.innerText(), /部分子代理用量暂不可用/);
  assert.match(await childDetail.innerText(), /≥320/);
  await page.keyboard.press("Escape");
  await childDetail.waitFor({ state: "hidden" });
  const cache = bar.getByTestId("token-usage-cache");
  const cacheDetail = page.getByTestId("token-usage-detail-cache");
  await page.evaluate(() => globalThis.__tokenFixture.cacheUsage(0));
  await cache.click();
  await cacheDetail.waitFor();
  assert.match(await cacheDetail.innerText(), /—/);
  assert.match(await cacheDetail.innerText(), /未上报|unreported/);
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    const metric = {
      reportedRequests: 1,
      unreportedRequests: 0,
      legacyUnknownRequests: 0,
      legacyBaselineUnknown: false,
    };
    globalThis.__tokenFixture.cacheUsage(0, { read: metric, write: metric });
  });
  await cache.click();
  await cacheDetail.waitFor();
  assert.match(await cacheDetail.innerText(), /缓存写入\s*0/);
  await page.keyboard.press("Escape");
}

export async function verifyStatusBarAndSelectorQuotas(page, port) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => localStorage.removeItem("fixture-token-settings"));
  await page.goto(
    `http://127.0.0.1:${port}/test/fixtures/token-usage-statusbar.html?quotaFixture=1`,
  );
  const composer = page.getByTestId("production-composer");
  const bar = composer.getByTestId("token-usage-statusbar");
  const quotaPill = bar.getByTestId("token-usage-quota");
  await quotaPill.waitFor();
  assert.match(await quotaPill.innerText(), /5h\s*97%\s*·\s*2/);
  await verifyCompactFooter(bar);

  // 鼠标悬停展示明细且不抢输入框焦点；点击固定并支持手动刷新。
  const editor = composer.getByTestId("v4-composer-input");
  await editor.focus();
  await quotaPill.hover();
  const detail = page.getByTestId("token-usage-detail-quota");
  await detail.waitFor();
  assert.ok(await editor.evaluate((el) => el === document.activeElement));
  assert.match(await detail.innerText(), /Primary Codex/);
  assert.match(await detail.innerText(), /Backup Codex/);
  // 周期同名时仍可区分不同额度池；只供展示的耗尽窗口保留 0% 和重置时间。
  const quotaText = await detail.innerText();
  assert.match(quotaText, /Standard · 5 hours\s*97%/);
  assert.match(
    quotaText,
    /ExtendedModelFamilyWithALongUnbrokenIdentifier · 5 hours\s*0%\s*(?:Resets in 3h|3h 后重置)/,
  );
  assert.match(quotaText, /7 days\s*72%/);
  assert.equal(quotaText.match(/Mini pool/g)?.length, 1);
  const longPool = detail.getByText(/ExtendedModelFamily/);
  assert.ok(await longPool.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await quotaPill.click();
  await detail.getByTestId("token-usage-quota-refresh").click();
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="token-usage-quota"]')?.textContent?.includes("95%"),
  );
  await page.keyboard.press("Escape");
  await detail.waitFor({ state: "hidden" });

  // 打开模型选择器：一级行被动展示已缓存的 Codex 额度，且未对 DeepSeek 发起请求。
  await composer.getByTestId("chat-model-select-trigger").click();
  await page.getByTestId("model-select-group-quota-codex").waitFor();
  assert.match(await page.getByTestId("model-select-group-quota-codex").innerText(), /5h\s*95%/);
  assert.equal(await page.evaluate(() => globalThis.__quotaReads.api.deepseek ?? 0), 0);

  // 悬停 Codex 子菜单：显示顶部额度头与 codex-mini 模型级微标。
  await page.locator('[data-model-provider-key="registry-provider:codex"]').hover();
  await page.getByTestId("model-select-quota-header-codex").waitFor();
  await page.getByTestId("model-select-item-quota-codex-codex-mini").waitFor();
  assert.match(
    await page.getByTestId("model-select-item-quota-codex-codex-mini").innerText(),
    /12%/,
  );

  // 切换至 DeepSeek 子菜单：仅按需拉取 DeepSeek（1 次）并更新顶部摘要与一级行缓存微标。
  const deepseekGroup = page.locator('[data-model-provider-key="registry-provider:deepseek"]');
  await deepseekGroup.click();
  await deepseekGroup.press("ArrowRight");
  await page.getByTestId("model-select-quota-header-deepseek").waitFor();
  assert.match(await page.getByTestId("model-select-quota-header-deepseek").innerText(), /¥43\.5/);
  assert.equal(await page.evaluate(() => globalThis.__quotaReads.api.deepseek), 1);
  assert.match(await page.getByTestId("model-select-group-quota-deepseek").innerText(), /¥43\.5/);

  // 切换至不支持余额接口的 OpenAI：不显示额度头。
  const openaiGroup = page.locator('[data-model-provider-key="registry-provider:openai"]');
  await openaiGroup.click();
  await openaiGroup.press("ArrowRight");
  await page.waitForTimeout(120);
  assert.equal(await page.getByTestId("model-select-quota-header-openai").count(), 0);
  await page.keyboard.press("Escape");

  // 设置页关闭「供应商额度」开关后状态栏立即隐藏额度胶囊。
  await page.getByRole("button", { name: "Settings view", exact: true }).click();
  await page.getByTestId("token-usage-statusbar-toggle-quota").click();
  await page.getByRole("button", { name: "Conversation view", exact: true }).click();
  await page.waitForFunction(
    () =>
      !document.querySelector(
        '[data-testid="production-composer"] [data-testid="token-usage-quota"]',
      ),
  );
}
