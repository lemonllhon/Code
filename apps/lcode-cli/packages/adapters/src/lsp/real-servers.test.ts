import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { LspOperation } from "@lcode/shared";
import { createLspManager, type InstalledLspServer } from "./index.js";

const require = createRequire(new URL("../../../cli/package.json", import.meta.url));

test("TS follows aliased React props, context, hooks and JSDoc across JSX, TSX and CJS", async (t) => {
  const query = await project(
    t,
    {
      id: "typescript",
      command: process.execPath,
      args: [require.resolve("typescript-language-server/lib/cli.mjs"), "--stdio"],
      tsserverPath: require.resolve("lcode-typescript-sdk/lib/tsserver.js"),
      extensions: {
        ".tsx": "typescriptreact",
        ".jsx": "javascriptreact",
        ".ts": "typescript",
        ".js": "javascript",
        ".cjs": "javascript",
      },
    },
    {
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          allowJs: true,
          checkJs: true,
          jsx: "preserve",
          strict: true,
          paths: { "@card": ["./Card.tsx"] },
        },
        include: ["*.*"],
        references: [{ path: "./shared" }],
      }),
      "shared/tsconfig.json": JSON.stringify({ compilerOptions: { composite: true } }),
      "shared/model.ts": "export interface Model { title: string }",
      "react.d.ts":
        "declare module 'react' { export function createContext<T>(x:T): {value:T}; export function useContext<T>(x:{value:T}): T }",
      "theme.ts":
        "import {createContext, useContext} from 'react';\nexport const Theme = createContext('light');\nexport const useTheme = () => useContext(Theme);",
      "Card.tsx":
        "import {useTheme} from './theme'; import type { Model } from './shared/model';\nexport function Card(props: Model) { const theme = useTheme(); return <div>{props.title}{theme}</div>; }",
      "page.jsx":
        "import {Card as Panel} from '@card';\nexport const panel = <Panel title={42} />;",
      "other.tsx": "function Other(props:{title:number}) { return props.title; }",
      "lib.cjs": "/** @param {string} name */\nexports.greet = function(name){return name};",
      "consumer.js": "const {greet} = require('./lib.cjs');\ngreet(42);",
    },
  );
  const refs = await query("findReferences", "Card.tsx", 1, "title");
  assert.ok(
    refs.locations?.some((loc) => loc.file_path.replaceAll("\\", "/") === "shared/model.ts"),
    JSON.stringify(refs),
  );
  assert.ok(
    refs.locations?.some((loc) => loc.file_path === "page.jsx"),
    JSON.stringify(refs),
  );
  assert.ok(!refs.locations?.some((loc) => loc.file_path === "other.tsx"));
  const rename = await query("previewRename", "Card.tsx", 1, "title", "caption");
  assert.match(rename.preview?.patch ?? "", /Panel caption=/);
  assert.match(rename.preview?.patch ?? "", /props\.caption/);
  assert.doesNotMatch(rename.preview?.patch ?? "", /other\.tsx/);
  assert.ok(
    (await query("goToDefinition", "Card.tsx", 1, "useTheme")).locations?.some(
      (loc) => loc.file_path === "theme.ts",
    ),
  );
  assert.ok(
    (await query("findReferences", "theme.ts", 1, "Theme")).locations?.some(
      (loc) => loc.range?.start.line === 3,
    ),
  );
  assert.match((await query("hover", "consumer.js", 1, "greet")).hover?.text ?? "", /string/);
  for (const file of ["page.jsx", "consumer.js"])
    assert.ok(
      (await query("diagnostics", file, 0, "")).diagnostics?.some((row) =>
        /number.*string/i.test(row.message),
      ),
    );
});

async function project(t: TestContext, server: InstalledLspServer, files: Record<string, string>) {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "lcode-real-lsp-"));
  const manager = createLspManager([server]);
  t.after(async () => {
    await manager.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  });
  await Promise.all(
    Object.entries(files).map(async ([name, text]) => {
      const path = join(workspaceRoot, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
    }),
  );
  return async (
    operation: LspOperation,
    filePath: string,
    line: number,
    token: string,
    query?: string,
  ) => {
    const character = files[filePath]!.split("\n")[line]!.indexOf(token);
    assert.ok(character >= 0);
    const start = performance.now();
    const result = await manager.query({
      operation,
      query,
      workspaceRoot,
      filePath,
      position: { line, character },
    });
    t.diagnostic(`${operation} ${Math.round(performance.now() - start)} ms`);
    return result;
  };
}

test("real TypeScript resolves aliases, UTF-16 positions, JS/TSX consumers and interface implementations", async (t) => {
  const query = await project(
    t,
    {
      id: "typescript",
      command: process.execPath,
      args: [require.resolve("typescript-language-server/lib/cli.mjs"), "--stdio"],
      tsserverPath: require.resolve("lcode-typescript-sdk/lib/tsserver.js"),
      extensions: { ".ts": "typescript", ".tsx": "typescriptreact", ".js": "javascript" },
    },
    {
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          strict: true,
          allowJs: true,
          checkJs: true,
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "preserve",
          paths: { "@api": ["./service.ts"] },
        },
      }),
      "contract.ts": "export interface UserReader { getUser(id: number): string; }",
      "local.ts": `import type { UserReader } from './contract';\nexport class Local implements UserReader { getUser(id:number) {return String(id);} }`,
      "remote.ts": `import type { UserReader } from './contract';\nexport class Remote implements UserReader { getUser(id:number) {return String(id);} }`,
      "unrelated.ts": `export class Unrelated { getUser() { return 'load'; } } // getUser`,
      "service.ts": "export function load<T>(value: T): T { return value; }",
      "use.ts": `import {load as fetchUser} from '@api';\r\nconst value = /* 🌍 */ fetchUser(123);\r\nfetchUser('ok');`,
      "consumer.tsx": `import {load} from './service';\nexport const item = load(1);`,
      "caller.js": `import {load} from './service';\nexport const item = load(2);`,
    },
  );
  const definition = await query("goToDefinition", "use.ts", 1, "fetchUser");
  assert.deepEqual(
    definition.locations?.map((item) => [item.file_path, item.range?.start]),
    [["service.ts", { line: 1, character: 17 }]],
  );
  const refs = await query("findReferences", "service.ts", 0, "load");
  const actual = refs.locations!.map((item) => `${item.file_path}:${item.range?.start.line}`);
  for (const key of ["service.ts:1", "use.ts:2", "use.ts:3", "consumer.tsx:2", "caller.js:2"])
    assert.ok(actual.includes(key), actual.join(", "));
  assert.ok(!actual.includes("unrelated.ts:1"));
  const impl = await query("goToImplementation", "contract.ts", 0, "getUser");
  assert.deepEqual(
    impl.locations?.map((item) => item.file_path),
    ["local.ts", "remote.ts"],
  );
  assert.match((await query("hover", "use.ts", 1, "value")).hover!.text, /123/);
});

const pythonServer: InstalledLspServer = {
  id: "basedpyright",
  basedpyright: true,
  command: process.execPath,
  args: [require.resolve("basedpyright/langserver.index.js"), "--stdio"],
  extensions: { ".py": "python" },
  reuse: false,
};
test("real basedpyright resolves Python definitions, references, inferred types, and external edits", async (t) => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "lcode-real-lsp-py-"));
  const manager = createLspManager([pythonServer]);
  t.after(async () => {
    await manager.close();
    await rm(workspaceRoot, { recursive: true, force: true });
  });
  const files: Record<string, string> = {
    "service.py": "def load(value: int) -> int:\n    return value\n",
    "use.py": "from service import load\nresult = load(123)\n",
  };
  await Promise.all(
    Object.entries(files).map(([name, text]) => writeFile(join(workspaceRoot, name), text)),
  );
  const query = async (operation: LspOperation, filePath: string, line: number, token: string) => {
    const character = files[filePath]!.split("\n")[line]!.indexOf(token);
    assert.ok(character >= 0);
    const start = performance.now();
    const result = await manager.query({
      operation,
      workspaceRoot,
      filePath,
      position: { line, character },
    });
    t.diagnostic(`${operation} ${Math.round(performance.now() - start)} ms`);
    return result;
  };
  const definition = await query("goToDefinition", "use.py", 1, "load");
  assert.deepEqual(
    definition.locations?.map((item) => [item.file_path, item.range?.start]),
    [["service.py", { line: 1, character: 5 }]],
  );
  const refs = await query("findReferences", "service.py", 0, "load");
  assert.ok(
    refs.locations?.some((item) => item.file_path === "use.py" && item.range?.start.line === 2),
  );
  assert.match((await query("hover", "use.py", 1, "result")).hover!.text, /int/);

  // External dependency edit reflects updated return type on the next query
  await writeFile(
    join(workspaceRoot, "service.py"),
    "def load(value: int) -> str:\n    return str(value)\n",
  );
  assert.match((await query("hover", "use.py", 1, "result")).hover!.text, /str/);
});

for (const base of ["ABC", "Protocol"]) {
  test(`Python implementation finds explicit ${base} overrides across files and excludes unrelated methods`, async (t) => {
    const query = await project(t, pythonServer, {
      "contract.py": `from abc import ABC, abstractmethod\nfrom typing import Protocol\nclass Reader(${base}):\n    @abstractmethod\n    def read(self) -> str: ...\n`,
      "local.py":
        "from contract import Reader\nclass Local(Reader):\n    def read(self) -> str: return 'local'\n",
      "remote.py":
        "from contract import Reader as Base\nclass Remote(Base):\n    def read(self) -> str: return 'remote'\n",
      "other.py": "class Other:\n    def read(self) -> int: return 1\n",
    });
    const result = await query("goToImplementation", "contract.py", 4, "read");
    assert.deepEqual(
      result.locations?.map(({ file_path, range }) => [file_path, range?.start]),
      [
        ["local.py", { line: 3, character: 9 }],
        ["remote.py", { line: 3, character: 9 }],
      ],
    );
    // 同步验证 Python impact 也复用 basedpyright 声明排除：基类抽象方法保持 reference，仅子类覆写标为 implementation。
    const impact = await query("impact", "contract.py", 4, "read");
    assert.deepEqual(
      impact.locations?.map(({ file_path, relation }) => [file_path, relation]),
      [
        ["contract.py", "reference"],
        ["local.py", "implementation"],
        ["remote.py", "implementation"],
      ],
    );
  });
}
