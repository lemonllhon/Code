import assert from "node:assert/strict";

export async function runRuntimeEnvironmentScopeCases({
  t,
  page,
  load,
  calls,
  configure,
  invoke,
  state,
}) {
  for (const width of [1280, 390]) {
    for (const english of [false, true]) {
      await t.test(
        `snapshot errors retain known capabilities and refresh recovery at ${width}px ${english ? "English" : "中文"}`,
        async () => {
          await page.setViewportSize({ width, height: 900 });
          await load(
            `?snapshot-error${english ? "&english" : ""}${width === 390 ? "&remote" : ""}`,
          );
          await page
            .getByText("Invalid runtime environment public contract", { exact: true })
            .waitFor();
          assert.equal(await page.getByTestId("runtime-environment-capability").count(), 0);
          assert.equal(await page.getByTestId("runtime-environment-status").count(), 0);
          assert.equal(await page.getByTestId("runtime-environment-upgrade").isDisabled(), false);
          assert.equal(
            (await calls()).some(({ method }) =>
              ["prepare", "startService", "send", "createSession"].includes(method),
            ),
            false,
          );
          await configure({ failSnapshot: false });
          await page
            .getByRole("button", {
              name: english ? "Refresh environment" : "刷新环境",
              exact: true,
            })
            .click();
          await state(english ? "Environment ready" : "环境已就绪");
          await page
            .getByText("Invalid runtime environment public contract", { exact: true })
            .waitFor({ state: "hidden" });
          const before = await page.getByTestId("runtime-environment-revision").innerText();
          await configure({ failSnapshot: true });
          await page
            .getByRole("button", {
              name: english ? "Refresh environment" : "刷新环境",
              exact: true,
            })
            .click();
          await page
            .getByText("Invalid runtime environment public contract", { exact: true })
            .waitFor();
          assert.equal(await page.getByTestId("runtime-environment-revision").innerText(), before);
          assert.equal(await page.getByTestId("runtime-environment-capability").count(), 0);
        },
      );
    }
  }
  await t.test(
    "capability errors retain valid snapshots without claiming an unsupported Host",
    async () => {
      await load("?capabilities-error");
      await state("环境已就绪");
      await page.getByText("fixture-capabilities-unavailable", { exact: true }).waitFor();
      assert.equal(await page.getByTestId("runtime-environment-capability").count(), 0);
      assert.equal(await page.getByTestId("runtime-environment-upgrade").isDisabled(), true);
      await configure({ failCapabilities: false });
      await page.getByRole("button", { name: "刷新环境", exact: true }).click();
      await page.getByTestId("runtime-environment-pending").waitFor({ state: "hidden" });
      assert.equal(await page.getByTestId("runtime-environment-upgrade").isDisabled(), false);
      await configure({ failCapabilities: true });
      await page.getByRole("button", { name: "刷新环境", exact: true }).click();
      await page.getByText("fixture-capabilities-unavailable", { exact: true }).waitFor();
      assert.equal(await page.getByTestId("runtime-environment-upgrade").isDisabled(), true);
      assert.equal(await page.getByTestId("runtime-environment-status").count(), 1);
    },
  );
  await t.test(
    "upgrade needs a bound environment and preserves its version on an initial read failure",
    async () => {
      await load("?legacy");
      assert.equal(await page.getByTestId("runtime-environment-upgrade").count(), 0);
      await load("?snapshot-error");
      await page.getByTestId("runtime-environment-upgrade").click();
      const request = (await calls()).find(({ method }) => method === "prepare");
      assert.equal(request.params.expectedRevision, 2);
      assert.equal(request.params.expectedManifestDigest, "manifest-2");
      assert.equal(request.params.environmentId, "a".repeat(32));
    },
  );
  await t.test("a delayed refresh cannot supersede a newer capability failure", async () => {
    await load("?remote");
    const refresh = page.getByRole("button", { name: "刷新环境", exact: true });
    await configure({ holdSnapshot: true });
    await refresh.click();
    await page.waitForFunction(() => !globalThis.__runtimeFixture.holdSnapshot);
    await configure({ failCapabilities: true });
    await refresh.click();
    const failure = page.getByText("fixture-capabilities-unavailable", { exact: true });
    await failure.waitFor();
    await invoke("releaseSnapshot");
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal(await page.getByTestId("runtime-environment-upgrade").isDisabled(), true);
    assert.equal(await failure.isVisible(), true);
    await configure({ failCapabilities: false });
    await refresh.click();
    await failure.waitFor({ state: "hidden" });
    await page.getByTestId("runtime-environment-pending").waitFor({ state: "hidden" });
    assert.equal(await page.getByTestId("runtime-environment-upgrade").isEnabled(), true);
  });
  await t.test("a read failure after a successful upgrade only offers refresh", async () => {
    await load();
    await page.getByTestId("runtime-environment-upgrade").click();
    await page.getByTestId("runtime-environment-revision").filter({ hasText: "3" }).waitFor();
    await configure({ failSnapshot: true });
    await page.getByRole("button", { name: "刷新环境", exact: true }).click();
    await page.getByText("Invalid runtime environment public contract", { exact: true }).waitFor();
    assert.equal(await page.getByTestId("runtime-environment-retry").count(), 0);
    assert.equal((await calls()).filter(({ method }) => method === "prepare").length, 1);
  });
  await t.test(
    "late capabilities after disconnect cannot restore old attachment authorization",
    async () => {
      await load("?remote");
      await configure({ holdCapabilities: true });
      await page.getByRole("button", { name: "刷新环境", exact: true }).click();
      await invoke("setConnected", false);
      await page.getByText("等待目标远程 Host 连接；不会改用本机服务。").waitFor();
      await invoke("releaseCapabilities");
      assert.equal(await page.getByTestId("runtime-environment-upgrade").isDisabled(), true);
      await invoke("setConnected", true);
      await page.getByTestId("runtime-environment-pending").waitFor({ state: "hidden" });
      assert.equal(await page.getByTestId("runtime-environment-upgrade").isDisabled(), false);
    },
  );
  for (const remote of [false, true]) {
    for (const width of [1280, 390]) {
      await t.test(
        `subdirectory environment reads and remount retry keep ${remote ? "remote" : "local"} execution scope at ${width}px`,
        async () => {
          await page.setViewportSize({ width, height: 900 });
          await load(`?subdirectory${remote ? "&remote" : ""}`);
          await state("环境已就绪");
          const binding = await page.evaluate(() => globalThis.__runtimeFixture.bindingFacts());
          assert.notEqual(binding.workspacePath, binding.checkoutPath);
          await page.getByRole("button", { name: "刷新环境", exact: true }).click();
          await page.getByTestId("runtime-environment-pending").waitFor({ state: "hidden" });
          const reads = (await calls()).filter(({ method }) =>
            ["snapshot", "getCapabilities"].includes(method),
          );
          assert.ok(reads.length >= 4);
          assert.ok(reads.every(({ params }) => params.workspacePath === binding.workspacePath));
          assert.ok(
            reads.every(
              ({ params }) => params.workspaceIdentity === (remote ? "remote-a" : undefined),
            ),
          );
          await configure({ failPrepare: true });
          await page.getByTestId("runtime-environment-upgrade").click();
          await state("环境准备失败");
          await invoke("remountDetails");
          await page.getByTestId("runtime-environment-pending").waitFor({ state: "hidden" });
          await configure({ failPrepare: false });
          await page.getByTestId("runtime-environment-retry").click();
          await state("环境已就绪");
          const requests = (await calls()).filter(({ method }) => method === "prepare");
          assert.equal(requests.length, 2);
          assert.deepEqual(requests[1].params, requests[0].params);
          assert.equal(requests[0].params.workspacePath, binding.workspacePath);
          assert.equal(requests[0].params.workspaceIdentity, remote ? "remote-a" : undefined);
          const row = page.locator('[data-service-id="dev:web"]');
          await row.getByRole("button", { name: "启动", exact: true }).click();
          await row.getByTestId("runtime-service-state").filter({ hasText: "运行中" }).waitFor();
          await row.getByRole("button", { name: "停止", exact: true }).click();
          await row.getByTestId("runtime-service-state").filter({ hasText: "已停止" }).waitFor();
          await page.getByTestId("runtime-environment-scan").click();
          await page.getByText("fixture budget reached").waitFor();
          const actions = (await calls()).filter(({ method }) =>
            ["startService", "stopService", "resourceSummary"].includes(method),
          );
          assert.equal(actions.length, 3);
          assert.ok(actions.every(({ params }) => params.workspacePath === binding.workspacePath));
          assert.ok(
            actions.every(
              ({ params }) => params.workspaceIdentity === (remote ? "remote-a" : undefined),
            ),
          );
        },
      );
    }
  }
}
