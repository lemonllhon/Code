import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { assertSafeRename, type RenamedFileSnapshot, type RenamedSpan } from "./rename-safety.js";
import { projectVueScript } from "./rename-ts-host.js";

function makeReplacedSnapshot(
  filePath: string,
  before: string,
  replacements: ReadonlyArray<{ at: number; len: number; to: string }>,
): RenamedFileSnapshot {
  const sorted = [...replacements].sort((a, b) => a.at - b.at);
  let cursor = 0;
  let after = "";
  const spans: RenamedSpan[] = [];
  for (const item of sorted) {
    const unchanged = before.slice(cursor, item.at);
    after += unchanged;
    const afterStart = after.length;
    after += item.to;
    spans.push({
      beforeStart: item.at,
      beforeEnd: item.at + item.len,
      afterStart,
      afterEnd: after.length,
    });
    cursor = item.at + item.len;
  }
  after += before.slice(cursor);
  return { filePath, before, after, spans };
}

test("projectVueScript preserves exact UTF-16 code unit offsets across emoji and astral CJK", () => {
  const vue = [
    "<template>",
    "  <div>😀 𠮷 文 {{ calc(7) }}</div>",
    "</template>",
    '<script setup lang="ts" generic="T extends Array<number>">',
    "function calc(user: number) {",
    "  const f = (id: number) => user + id;",
    "  return f(2) + user;",
    "}",
    "</script>",
    "",
  ].join("\n");
  const projected = projectVueScript(vue);
  assert.equal(projected.projected.length, vue.length);
  assert.equal(projected.ranges.length, 1);
  const fnIdx = vue.indexOf("function calc");
  assert.equal(projected.projected.indexOf("function calc"), fnIdx);
});

test("assertSafeRename blocks Vue emoji script shadowing, TS inheritance overrides, and built-in type names", () => {
  const root = resolve("virtual-workspace");

  // 1. Vue 模板含 Emoji 与扩展汉字时仍拦截 user -> id 遮蔽
  const vueBefore = [
    "<template>",
    "  <div>😀 𠮷 {{ calc(7) }}</div>",
    "</template>",
    '<script setup lang="ts">',
    "function calc(user: number) {",
    "  const f = (id: number) => user + id;",
    "  return f(2) + user;",
    "}",
    "</script>",
  ].join("\n");
  const firstUser = vueBefore.indexOf("user");
  const secondUser = vueBefore.indexOf("user", firstUser + 4);
  const thirdUser = vueBefore.indexOf("user", secondUser + 4);
  const vueBad = makeReplacedSnapshot(resolve(root, "Comp.vue"), vueBefore, [
    { at: firstUser, len: 4, to: "id" },
    { at: secondUser, len: 4, to: "id" },
    { at: thirdUser, len: 4, to: "id" },
  ]);
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: vueBad.filePath,
        newName: "id",
        files: [vueBad],
      }),
    /unsupported_operation|shadows|scope/i,
  );

  // 2. TS 子类覆盖父类、父类碰撞子类、实现可选接口成员均拒绝
  const clsBefore = [
    "interface Hooks { optHook?(): number; }",
    "class Base { calcValue() { return 1; } baseOnly() { return 3; } }",
    "class Derived extends Base implements Hooks { other() { return 2; } }",
  ].join("\n");
  const otherIdx = clsBefore.indexOf("other");
  for (const collide of ["calcValue", "optHook"]) {
    const snap = makeReplacedSnapshot(resolve(root, "inh.ts"), clsBefore, [
      { at: otherIdx, len: 5, to: collide },
    ]);
    assert.throws(
      () =>
        assertSafeRename({
          workspaceRoot: root,
          anchorFilePath: snap.filePath,
          newName: collide,
          files: [snap],
        }),
      /overrides|collides/,
    );
  }
  const baseOnlyIdx = clsBefore.indexOf("baseOnly");
  const downSnap = makeReplacedSnapshot(resolve(root, "inh.ts"), clsBefore, [
    { at: baseOnlyIdx, len: 8, to: "other" },
  ]);
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: downSnap.filePath,
        newName: "other",
        files: [downSnap],
      }),
    /derived|collides/,
  );

  // 3. TS 类型别名重命名为内置类型名（string / number / any / unknown / intrinsic）均拒绝
  const typeBefore =
    "export type Pending = { id: number };\nexport const d: Pending = { id: 1 };\n";
  const p1 = typeBefore.indexOf("Pending");
  const p2 = typeBefore.indexOf("Pending", p1 + 7);
  for (const kw of ["string", "number", "any", "unknown", "never", "object", "intrinsic"]) {
    const snap = makeReplacedSnapshot(resolve(root, "types.ts"), typeBefore, [
      { at: p1, len: 7, to: kw },
      { at: p2, len: 7, to: kw },
    ]);
    assert.throws(
      () =>
        assertSafeRename({
          workspaceRoot: root,
          anchorFilePath: snap.filePath,
          newName: kw,
          files: [snap],
        }),
      /built-in type|non-identifier|conflicts/,
    );
  }

  // 4. 合法对象解构属性展开 `{ value }: Options` -> `{ count: value }: Options` 放行
  const destrBefore =
    "export type Options = { value: number };\nexport function get({ value }: Options) { return value; }\n";
  const propIdx = destrBefore.indexOf("value");
  const bindIdx = destrBefore.indexOf("value", propIdx + 5);
  const destrSnap = makeReplacedSnapshot(resolve(root, "destr.ts"), destrBefore, [
    { at: propIdx, len: 5, to: "count" },
    { at: bindIdx, len: 5, to: "count: value" },
  ]);
  assert.doesNotThrow(() =>
    assertSafeRename({
      workspaceRoot: root,
      anchorFilePath: destrSnap.filePath,
      newName: "count",
      files: [destrSnap],
    }),
  );
});

test("assertSafeRename enforces Python LEGB closure scoping, f-strings, class-scope skipping, and inheritance", () => {
  const root = resolve("virtual-py");
  const pyBefore = [
    "def calc(user: int) -> int:",
    "    def f(id: int) -> int:",
    '        _tag = f"{user}-{id}"',
    "        return user + id",
    "    return f(2) + user",
    "print(calc(user=7))",
  ].join("\n");

  const userOffsets: number[] = [];
  for (const m of pyBefore.matchAll(/\buser\b/gu)) userOffsets.push(m.index);
  assert.equal(userOffsets.length, 5);

  // 1. user -> id 遮蔽拒绝
  const pyShadow = makeReplacedSnapshot(
    resolve(root, "calc.py"),
    pyBefore,
    userOffsets.map((at) => ({ at, len: 4, to: "id" })),
  );
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: pyShadow.filePath,
        newName: "id",
        files: [pyShadow],
      }),
    /shadows|scope/,
  );

  // 2. user -> other（含 f-string 与关键字参数 calc(other=7)）安全放行
  const pySafe = makeReplacedSnapshot(
    resolve(root, "calc.py"),
    pyBefore,
    userOffsets.map((at) => ({ at, len: 4, to: "other" })),
  );
  assert.doesNotThrow(() =>
    assertSafeRename({
      workspaceRoot: root,
      anchorFilePath: pySafe.filePath,
      newName: "other",
      files: [pySafe],
    }),
  );

  // 3. Python 类体不向嵌套方法闭合：模块级 x 改名为方法参数 self/arg 时拦截，类属性同名不误伤外层自由变量
  const pyClassScope = [
    "rate = 10",
    "class Pricing:",
    "    factor = 2",
    "    def compute(self, factor: int) -> int:",
    "        return rate + factor",
  ].join("\n");
  const rateOffsets = [...pyClassScope.matchAll(/\brate\b/gu)].map((m) => m.index);
  const badClassShadow = makeReplacedSnapshot(
    resolve(root, "pricing.py"),
    pyClassScope,
    rateOffsets.map((at) => ({ at, len: 4, to: "factor" })),
  );
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: badClassShadow.filePath,
        newName: "factor",
        files: [badClassShadow],
      }),
    /shadows|scope/,
  );
});
