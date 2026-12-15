import assert from "node:assert/strict";

export async function runLspMavenMissingCases({
  open,
  tab,
  row,
  button,
  confirm,
  checkWidth,
  lastDependency,
}) {
  for (const english of [false, true]) {
    const panel = await open("ready&mavenMissing", english);
    await tab(panel, "optional").click();
    const java = row(panel, "jdtls");
    const notice = java.getByTestId("lsp-maven-missing-notice");
    await notice.waitFor();
    assert.match(
      await notice.innerText(),
      english ? /Local Maven dependencies are missing/ : /缺少本地 Maven 依赖缓存/,
    );
    const observability = java.getByTestId("lsp-maven-observability");
    await observability.waitFor();
    assert.match(
      await observability.innerText(),
      english ? /Synthetic source-only index/ : /合成离线源码索引/,
    );
    assert.match(await observability.innerText(), /\/fixture\/m2\/repository/);
    assert.match(await observability.innerText(), /org\.slf4j:slf4j-api/);
    await checkWidth(panel);

    await tab(panel, "runtime").click();
    const runtimeNotice = panel.getByTestId("lsp-runtime-maven-missing");
    await runtimeNotice.waitFor();
    await checkWidth(panel);

    await tab(panel, "optional").click();
    const enableLabel = english ? "Enable dependency fetch" : "开启依赖获取";
    await button(notice, enableLabel).click();
    await confirm(panel, english ? "Enable" : "开启");
    assert.deepEqual(await lastDependency(panel), {
      workspacePath: "/fixture/file-project",
      root: "/fixture/canonical-workspace",
      kind: "autoFetchDependencies",
      value: true,
      confirmed: true,
    });
    await notice.waitFor({ state: "detached" });

    // Advance fixture states checking -> fetching -> failed -> retry -> ready
    const refresh = button(panel, english ? "Refresh" : "刷新");
    await refresh.click();
    await refresh.click();
    await notice.waitFor();
    await button(notice, english ? "Retry fetch" : "重试获取").click();
    await notice.waitFor({ state: "detached" });
    assert.match(await observability.innerText(), english ? /Native m2e index/ : /原生 m2e 索引/);
    await tab(panel, "runtime").click();
    await panel
      .getByRole("status")
      .filter({ hasText: english ? /Dependencies ready/ : /项目依赖已就绪/ })
      .waitFor();
    assert.equal(await panel.getByTestId("lsp-runtime-maven-missing").count(), 0);
    await checkWidth(panel);
  }

  // Hot-reload E2E: external Maven completion & config revocation update Settings without Refresh click.
  const hotPanel = await open("ready&mavenMissing&autoFetchFetching", false);
  await tab(hotPanel, "optional").click();
  const hotJava = row(hotPanel, "jdtls");
  const hotObs = hotJava.getByTestId("lsp-maven-observability");
  await hotObs.waitFor();
  assert.match(await hotObs.innerText(), /合成离线源码索引/);
  await hotPanel.page().evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("push-lsp-primary-status", {
        detail: {
          dependencyStatus: "ready",
          configRevision: "rev-maven-ready",
          mavenMissing: false,
        },
      }),
    );
  });
  await hotObs.getByText(/原生 m2e 索引/).waitFor();
  assert.equal(
    await hotPanel.page().evaluate(() => Number(document.body.dataset.lspUpdates ?? 0)),
    0,
  );

  // External config.json revocation flips authorization state live with zero manual Refresh.
  await hotPanel.page().evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("push-lsp-primary-status", {
        detail: {
          configRevision: "rev-ext-untrusted",
          trusted: false,
        },
      }),
    );
  });
  await hotJava.getByText("未授权", { exact: true }).waitFor();
  assert.equal(
    await hotPanel.page().evaluate(() => Number(document.body.dataset.lspUpdates ?? 0)),
    0,
  );
}
