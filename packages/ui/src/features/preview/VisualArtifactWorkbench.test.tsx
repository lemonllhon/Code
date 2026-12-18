import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { ARTIFACT_SANDBOX_CSP } from "./model/artifactWorkbenchState.js";
import { VisualArtifactWorkbench } from "./VisualArtifactWorkbench.js";

test("U04 VisualArtifactWorkbench renders strict sandbox iframe, version selector, and annotate toggle", () => {
  const html = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <VisualArtifactWorkbench
        title="landing.html"
        sourcePath="src/landing.html"
        content="<html><body><main><h1>Hero</h1></main></body></html>"
        onSubmitCodeComment={() => {}}
      />
    </LCodeIntlProvider>,
  );

  assert.ok(html.includes('data-testid="visual-artifact-workbench"'));
  assert.ok(html.includes('data-artifact-kind="html"'));
  assert.ok(html.includes('sandbox="allow-scripts"'));
  assert.equal(html.includes("allow-same-origin"), false);
  assert.equal(html.includes("allow-top-navigation"), false);
  assert.ok(html.includes("安全沙箱"));
  assert.ok(html.includes('data-testid="artifact-version-v1"'));
  assert.ok(html.includes('data-testid="artifact-annotate-toggle"'));
  assert.ok(html.includes("点选批注"));
  assert.ok(
    html.includes(ARTIFACT_SANDBOX_CSP.replaceAll("'", "&#x27;")) || html.includes("default-src"),
  );
});
