import assert from "node:assert/strict";
import test from "node:test";
import { detectRawToolMarkupLeak, RawToolMarkupGuard } from "./raw-tool-markup-leak.js";

const detect = (text: string, toolsExposedCount = 0, toolCallCount = 0) =>
  detectRawToolMarkupLeak({ text, toolsExposedCount, toolCallCount });

const calls = [
  ['<｜DSML｜ calls>\n<｜DSML｜ invoke name="Fixture">secret()', "dsml"],
  ['<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="Fixture">secret()', "dsml"],
  ['<|DSML|invoke name="Fixture">secret()', "dsml"],
  ['< |｜ DsMl | ｜ function_calls ><invoke name="Fixture">secret()', "dsml"],
  ['<function_calls><invoke name="Fixture">secret()', "xml_function_calls"],
  ['<antml:function_calls><antml:invoke name="Fixture">secret()', "xml_function_calls"],
  ['<invoke name="Fixture">secret()', "xml_function_calls"],
  ['<tool_call>{"name":"Fixture","arguments":{}}</tool_call>', "tool_call_tag"],
] as const;

for (const [tag, kind] of calls) {
  test("raw markup never crosses a chunk boundary: " + tag.slice(0, 16), () => {
    for (const text of [tag, "  \n" + tag, "已完成核对。\n" + tag]) {
      const result = detect(text);
      assert.equal(result.kind, kind);
      assert.equal(result.leaked, true);
      assert.equal(result.hasSubstantiveCleanText, text.startsWith("已"));
      assert.equal(result.leadingCleanText, text.startsWith("已") ? "已完成核对。" : "");
      for (const pieces of [[text], [...text], [text.slice(0, 5), text.slice(5)]]) {
        const guard = new RawToolMarkupGuard(0);
        const visible = pieces.map((chunk) => guard.push(chunk)).join("") + guard.finish(text, 0);
        assert.equal(visible.trim(), result.leadingCleanText);
      }
    }
    assert.equal(detect(tag, 2).leaked, true);
    assert.equal(detect(tag, 0, 1).leaked, false);
    assert.equal(detect("讨论 " + tag, 2).leaked, false);
    const guard = new RawToolMarkupGuard(2);
    assert.equal(guard.push(tag), "");
    assert.equal(guard.finish(tag, 1), tag);
  });
}

test("preserves fenced examples, inline literals, HTML and ordinary text without loss", () => {
  for (const text of [
    "示例 `<tool_call>{}</tool_call>`",
    "```xml\n" + calls[0][0] + "\n```",
    "~~~xml\n" + calls[4][0] + "\n~~~",
    "``example `<function_calls>` text``",
    "<div>hello</div>",
    "一 < 二",
    "<tool_callsites>",
    "<|DSML|notes>example</|DSML|notes>",
    "<invoke>ordinary XML</invoke>",
    '<invoke class="demo">ordinary XML</invoke>',
    "<antml:example>",
    "未完的 <fu",
  ]) {
    assert.equal(detect(text).leaked, false);
    const guard = new RawToolMarkupGuard(0);
    assert.equal([...text].map((part) => guard.push(part)).join("") + guard.finish(text, 0), text);
  }
  const prefix = "示例 `<tool_call>` 完毕。";
  assert.equal(detect(prefix + calls[1][0]).leadingCleanText, prefix);
  assert.equal(detect("<function_calls> is a tag", 2).leaked, false);
});

test("a confirmed DSML marker cannot become public at the lookahead limit", () => {
  const input = "<|DSML|" + " ".repeat(62) + 'invoke name="Fixture">fixturePayload()';
  for (const count of [0, 2]) {
    assert.equal(detect(input, count).leaked, true);
    const guard = new RawToolMarkupGuard(count);
    assert.equal([...input].map((c) => guard.push(c)).join("") + guard.finish(input, 0), "");
  }
});

test("streams Chinese immediately and releases an ordinary tag on the first mismatch", () => {
  const guard = new RawToolMarkupGuard(0);
  assert.equal(guard.push("回答"), "回答");
  assert.equal(guard.push("如下：<"), "如下：");
  assert.equal(guard.push("d"), "<d");
  assert.equal(guard.push("iv>hello</div>"), "iv>hello</div>");
  assert.equal(guard.push(" <｜D"), " ");
  assert.equal(guard.push("SML｜ calls>"), "");
  assert.equal(guard.push("secret()"), "");
  const incomplete = new RawToolMarkupGuard(0);
  assert.ok(incomplete.push("<" + " ".repeat(60)).length > 0);
});
