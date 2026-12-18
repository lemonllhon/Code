import assert from "node:assert/strict";
import test from "node:test";
import { stripHtmlOutsideMarkdownFences } from "./markdownFenceScanner.js";

test("R11: stripHtmlOutsideMarkdownFences strips prose script/style/comments while preserving fenced code blocks verbatim", () => {
  const input = [
    "Intro <!-- secret comment --> text.",
    "<script>alert(1)</script>",
    "<style>body { color: red; }</style>",
    "```html",
    "<!-- keep comment in backtick fence -->",
    "<script>console.log('ok')</script>",
    "<style>.code { display: block; }</style>",
    "```",
    "Middle <!-- drop --> line.",
    "~~~~html",
    "```",
    "<script>nested backticks stay verbatim</script>",
    "```",
    "~~~~",
    'End <SCRIPT type="text/javascript">evil()</SCRIPT> ok.',
  ].join("\n");

  const output = stripHtmlOutsideMarkdownFences(input);
  assert.match(output, /^Intro  text\./u);
  assert.doesNotMatch(output, /alert\(1\)|color: red|secret comment|evil\(\)|<!-- drop -->/u);
  assert.match(output, /<!-- keep comment in backtick fence -->/u);
  assert.match(output, /<script>console\.log\('ok'\)<\/script>/u);
  assert.match(output, /<style>\.code \{ display: block; \}<\/style>/u);
  assert.match(output, /<script>nested backticks stay verbatim<\/script>/u);
  assert.match(output, /End  ok\.$/u);
});

test("R11: stripHtmlOutsideMarkdownFences handles unclosed tags and long pathological input in bounded linear time", () => {
  const pathological = `${"<script> ".repeat(10_000)} tail`;
  const startedAt = Date.now();
  const result = stripHtmlOutsideMarkdownFences(pathological);
  const elapsedMs = Date.now() - startedAt;
  assert.equal(result, "");
  assert.ok(elapsedMs < 500, `expected linear-time scan (<500ms), got ${elapsedMs}ms`);
});
