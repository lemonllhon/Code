import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertSafeRename, type RenamedFileSnapshot, type RenamedSpan } from "./rename-safety.js";
import { projectVueScript } from "./rename-ts-host.js";

function buildRenameSnapshot(
  filePath: string,
  before: string,
  oldName: string,
  newName: string,
  positions: number[],
): RenamedFileSnapshot {
  const sorted = [...positions].sort((a, b) => a - b);
  let after = "";
  let cursor = 0;
  let delta = 0;
  const spans: RenamedSpan[] = [];
  for (const start of sorted) {
    const end = start + oldName.length;
    assert.equal(before.slice(start, end), oldName);
    after += before.slice(cursor, start) + newName;
    const afterStart = start + delta;
    const afterEnd = afterStart + newName.length;
    spans.push({ beforeStart: start, beforeEnd: end, afterStart, afterEnd });
    delta += newName.length - oldName.length;
    cursor = end;
  }
  after += before.slice(cursor);
  return { filePath, before, after, spans };
}

function allMatches(source: string, token: string): number[] {
  const out: number[] = [];
  let idx = source.indexOf(token);
  while (idx >= 0) {
    out.push(idx);
    idx = source.indexOf(token, idx + token.length);
  }
  return out;
}

test("TS rename rejects cross-file inheritance conflicts beyond 24 files or depth 4 and fails closed on unresolved bases", (t) => {
  const root = mkdtempSync(join(tmpdir(), "lcode-rename-r3-ts-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const aPath = join(root, "a.ts");
  const aCode = [
    "export class Base {",
    "  calcValue() {",
    "    return 1;",
    "  }",
    "}",
    "export function read(x: Base) {",
    "  return x.calcValue();",
    "}",
  ].join("\n");
  writeFileSync(aPath, aCode);

  for (let i = 0; i < 26; i++) {
    writeFileSync(join(root, `u_${String(i).padStart(2, "0")}.ts`), `export const n${i} = ${i};\n`);
  }
  const deepDir = join(root, "d1", "d2", "d3", "d4", "d5");
  mkdirSync(deepDir, { recursive: true });
  writeFileSync(
    join(deepDir, "z.ts"),
    [
      'import { Base, read } from "../../../../../a.ts";',
      "class Derived extends Base {",
      "  other() { return 2; }",
      "}",
      "export const res = read(new Derived());",
    ].join("\n"),
  );

  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: aPath,
        newName: "other",
        files: [
          buildRenameSnapshot(aPath, aCode, "calcValue", "other", allMatches(aCode, "calcValue")),
        ],
      }),
    { code: "unsupported_operation" },
  );

  // 安全改名在同样大规模与深层工程下应正常放行。
  assertSafeRename({
    workspaceRoot: root,
    anchorFilePath: aPath,
    newName: "safeCalc",
    files: [
      buildRenameSnapshot(aPath, aCode, "calcValue", "safeCalc", allMatches(aCode, "calcValue")),
    ],
  });

  // 无法解析的外部基类在修改成员时必须 fail-closed 拒绝。
  const uPath = join(root, "unresolved.ts");
  const uCode =
    'import { MissingBase } from "./missing.js";\nclass Sub extends MissingBase {\n  foo() { return 1; }\n}\n';
  writeFileSync(uPath, uCode);
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: uPath,
        newName: "bar",
        files: [buildRenameSnapshot(uPath, uCode, "foo", "bar", [uCode.indexOf("foo")])],
      }),
    { code: "unsupported_operation" },
  );
});

test("TS rename rejects built-in prototype overrides (Array/Error/Object) and object literal __proto__", (t) => {
  const root = mkdtempSync(join(tmpdir(), "lcode-rename-r3-builtin-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const arrPath = join(root, "arr.ts");
  const arrCode = "class C extends Array<number> {\n  other() { return 99; }\n}\n";
  writeFileSync(arrPath, arrCode);
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: arrPath,
        newName: "pop",
        files: [buildRenameSnapshot(arrPath, arrCode, "other", "pop", [arrCode.indexOf("other")])],
      }),
    { code: "unsupported_operation" },
  );

  const errPath = join(root, "err.ts");
  const errCode = 'class E extends Error {\n  other() { return "custom"; }\n}\n';
  writeFileSync(errPath, errCode);
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: errPath,
        newName: "toString",
        files: [
          buildRenameSnapshot(errPath, errCode, "other", "toString", [errCode.indexOf("other")]),
        ],
      }),
    { code: "unsupported_operation" },
  );

  const plainPath = join(root, "plain.ts");
  const plainCode = 'class P {\n  other() { return "custom"; }\n}\n';
  writeFileSync(plainPath, plainCode);
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: plainPath,
        newName: "toString",
        files: [
          buildRenameSnapshot(plainPath, plainCode, "other", "toString", [
            plainCode.indexOf("other"),
          ]),
        ],
      }),
    { code: "unsupported_operation" },
  );

  const protoPath = join(root, "proto.ts");
  const protoCode = "const obj = { other: 1 };\nexport const n = obj.other;\n";
  writeFileSync(protoPath, protoCode);
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: protoPath,
        newName: "__proto__",
        files: [
          buildRenameSnapshot(
            protoPath,
            protoCode,
            "other",
            "__proto__",
            allMatches(protoCode, "other"),
          ),
        ],
      }),
    { code: "unsupported_operation" },
  );

  // 对照：改名为安全方法名应放行。
  assertSafeRename({
    workspaceRoot: root,
    anchorFilePath: arrPath,
    newName: "safeOther",
    files: [
      buildRenameSnapshot(arrPath, arrCode, "other", "safeOther", [arrCode.indexOf("other")]),
    ],
  });
});

test("Vue rename catches v-for/v-slot template shadowing and special script tags (data-src, </script >)", (t) => {
  const root = mkdtempSync(join(tmpdir(), "lcode-rename-r3-vue-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const vForPath = join(root, "VFor.vue");
  const vForCode = [
    '<script setup lang="ts">',
    "const user = 7;",
    "</script>",
    "<template>",
    '  <div v-for="id in [2]" :key="id">{{ user + id }}</div>',
    "  <span>{{ user }}</span>",
    "</template>",
  ].join("\n");
  writeFileSync(vForPath, vForCode);
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: vForPath,
        newName: "id",
        files: [
          buildRenameSnapshot(vForPath, vForCode, "user", "id", allMatches(vForCode, "user")),
        ],
      }),
    { code: "unsupported_operation" },
  );
  // 安全名称对照应放行。
  assertSafeRename({
    workspaceRoot: root,
    anchorFilePath: vForPath,
    newName: "other",
    files: [buildRenameSnapshot(vForPath, vForCode, "user", "other", allMatches(vForCode, "user"))],
  });

  const vSlotPath = join(root, "VSlot.vue");
  const vSlotCode = [
    '<script setup lang="ts">',
    "const user = 7;",
    "</script>",
    "<template>",
    '  <Box v-slot="{ id }">{{ user + id }}</Box>',
    "</template>",
  ].join("\n");
  writeFileSync(vSlotPath, vSlotCode);
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: vSlotPath,
        newName: "id",
        files: [
          buildRenameSnapshot(vSlotPath, vSlotCode, "user", "id", allMatches(vSlotCode, "user")),
        ],
      }),
    { code: "unsupported_operation" },
  );

  for (const [label, tagOpen, tagClose] of [
    ["data-src", '<script setup lang="ts" data-src="note">', "</script>"],
    ["close-space", '<script setup lang="ts">', "</script >"],
  ] as const) {
    const p = join(root, `${label}.vue`);
    const code = [
      tagOpen,
      "function calc(user: number) {",
      "  const f = (id: number) => user + id;",
      "  return f(2) + user;",
      "}",
      tagClose,
    ].join("\n");
    writeFileSync(p, code);
    assert.equal(projectVueScript(code).ranges.length, 1);
    assert.throws(
      () =>
        assertSafeRename({
          workspaceRoot: root,
          anchorFilePath: p,
          newName: "id",
          files: [buildRenameSnapshot(p, code, "user", "id", allMatches(code, "user"))],
        }),
      { code: "unsupported_operation" },
    );
  }
});

test("Python rename catches lambda/raw-fstring/global-builtin/NFKC/mangling/walrus-comp and allows valid with & lambda", (t) => {
  const root = mkdtempSync(join(tmpdir(), "lcode-rename-r3-py-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const py = (name: string) => join(root, name);

  // 1. 列表中的 lambda 作用域不吞并后续列表元素
  const lamCode = "value = 7\ndef f(user):\n    return [user, lambda value: value, value][2]\n";
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: py("lam.py"),
        newName: "value",
        files: [
          buildRenameSnapshot(py("lam.py"), lamCode, "user", "value", allMatches(lamCode, "user")),
        ],
      }),
    { code: "unsupported_operation" },
  );

  // 2. global 变量改为内建名 len
  const globCode =
    "def setter():\n    global user\n    user = 99\ndef reader():\n    return len([1])\n";
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: py("glob.py"),
        newName: "len",
        files: [
          buildRenameSnapshot(py("glob.py"), globCode, "user", "len", allMatches(globCode, "user")),
        ],
      }),
    { code: "unsupported_operation" },
  );

  // 3. 原始 f-string 插值 rf"\{user}:{value}"
  const rfCode =
    'def f(user: int) -> str:\n    def inner(value: int) -> str:\n        return rf"\\{user}:{value}"\n    return inner(7) + ":" + str(user)\n';
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: py("rf.py"),
        newName: "value",
        files: [
          buildRenameSnapshot(py("rf.py"), rfCode, "user", "value", allMatches(rfCode, "user")),
        ],
      }),
    { code: "unsupported_operation" },
  );

  // 4. Unicode NFKC 标识符 K (U+212A) 与 K 等价
  const nfkcCode = "\u212A = 9\ndef f(user):\n    return user + K\n";
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: py("nfkc.py"),
        newName: "K",
        files: [
          buildRenameSnapshot(py("nfkc.py"), nfkcCode, "user", "K", allMatches(nfkcCode, "user")),
        ],
      }),
    { code: "unsupported_operation" },
  );

  // 5. 类私有变量名称改写 (__x <-> _C__x)
  const mangleCode =
    "class C:\n    def m(self, user):\n        _C__x = 9\n        return user + _C__x\n";
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: py("mangle.py"),
        newName: "__x",
        files: [
          buildRenameSnapshot(
            py("mangle.py"),
            mangleCode,
            "user",
            "__x",
            allMatches(mangleCode, "user"),
          ),
        ],
      }),
    { code: "unsupported_operation" },
  );

  // 6. 推导式海象运算符重绑定迭代变量 SyntaxError
  const walrusCode =
    "def f():\n    results = [(user := n) for n in [1, 2]]\n    return user, results\n";
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: py("walrus.py"),
        newName: "n",
        files: [
          buildRenameSnapshot(
            py("walrus.py"),
            walrusCode,
            "user",
            "n",
            allMatches(walrusCode, "user"),
          ),
        ],
      }),
    { code: "unsupported_operation" },
  );
  // 对照：安全改名应放行。
  assertSafeRename({
    workspaceRoot: root,
    anchorFilePath: py("walrus.py"),
    newName: "latest",
    files: [
      buildRenameSnapshot(
        py("walrus.py"),
        walrusCode,
        "user",
        "latest",
        allMatches(walrusCode, "user"),
      ),
    ],
  });

  // 7. 隐式 __class__ 与 super() 遮蔽
  const superCode =
    "class B:\n    pass\nclass C(B):\n    def m(self, user):\n        return super(), user\n";
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: py("super.py"),
        newName: "__class__",
        files: [
          buildRenameSnapshot(
            py("super.py"),
            superCode,
            "user",
            "__class__",
            allMatches(superCode, "user"),
          ),
        ],
      }),
    { code: "unsupported_operation" },
  );

  // 8. 类体定义顺序遮蔽
  const clsOrderCode = "value = 9\nclass C:\n    user = 5\n    x = value\n";
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: py("order.py"),
        newName: "value",
        files: [
          buildRenameSnapshot(py("order.py"), clsOrderCode, "user", "value", [
            clsOrderCode.indexOf("user"),
          ]),
        ],
      }),
    { code: "unsupported_operation" },
  );

  // 9. 合法的 lambda 外侧同级元素和括号 with 改名不应误拒
  const validLam = "def f(user):\n    return [lambda value: value, user][1]\n";
  assertSafeRename({
    workspaceRoot: root,
    anchorFilePath: py("valid_lam.py"),
    newName: "value",
    files: [
      buildRenameSnapshot(
        py("valid_lam.py"),
        validLam,
        "user",
        "value",
        allMatches(validLam, "user"),
      ),
    ],
  });
  const validWith = "def f(ctx):\n    with (ctx() as user):\n        return user\n";
  assertSafeRename({
    workspaceRoot: root,
    anchorFilePath: py("valid_with.py"),
    newName: "handle",
    files: [
      buildRenameSnapshot(
        py("valid_with.py"),
        validWith,
        "user",
        "handle",
        allMatches(validWith, "user"),
      ),
    ],
  });
});

test("Audit-03/04/05/10: quoted/computed members, structural interface rename, Vue dynamic directives and default DOM libs", (t) => {
  const root = mkdtempSync(join(tmpdir(), "lcode-rename-r5-fe-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // Audit-03: 引号/计算属性成员覆写父类、Array.pop、对象 __proto__ 均须拒绝，安全改名放行
  const quotedBase = join(root, "quoted-base.ts");
  const quotedCode = [
    "class Base { value() { return 1; } }",
    'class Derived extends Base { "other"() { return 2; } }',
  ].join("\n");
  writeFileSync(quotedBase, quotedCode);
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: quotedBase,
        newName: "value",
        files: [
          buildRenameSnapshot(quotedBase, quotedCode, "other", "value", [
            quotedCode.indexOf("other"),
          ]),
        ],
      }),
    { code: "unsupported_operation" },
  );

  const compBase = join(root, "comp-base.ts");
  const compCode = [
    "class Base { value() { return 1; } }",
    'class Derived extends Base { ["other"]() { return 2; } }',
  ].join("\n");
  writeFileSync(compBase, compCode);
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: compBase,
        newName: "value",
        files: [
          buildRenameSnapshot(compBase, compCode, "other", "value", [compCode.indexOf("other")]),
        ],
      }),
    { code: "unsupported_operation" },
  );

  const quotedArr = join(root, "quoted-arr.ts");
  const quotedArrCode = 'class C extends Array<number> { "user"() { return 99; } }\n';
  writeFileSync(quotedArr, quotedArrCode);
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: quotedArr,
        newName: "pop",
        files: [
          buildRenameSnapshot(quotedArr, quotedArrCode, "user", "pop", [
            quotedArrCode.indexOf("user"),
          ]),
        ],
      }),
    { code: "unsupported_operation" },
  );

  const quotedProto = join(root, "quoted-proto.ts");
  const quotedProtoCode = 'export const x = { "user": { data: 7 } };\n';
  writeFileSync(quotedProto, quotedProtoCode);
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: quotedProto,
        newName: "__proto__",
        files: [
          buildRenameSnapshot(quotedProto, quotedProtoCode, "user", "__proto__", [
            quotedProtoCode.indexOf("user"),
          ]),
        ],
      }),
    { code: "unsupported_operation" },
  );
  // 安全对照："user" -> "fresh"
  assertSafeRename({
    workspaceRoot: root,
    anchorFilePath: quotedProto,
    newName: "fresh",
    files: [
      buildRenameSnapshot(quotedProto, quotedProtoCode, "user", "fresh", [
        quotedProtoCode.indexOf("user"),
      ]),
    ],
  });

  // Audit-04: 结构类型接口重命名不得静默切换未标注对象字段或破坏调用方类型
  const structDir = join(root, "struct");
  mkdirSync(structDir, { recursive: true });
  const structFile = join(structDir, "opt.ts");
  const structCode = [
    "interface Opt { user: number; }",
    "const obj = { user: 7, value: 3 };",
    "function calc(x: Opt) { return x.user; }",
    "export const out = calc(obj);",
  ].join("\n");
  writeFileSync(structFile, structCode);
  const optAndReadOffsets = [structCode.indexOf("user"), structCode.lastIndexOf("user")];
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: structDir,
        anchorFilePath: structFile,
        newName: "value",
        files: [buildRenameSnapshot(structFile, structCode, "user", "value", optAndReadOffsets)],
      }),
    { code: "unsupported_operation" },
  );
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: structDir,
        anchorFilePath: structFile,
        newName: "fresh",
        files: [buildRenameSnapshot(structFile, structCode, "user", "fresh", optAndReadOffsets)],
      }),
    { code: "unsupported_operation" },
  );
  // 显式类型标注对照：三处同步改为 fresh 必须放行
  const annotatedFile = join(structDir, "annotated.ts");
  const annotatedCode = [
    "interface Opt { user: number; }",
    "const obj: Opt = { user: 7 };",
    "function calc(x: Opt) { return x.user; }",
    "export const out = calc(obj);",
  ].join("\n");
  writeFileSync(annotatedFile, annotatedCode);
  assertSafeRename({
    workspaceRoot: structDir,
    anchorFilePath: annotatedFile,
    newName: "fresh",
    files: [
      buildRenameSnapshot(
        annotatedFile,
        annotatedCode,
        "user",
        "fresh",
        allMatches(annotatedCode, "user"),
      ),
    ],
  });

  // Audit-05: Vue 动态指令参数 @[user] / :[user] 位于同节点 v-for 作用域内（与属性书写顺序无关）
  for (const [label, tag] of [
    [
      "vfor-before-event",
      `<div v-for="id in ['dblclick']" :key="id" @[user]="doIt()">{{ id }}</div>`,
    ],
    [
      "event-before-vfor",
      `<div @[user]="doIt()" v-for="id in ['dblclick']" :key="id">{{ id }}</div>`,
    ],
    ["dyn-attr", `<div v-for="id in ['title']" :key="id" :[user]="'ok'">{{ id }}</div>`],
  ] as const) {
    const vuePath = join(root, `${label}.vue`);
    const vueCode = [
      '<script setup lang="ts">',
      'const user = "click";',
      "function doIt() {}",
      "</script>",
      "<template>",
      `  ${tag}`,
      "  <span>{{ user }}</span>",
      "</template>",
    ].join("\n");
    writeFileSync(vuePath, vueCode);
    assert.throws(
      () =>
        assertSafeRename({
          workspaceRoot: root,
          anchorFilePath: vuePath,
          newName: "id",
          files: [buildRenameSnapshot(vuePath, vueCode, "user", "id", allMatches(vueCode, "user"))],
        }),
      { code: "unsupported_operation" },
      label,
    );
    assertSafeRename({
      workspaceRoot: root,
      anchorFilePath: vuePath,
      newName: "keyName",
      files: [
        buildRenameSnapshot(vuePath, vueCode, "user", "keyName", allMatches(vueCode, "user")),
      ],
    });
  }

  // Audit-10: 默认 DOM 标准库（如 URL）不依赖源码关键词注释即可解析，缺失基类仍拒绝
  const urlDir = join(root, "url-lib");
  mkdirSync(urlDir, { recursive: true });
  const urlFile = join(urlDir, "item.ts");
  const urlCode = "class Item extends URL { user() { return this.href; } }\n";
  writeFileSync(urlFile, urlCode);
  assertSafeRename({
    workspaceRoot: urlDir,
    anchorFilePath: urlFile,
    newName: "getLink",
    files: [buildRenameSnapshot(urlFile, urlCode, "user", "getLink", [urlCode.indexOf("user")])],
  });
  const missingBaseFile = join(urlDir, "missing-base.ts");
  const missingBaseCode = "class Bad extends MissingUnknownBase { user() { return 1; } }\n";
  writeFileSync(missingBaseFile, missingBaseCode);
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: urlDir,
        anchorFilePath: missingBaseFile,
        newName: "getLink",
        files: [
          buildRenameSnapshot(missingBaseFile, missingBaseCode, "user", "getLink", [
            missingBaseCode.indexOf("user"),
          ]),
        ],
      }),
    { code: "unsupported_operation" },
  );
});

test("Audit-06/07: Python class-body LOAD_NAME shadowing and call keyword argument collisions", (t) => {
  const root = mkdtempSync(join(tmpdir(), "lcode-rename-r5-py-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const py = (name: string) => join(root, name);

  // Audit-06: 类体后文 value = 2 导致前文读取改为 LOAD_NAME（跳过函数参数取模块全局 1）
  const clsLoadName = [
    "value = 1",
    "def f(user: int) -> int:",
    "    class C:",
    "        result: int = user",
    "        value: int = 2",
    "    return C.result + user",
  ].join("\n");
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: py("cls_load.py"),
        newName: "value",
        files: [
          buildRenameSnapshot(
            py("cls_load.py"),
            clsLoadName,
            "user",
            "value",
            allMatches(clsLoadName, "user"),
          ),
        ],
      }),
    { code: "unsupported_operation" },
  );
  // 对照 1：改名为 fresh 放行
  assertSafeRename({
    workspaceRoot: root,
    anchorFilePath: py("cls_load.py"),
    newName: "fresh",
    files: [
      buildRenameSnapshot(
        py("cls_load.py"),
        clsLoadName,
        "user",
        "fresh",
        allMatches(clsLoadName, "user"),
      ),
    ],
  });
  // 对照 2：去掉类体中同名赋值后改名为 value 放行
  const clsNoShadow = clsLoadName.replace("        value: int = 2\n", "");
  assertSafeRename({
    workspaceRoot: root,
    anchorFilePath: py("cls_clean.py"),
    newName: "value",
    files: [
      buildRenameSnapshot(
        py("cls_clean.py"),
        clsNoShadow,
        "user",
        "value",
        allMatches(clsNoShadow, "user"),
      ),
    ],
  });

  // Audit-07: 形参改名导致重复关键字参数 f(value=1, value=2) 或与 **kw 冲突 f(1, value=2)
  const kwDup = [
    "def f(user: int, **kw: int):",
    "    return user, kw",
    "print(f(user=1, value=2))",
  ].join("\n");
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: py("kw_dup.py"),
        newName: "value",
        files: [
          buildRenameSnapshot(py("kw_dup.py"), kwDup, "user", "value", allMatches(kwDup, "user")),
        ],
      }),
    { code: "unsupported_operation" },
  );
  // **kw 位置传参冲突 f(1, value=2)
  const kwCapture = [
    "def f(user: int, **kw: int):",
    "    return user, kw",
    "print(f(1, value=2))",
  ].join("\n");
  assert.throws(
    () =>
      assertSafeRename({
        workspaceRoot: root,
        anchorFilePath: py("kw_cap.py"),
        newName: "value",
        files: [
          buildRenameSnapshot(
            py("kw_cap.py"),
            kwCapture,
            "user",
            "value",
            allMatches(kwCapture, "user"),
          ),
        ],
      }),
    { code: "unsupported_operation" },
  );
  // 安全对照：改名为 fresh，以及不同调用 g(value=2) 互不冲突
  assertSafeRename({
    workspaceRoot: root,
    anchorFilePath: py("kw_dup.py"),
    newName: "fresh",
    files: [
      buildRenameSnapshot(py("kw_dup.py"), kwDup, "user", "fresh", allMatches(kwDup, "user")),
    ],
  });
  const separateCalls = [
    "def f(user: int):",
    "    return user",
    "def g(value: int):",
    "    return value",
    "print(f(user=1), g(value=2))",
  ].join("\n");
  assertSafeRename({
    workspaceRoot: root,
    anchorFilePath: py("kw_sep.py"),
    newName: "value",
    files: [
      buildRenameSnapshot(
        py("kw_sep.py"),
        separateCalls,
        "user",
        "value",
        allMatches(separateCalls, "user"),
      ),
    ],
  });
});
