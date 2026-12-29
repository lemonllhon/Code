import assert from "node:assert/strict";

export async function assertNarrowExecutionPriorityPopover(page) {
  await page.getByTestId("configuration-project").click();
  await page.getByRole("option", { name: "Project One", exact: true }).click();
  await page.getByTestId("configuration-tab-execution").click();
  const trigger = page.getByTestId("configuration-execution");
  const popover = page.getByTestId("execution-preference-popover");
  const rules = popover.getByRole("group", { name: "执行方式规则" });
  const inherit = rules.getByRole("button", { name: "继承全局", exact: true });
  const custom = rules.getByRole("button", { name: "自定义优先级", exact: true });
  assert.equal(await popover.count(), 0);
  assert.equal(await trigger.getAttribute("title"), "继承全局 · 源目录 → 独立工作树 → 工作集");
  assert.match(await trigger.innerText(), /继承全局/);
  await trigger.click();
  assert.equal(await rules.getByRole("button", { pressed: true }).count(), 1);
  assert.equal(await inherit.getAttribute("aria-pressed"), "true");
  assert.equal(await rules.getByRole("button").count(), 3);
  assert.equal(await popover.getByText("全局优先顺序", { exact: true }).count(), 1);
  assert.equal(await popover.getByTestId("execution-priority-list").count(), 0);
  assert.equal(await popover.getByRole("combobox").count(), 0);
  await custom.press("Space");
  const up = popover.getByRole("button", { name: "上移工作集", exact: true });
  await up.press("Enter");
  await page.waitForFunction(
    () =>
      window.__sessionConfiguration.settings.local.projectExecutionPreferences["/fixture/repo"]
        .executionPreference?.order?.[1] === "executionSet",
  );
  assert.equal(await trigger.getAttribute("title"), "自定义优先级 · 源目录 → 工作集 → 独立工作树");
  assert.equal(await custom.getAttribute("aria-pressed"), "true");
  assert.equal(await popover.getByRole("combobox").count(), 0);
  const bounds = await popover.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
  await inherit.press("Space");
  await popover.getByText("全局优先顺序", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await popover.waitFor({ state: "hidden" });
  assert.equal(await trigger.getAttribute("title"), "继承全局 · 源目录 → 独立工作树 → 工作集");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

export async function assertModelDefaultSpeed(page, english) {
  const speed = page.getByTestId("configuration-speed");
  const label = english ? "Default" : "默认";
  assert.equal(await speed.innerText(), label);
  await speed.click();
  await page.getByRole("option", { name: label, exact: true }).waitFor();
  assert.equal(await page.getByRole("option").count(), 1);
  await page.keyboard.press("Escape");
  await page.locator('[data-slot="select-content"]').waitFor({ state: "detached" });
}

export async function runSessionConfigurationProjectCases({ t, page, load, probe, choose }) {
  await t.test(
    "global and project settings independently save OAuth compatibility speeds",
    async () => {
      await load();
      const speed = page.getByTestId("configuration-speed");
      await choose("provider", "OAuth Provider · OAuth");
      await choose("model", "oauth-compatibility-model");
      assert.equal(await speed.innerText(), "默认");
      await choose("speed", "快速");
      await choose("project", "Project One");
      assert.equal(await speed.innerText(), "快速");
      await choose("speed", "默认");
      await choose("speed", "快速");
      await choose("project", "默认配置");
      await choose("speed", "默认");

      const { defaultSessionModelSelection, projectExecutionPreferences } = await page.evaluate(
        () => window.__sessionConfiguration.settings.local,
      );
      assert.equal(defaultSessionModelSelection.options.speed, "default");
      assert.equal(
        projectExecutionPreferences["/fixture/repo"].defaultSessionModelSelection.options.speed,
        "fast",
      );
    },
  );
  await t.test("automatic defaults and inherited projects can select a catalog speed", async () => {
    await load();
    const speed = page.getByTestId("configuration-speed");
    assert.match(await speed.innerText(), /快速/);
    assert.equal(await page.evaluate(() => window.__sessionConfiguration.calls.length), 0);
    await choose("project", "Project One");
    assert.match(await speed.innerText(), /快速/);
    await choose("speed", "标准");
    const project = await page.evaluate(() => window.__sessionConfiguration.settings.local);
    assert.equal(project.defaultSessionModelSelection, undefined);
    assert.equal(
      project.projectExecutionPreferences["/fixture/repo"].defaultSessionModelSelection.options
        .speed,
      "standard",
    );
    await choose("provider", "API Provider · API");
    await choose("model", "basic-model");
    await assertModelDefaultSpeed(page, false);
    assert.equal(
      await page.evaluate(
        () =>
          window.__sessionConfiguration.settings.local.projectExecutionPreferences["/fixture/repo"]
            .defaultSessionModelSelection.options.speed,
      ),
      undefined,
    );
    await choose("project", "默认配置");
    await choose("speed", "标准");
    const savedGlobal = await page.evaluate(
      () => window.__sessionConfiguration.settings.local.defaultSessionModelSelection,
    );
    assert.equal(savedGlobal.options.speed, "standard");
    assert.equal(savedGlobal.modelId, "oauth-model");
  });
  await t.test(
    "real project switches isolate new defaults, text, manual choices and existing sessions",
    async () => {
      await load();
      await page.evaluate(() => {
        const fixture = window.__sessionConfiguration;
        fixture.settings.local.projectExecutionPreferences["/fixture/repo"] = {
          defaultSessionModelSelection: {
            providerId: "api-provider",
            modelId: "api-model",
            options: { reasoningLevel: "low", speed: "standard" },
          },
          defaultSessionApprovalMode: "build",
        };
        fixture.settings.local.projectExecutionPreferences["/fixture/other"] = {
          defaultSessionModelSelection: {
            providerId: "host-fallback",
            modelId: "fallback-model",
            options: { reasoningLevel: "high", speed: "fast" },
          },
          defaultSessionApprovalMode: "edit",
        };
        fixture.notifySettings();
      });
      await page.getByTestId("show-probe").click();
      await page.waitForFunction(
        () =>
          JSON.parse(document.querySelector('[data-testid="draft-probe"]').textContent).submission
            ?.modelSelection.providerId === "api-provider",
      );
      assert.deepEqual((await probe()).submission, {
        mode: "build",
        planEnabled: false,
        modelSelection: {
          providerId: "api-provider",
          modelId: "api-model",
          options: { reasoningLevel: "low", speed: "standard" },
        },
      });
      await page.evaluate(() => {
        window.__sessionConfiguration.typeDraft("Project A text");
        window.__sessionConfiguration.switchProject("/fixture/other");
      });
      await page.waitForFunction(
        () =>
          JSON.parse(document.querySelector('[data-testid="draft-probe"]').textContent).submission
            ?.modelSelection.providerId === "host-fallback",
      );
      assert.equal((await probe()).submission.mode, "edit");
      assert.equal((await probe()).composer.text, "");
      await page.evaluate(() => {
        window.__sessionConfiguration.selectManual("low");
        window.__sessionConfiguration.switchProject("/fixture/repo");
      });
      await page.waitForFunction(
        () =>
          JSON.parse(document.querySelector('[data-testid="draft-probe"]').textContent).submission
            ?.modelSelection.providerId === "api-provider",
      );
      assert.equal((await probe()).composer.text, "Project A text");
      await page.evaluate(() => window.__sessionConfiguration.switchProject("/fixture/other"));
      await page.waitForFunction(
        () =>
          JSON.parse(document.querySelector('[data-testid="draft-probe"]').textContent).scope
            .workspacePath === "/fixture/other",
      );
      assert.equal((await probe()).draft.thought, "low");
      await page.evaluate(() => window.__sessionConfiguration.existing());
      await page.waitForFunction(
        () =>
          JSON.parse(document.querySelector('[data-testid="draft-probe"]').textContent).scope
            .sessionId === "existing",
      );
      const existing = (await probe()).draft;
      const revision = (await probe()).catalogRevision;
      await page.evaluate(() => {
        window.__sessionConfiguration.settings.local.projectExecutionPreferences[
          "/fixture/other"
        ].defaultSessionApprovalMode = "yolo";
        window.__sessionConfiguration.notifySettings();
        window.__sessionConfiguration.removeProvider();
      });
      await page.waitForFunction(
        (revision) =>
          JSON.parse(document.querySelector('[data-testid="draft-probe"]').textContent)
            .catalogRevision > revision,
        revision,
      );
      assert.deepEqual((await probe()).draft, existing);
      await page.evaluate(() => window.__sessionConfiguration.switchProject("/fixture/repo"));
      await page.waitForFunction(
        () =>
          JSON.parse(document.querySelector('[data-testid="draft-probe"]').textContent).scope
            .workspacePath === "/fixture/repo",
      );
      assert.equal((await probe()).composer.text, "Project A text");
    },
  );
  await t.test(
    "cold Host settings cannot upgrade restored drafts before their project defaults arrive",
    async () => {
      await load();
      await page.getByTestId("show-probe").click();
      await page.evaluate(() => {
        window.__sessionConfiguration.holdRemoteRead();
        window.__sessionConfiguration.switchProject("/fixture/repo", "remote-a");
      });
      await page.waitForFunction(() =>
        window.__sessionConfiguration.pendingReads.has("remote-cold"),
      );
      const pending = await probe();
      assert.equal(pending.scope.workspaceIdentity, "remote-a");
      assert.equal(pending.draft.thought, "low");
      assert.equal(pending.draft.modelSelection.options.speed, "standard");
      await page.evaluate(() => {
        window.__sessionConfiguration.typeDraft("Typed during settings read");
        window.__sessionConfiguration.heldReads.delete("remote-cold");
        window.__sessionConfiguration.releaseReads.get("remote-cold")();
      });
      await page.waitForFunction(
        () => !window.__sessionConfiguration.pendingReads.has("remote-cold"),
      );
      assert.equal((await probe()).draft.thought, "low");
      assert.equal((await probe()).composer.text, "Typed during settings read");
      await page.evaluate(() => window.__sessionConfiguration.switchProject("/fixture/repo"));
      await page.waitForFunction(
        () =>
          !JSON.parse(document.querySelector('[data-testid="draft-probe"]').textContent).scope
            .workspaceIdentity,
      );
      assert.equal((await probe()).composer.text, "");
    },
  );
  await t.test(
    "deleted automatic defaults use the recent supplier without an explicit settings default",
    async () => {
      await load();
      await page.getByTestId("show-probe").click();
      await page.waitForFunction(
        () =>
          JSON.parse(document.querySelector('[data-testid="draft-probe"]').textContent).submission
            ?.modelSelection.providerId === "oauth-provider",
      );
      await page.evaluate(() => {
        window.__sessionConfiguration.seedRecent();
        window.__sessionConfiguration.removeDefault();
      });
      await page.waitForFunction(
        () =>
          JSON.parse(document.querySelector('[data-testid="draft-probe"]').textContent).submission
            ?.modelSelection.providerId === "api-provider",
      );
      assert.equal((await probe()).submission.modelSelection.modelId, "api-model");
      assert.equal(
        await page.evaluate(
          () => window.__sessionConfiguration.settings.local.defaultSessionModelSelection,
        ),
        undefined,
      );
    },
  );

  await t.test(
    "manual selection before the first settings response survives initialization",
    async () => {
      await load();
      await page.getByTestId("show-probe").click();
      await page.evaluate(() => {
        window.__sessionConfiguration.holdRemoteRead(false);
        window.__sessionConfiguration.switchProject("/fixture/repo", "remote-a");
      });
      await page.waitForFunction(() =>
        window.__sessionConfiguration.pendingReads.has("remote-cold"),
      );
      await page.waitForFunction(
        () =>
          JSON.parse(document.querySelector('[data-testid="draft-probe"]').textContent)
            .catalogRevision !== undefined,
      );
      await page.evaluate(() => {
        const fixture = window.__sessionConfiguration;
        fixture.selectModelManually("oauth-provider", "oauth-model");
        fixture.typeDraft("Manual model during initialization");
        fixture.heldReads.delete("remote-cold");
        fixture.releaseReads.get("remote-cold")();
      });
      await page.waitForFunction(
        () =>
          JSON.parse(document.querySelector('[data-testid="draft-probe"]').textContent).submission
            ?.mode === "edit",
      );
      assert.equal((await probe()).submission.modelSelection.providerId, "oauth-provider");
      assert.equal((await probe()).draft.thought, "high");
      assert.equal((await probe()).composer.modelSelectionEdited, true);
    },
  );

  await t.test(
    "late remote settings cannot replace a newly selected local project's defaults",
    async () => {
      await load();
      await page.getByTestId("show-probe").click();
      await page.evaluate(() => {
        const fixture = window.__sessionConfiguration;
        fixture.settings.local.projectExecutionPreferences["/fixture/other"] = {
          defaultSessionModelSelection: {
            providerId: "host-fallback",
            modelId: "fallback-model",
            options: { reasoningLevel: "low", speed: "standard" },
          },
          defaultSessionApprovalMode: "build",
        };
        fixture.notifySettings();
        fixture.holdRemoteRead();
        fixture.switchProject("/fixture/repo", "remote-a");
      });
      await page.waitForFunction(() =>
        window.__sessionConfiguration.pendingReads.has("remote-cold"),
      );
      await page.evaluate(() => window.__sessionConfiguration.switchProject("/fixture/other"));
      await page.waitForFunction(
        () =>
          JSON.parse(document.querySelector('[data-testid="draft-probe"]').textContent).submission
            ?.modelSelection.providerId === "host-fallback",
      );
      const expected = (await probe()).submission;
      await page.evaluate(() => {
        window.__sessionConfiguration.heldReads.delete("remote-cold");
        window.__sessionConfiguration.releaseReads.get("remote-cold")();
      });
      await page.waitForFunction(
        () => !window.__sessionConfiguration.pendingReads.has("remote-cold"),
      );
      assert.equal((await probe()).scope.workspacePath, "/fixture/other");
      assert.deepEqual((await probe()).submission, expected);
    },
  );
}
