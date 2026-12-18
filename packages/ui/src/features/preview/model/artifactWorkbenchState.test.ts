import assert from "node:assert/strict";
import test from "node:test";
import {
  ARTIFACT_ANCHOR_MESSAGE_TYPE,
  ARTIFACT_SANDBOX_CSP,
  buildSandboxedArtifactSrcDoc,
  formatArtifactAnchorSelection,
  isVisualArtifactPath,
  isVisualArtifactSource,
  parseArtifactAnchorMessage,
  recordArtifactVersion,
  resolveVisualArtifactKind,
} from "./artifactWorkbenchState.js";

test("U04 artifactWorkbenchState detects SVG/HTML sources and builds strict sandboxed srcDoc", () => {
  assert.equal(isVisualArtifactPath("diagram.svg"), true);
  assert.equal(isVisualArtifactPath("landing.html"), true);
  assert.equal(isVisualArtifactPath("widget.HTM"), true);
  assert.equal(isVisualArtifactPath("doc.xhtml"), true);
  assert.equal(isVisualArtifactPath("index.ts"), false);

  assert.equal(isVisualArtifactSource(undefined, "html"), true);
  assert.equal(isVisualArtifactSource(undefined, "svg"), true);
  assert.equal(resolveVisualArtifactKind("hero.svg"), "svg");
  assert.equal(resolveVisualArtifactKind("card.html"), "html");
  assert.equal(resolveVisualArtifactKind(undefined, undefined, "<svg><rect/></svg>"), "svg");

  const htmlDoc = buildSandboxedArtifactSrcDoc({
    content:
      '<html><head><base href="https://evil.example/"><title>Demo</title></head><body><button id="go">Go</button></body></html>',
    kind: "html",
    annotateMode: true,
    nonce: "nonce-123",
  });
  assert.ok(htmlDoc.includes(ARTIFACT_SANDBOX_CSP), "must inject strict default-src 'none' CSP");
  assert.equal(htmlDoc.includes("<base"), false, "must strip <base> tags");
  assert.ok(htmlDoc.includes('data-lcode-annotator="1"'), "must inject annotator in annotateMode");
  assert.ok(htmlDoc.includes('"nonce-123"'), "must embed per-mount nonce");

  const svgDoc = buildSandboxedArtifactSrcDoc({
    content: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>',
    kind: "svg",
    annotateMode: false,
    nonce: "nonce-456",
  });
  assert.ok(svgDoc.includes(ARTIFACT_SANDBOX_CSP));
  assert.equal(svgDoc.includes("data-lcode-annotator"), false);
  assert.ok(svgDoc.includes("<circle"));
});

test("U04 artifactWorkbenchState maintains bounded deduplicated version ring and validates anchor postMessage", () => {
  let history = recordArtifactVersion([], "<div>v1</div>", 3);
  history = recordArtifactVersion(history, "<div>v1</div>", 3); // duplicate ignored
  assert.equal(history.length, 1);
  assert.equal(history[0]?.version, 1);

  history = recordArtifactVersion(history, "<div>v2</div>", 3);
  history = recordArtifactVersion(history, "<div>v3</div>", 3);
  history = recordArtifactVersion(history, "<div>v4</div>", 3);
  assert.deepEqual(
    history.map((item) => item.version),
    [2, 3, 4],
  );

  assert.equal(
    parseArtifactAnchorMessage(
      {
        type: ARTIFACT_ANCHOR_MESSAGE_TYPE,
        nonce: "wrong-nonce",
        selector: "button#cta",
        tagName: "button",
        textSnippet: "Buy",
      },
      "expected-nonce",
    ),
    null,
  );

  const parsed = parseArtifactAnchorMessage(
    {
      type: ARTIFACT_ANCHOR_MESSAGE_TYPE,
      nonce: "expected-nonce",
      selector: "section > button.cta\u202E",
      tagName: "BUTTON",
      textSnippet: "Submit\n\tnow",
    },
    "expected-nonce",
  );
  assert.deepEqual(parsed, {
    selector: "section > button.cta",
    tagName: "button",
    textSnippet: "Submit now",
  });
  assert.equal(formatArtifactAnchorSelection(parsed!), '[DOM: section > button.cta] "Submit now"');
});
