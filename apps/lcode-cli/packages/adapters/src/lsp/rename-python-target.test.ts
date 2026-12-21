import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { assertSafeRename } from "./rename-safety.js";

const fn = "def total(base=5, **options):\n    return base, options\n";
const ctor =
  "class Invoice:\n    def __init__(self, base=5, **options):\n        self.data = base, options\n";
const method =
  "class Invoice:\n    def read(self, base=5, **options):\n        return base, options\n";
const other = "class Receipt:\n    def read(self, *, tax):\n        return tax\n";

// 仅编辑定义侧的两个 base；调用侧没有补丁也必须检查，测试不依赖磁盘或 Python 解释器。
function rename(definition: string, caller: string, newName: string, local = "") {
  const workspaceRoot = resolve("virtual-py-rename");
  const filePath = resolve(workspaceRoot, "billing.py");
  const before = definition + local;
  const after = definition.replaceAll("base", newName) + local;
  const spans = [...definition.matchAll(/\bbase\b/gu)].map(({ index }, i) => {
    const afterStart = index + i * (newName.length - 4);
    return {
      beforeStart: index,
      beforeEnd: index + 4,
      afterStart,
      afterEnd: afterStart + newName.length,
    };
  });
  assertSafeRename({
    workspaceRoot,
    anchorFilePath: filePath,
    files: [{ filePath, before, after, spans }],
    newName,
    extraPython: {
      complete: true,
      files: [{ filePath: resolve(workspaceRoot, "app.py"), text: caller }],
    },
  });
}

for (const [caseName, definition, caller] of [
  [
    "constructor alias rebound after call",
    ctor,
    "from billing import Invoice\nBill = Invoice\nBill(5, tax=2)\nBill = str",
  ],
  [
    "constructor alias assigned from the constructor result",
    ctor,
    "from billing import Invoice\nBill = Invoice\nBill = Bill(5, tax=2)",
  ],
  [
    "module-qualified base",
    ctor,
    "import billing\nclass Child(billing.Invoice): pass\nChild(5, tax=2)",
  ],
  [
    "aliased module-qualified base with indirect inheritance",
    ctor,
    "import billing as b\nsrc = b\nclass Parent(src.Invoice): pass\nsrc = str\nclass Child(Parent): pass\nChild(tax=2)",
  ],
  [
    "parenthesized partial target",
    fn,
    "from billing import total\nfrom functools import partial\npartial((total), tax=2)",
  ],
  [
    "parenthesized partial target with module qualifier",
    fn,
    "import billing\nfrom functools import partial\npartial((((billing.total))), tax=2)",
  ],
  [
    "partial target and wrapper rebound after call",
    fn,
    "from billing import total\nfrom functools import partial\nbind = partial\nf = total\nbind((f), tax=2)\nf = str\nbind = str",
  ],
  [
    "inherited constructor with imported base",
    ctor,
    "from billing import Invoice as Bill\nclass Child(Bill): pass\nChild(tax=2)",
  ],
  ["constructor import alias", ctor, "from billing import Invoice as Bill\nBill(tax=2)"],
  ["constructor qualified by module", ctor, "import billing as b\nb.Invoice(5, tax=2)"],
  [
    "imported constructor through partial",
    ctor,
    "from billing import Invoice\nfrom functools import partial\npartial(Invoice, tax=2)",
  ],
  [
    "partial with qualified target",
    fn,
    "import billing as b\nimport functools as f\nf.partial(b.total, tax=2)",
  ],
  [
    "partial import alias",
    fn,
    "from billing import total as calc\nfrom functools import partial as bind\nbind(calc, tax=2)",
  ],
  [
    "partial with unchanged old keyword",
    fn,
    "from billing import total\nfrom functools import partial\npartial(total, base=2)",
  ],
  [
    "dict variable containing old keyword",
    fn,
    "from billing import total\nkw = dict(base=2)\ntotal(**kw)",
  ],
  [
    "inherited method in caller",
    method,
    "from billing import Invoice\nclass Child(Invoice): pass\nChild().read(tax=2)",
  ],
] as const) {
  test(`Python rejects keyword rebinding via ${caseName}`, () => {
    assert.throws(() => rename(definition, caller, "tax"), { code: "unsupported_operation" });
    if (!caller.includes("base=2")) rename(definition, caller, "price");
  });
}

test("Python resolves receiver per call and keeps unknown factories conservative", () => {
  for (const local of [
    "def factory(): return Invoice()\nfactory().read(tax=2)",
    "item = Invoice()\nitem.read(tax=2)\nitem = Receipt()",
    "class Derived(Invoice): pass\nDerived().read(tax=2)",
  ]) {
    assert.throws(() => rename(method + other, "", "tax", local), {
      code: "unsupported_operation",
    });
  }
  rename(method + other, "", "tax", "item = Receipt()\nitem.read(tax=2)\nitem = Invoice()");
  rename(method + other, "", "tax", "Receipt().read(tax=2)");
});

test("Python preserves aliases when the receiver is created, even before an intervening reassignment", () => {
  for (const local of [
    "Cls = Invoice\nitem = Cls()\nitem.read(tax=2)\nCls = Receipt",
    "Cls = Invoice\nitem = Cls()\nCls = Receipt\nitem.read(tax=2)",
    "Cls = Invoice\nFactory = Cls\nCls = Receipt\nFactory().read(tax=2)",
    "Cls = Invoice\nclass Child(Cls): pass\nCls = Receipt\nChild().read(tax=2)",
  ]) {
    assert.throws(() => rename(method + other, "", "tax", local), {
      code: "unsupported_operation",
    });
    rename(method + other, "", "price", local);
    const safe = local
      .replace("Cls = Invoice", "Cls = Receipt")
      .replace("Cls = Receipt\nitem.read", "Cls = Invoice\nitem.read");
    rename(method + other, "", "tax", safe);
  }
});

test("Python allows unrelated qualified bases, overridden constructors and unrelated aliases", () => {
  for (const caller of [
    "import billing\nimport other\nclass Child(other.Invoice): pass\nChild(tax=2)",
    "import billing\nclass Child(billing.Invoice):\n    def __init__(self, tax): pass\nChild(tax=2)",
    "from billing import Invoice\nfrom other import Receipt\nBill = Receipt\nBill(tax=2)\nBill = Invoice",
  ])
    rename(ctor, caller, "tax");
  rename(
    fn,
    "from billing import total\nfrom other import f\nfrom functools import partial\npartial(((f)), tax=2)",
    "tax",
  );
});

test("Python ignores unrelated partial, shadowed imports and business dictionary keys", () => {
  rename(fn, "from billing import total\nfrom other import partial\npartial(total, tax=2)", "tax");
  rename(
    fn,
    "from billing import total\nfrom functools import partial\ndef run(partial):\n    partial(total, tax=2)",
    "tax",
  );
  rename(
    fn,
    "from billing import total\nrecord = {'base': 1, 'tax': 2}\ntotal(**{'x':record})",
    "tax",
  );
  rename(ctor, "from billing import Invoice\ndef run(Invoice):\n    Invoice(tax=2)", "tax");
  rename(
    ctor,
    "from billing import Invoice\nclass Child(Invoice):\n    def __init__(self, tax): pass\nChild(tax=2)",
    "tax",
  );
});
