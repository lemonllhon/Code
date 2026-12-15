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
    await tab(panel, "runtime").click();
    await panel
      .getByRole("status")
      .filter({ hasText: english ? /Dependencies ready/ : /项目依赖已就绪/ })
      .waitFor();
    assert.equal(await panel.getByTestId("lsp-runtime-maven-missing").count(), 0);
    await checkWidth(panel);
  }
}
