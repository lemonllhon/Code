import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { dirname, join } from "node:path";
import { bundledServers } from "./discovery.js";
import { optionalServers } from "./optional.js";
import { createLspManager } from "./index.js";
import type { LspOperation } from "@lcode/shared";

const servers = [
  ...(await bundledServers(process.env)),
  ...(await optionalServers(join(homedir(), ".lcode", "language-servers"), process.env)),
];
const ts = "function lookup(x:number){return x;}\nconst obj={lookup};\nobj.lookup(1);";
const js = ts.replace(":number", "");
const view = "const view=<div>{obj.lookup(1)}</div>;";
const fixtures: Record<string, string> = {
  "main.ts": ts,
  "main.js": js,
  "main.tsx": ts.replace("obj.lookup(1);", view),
  "main.jsx": js.replace("obj.lookup(1);", view),
  "main.py": "class A:\n    def lookup(self,x:int): return x\nobj=A()\nobj.lookup(1)",
  "main.vue": '<script setup lang="ts">\n' + ts + "\n</script>",
  "main.go":
    "package main\ntype A struct{}\nfunc (a A) lookup(x int)int{return x}\nfunc main(){obj:=A{};obj.lookup(1)}",
  "src/lib.rs":
    "struct A;\nimpl A {fn lookup(&self,x:i32)->i32{x}}\nfn main(){let obj=A;obj.lookup(1);}",
  "main.cpp":
    "struct A {int lookup(int);};\nint A::lookup(int x){return x;}\nint main(){A obj;return obj.lookup(1);}",
  "main.php":
    "<?php class A {public function lookup(int $x): int{return $x;}}\n$obj=new A();$obj->lookup(1);",
  "A.java": "public class A {int lookup(int x){return x;} int use(){return this.lookup(1);}}",
  "A.cs": "public class A {int lookup(int x){return x;} int use(){return this.lookup(1);}}",
  "main.dart": "class A {int lookup(int x)=>x; int use()=>this.lookup(1);}",
  "main.yaml": "defaults: &lookup\n  retries: 2\nservice: *lookup",
  "pom.xml": [
    "<project>",
    "<modelVersion>4.0.0</modelVersion>",
    "<groupId>demo</groupId><artifactId>app</artifactId><version>1</version>",
    "<properties><lookup>1</lookup></properties>",
    "<dependencies><dependency><groupId>demo</groupId><artifactId>lib</artifactId>",
    "<version>${lookup}</version></dependency></dependencies>",
    "</project>",
  ].join("\n"),
};
for (const [filePath, text] of Object.entries(fixtures)) {
  const server = servers.find((s) => s.extensions["." + filePath.split(".").at(-1)]);
  if (!server) {
    console.info(filePath, "missing");
    continue;
  }
  const workspaceRoot = await mkdtemp(join(tmpdir(), "agent-matrix-"));
  const manager = createLspManager([server]);
  try {
    await mkdir(dirname(join(workspaceRoot, filePath)), { recursive: true });
    await writeFile(join(workspaceRoot, filePath), text);
    if (filePath.endsWith(".rs"))
      await writeFile(
        join(workspaceRoot, "Cargo.toml"),
        '[package]\nname="matrix"\nversion="0.1.0"\nedition="2021"',
      );
    if (filePath.endsWith(".go"))
      await writeFile(join(workspaceRoot, "go.mod"), "module example.test/matrix\ngo 1.22\n");
    const lines = text.split("\n");
    const line = lines.findLastIndex((value) => value.includes("lookup"));
    const character = lines[line]!.lastIndexOf("lookup");
    const states: Record<string, unknown> = {};
    for (const operation of [
      "goToDefinition",
      "goToDefinition",
      "findReferences",
      "hover",
      "documentSymbol",
      "goToDeclaration",
      "signatureHelp",
      "listMembers",
      "previewRename",
      "codeActions",
      "workspaceDiagnostics",
    ] satisfies LspOperation[]) {
      const start = performance.now();
      const key =
        operation === "goToDefinition" && states[operation] ? "repeatDefinition" : operation;
      try {
        const result = await manager.query(
          {
            workspaceRoot,
            filePath,
            operation,
            position:
              operation === "workspaceDiagnostics"
                ? { line: 0, character: 0 }
                : {
                    line,
                    character:
                      operation === "signatureHelp" && lines[line]!.includes("lookup(")
                        ? character + 7
                        : character,
                  },
            query: operation === "previewRename" ? "fetchValue" : undefined,
          },
          { signal: AbortSignal.timeout(35000) },
        );
        states[key] = {
          status: result.status,
          ms: Math.round(performance.now() - start),
          bytes: Buffer.byteLength(JSON.stringify(result)),
          count: result.locations?.length,
          reasons: result.reasons,
        };
      } catch (error) {
        states[key] = String((error as { code?: string }).code ?? "error");
      }
    }
    // 正常代码上的空建议无法区分未命中和服务不支持。再用独立错误样例检验诊断及修复。
    const broken = filePath.endsWith(".yaml")
      ? "lookup: ["
      : filePath.endsWith(".xml")
        ? "<lookup>"
        : text.replace(/lookup\(1\)/, "lookupp(1)");
    // Java、C# 的声明与调用可能在同一行。按错误词重算坐标，避免选中正常声明或沿用配置文件旧行号。
    const token = text.includes("lookup(1)") ? "lookupp" : "lookup";
    const brokenLines = broken.split("\n");
    const errorLine = brokenLines.findIndex((value) => value.includes(token));
    assert.ok(errorLine >= 0, filePath);
    const errorPosition = { line: errorLine, character: brokenLines[errorLine]!.indexOf(token) };
    assert.equal(
      brokenLines[errorLine]!.slice(
        errorPosition.character,
        errorPosition.character + token.length,
      ),
      token,
      filePath,
    );
    await writeFile(join(workspaceRoot, filePath), broken);
    manager.notifyFilesChanged?.([join(workspaceRoot, filePath)], workspaceRoot);
    for (const operation of ["diagnostics", "codeActions", "workspaceDiagnostics"] as const) {
      try {
        const result = await manager.query(
          {
            workspaceRoot,
            filePath,
            operation,
            position: operation === "codeActions" ? errorPosition : { line: 0, character: 0 },
          },
          { signal: AbortSignal.timeout(35000) },
        );
        states["errorSample_" + operation] = result.status;
        if (result.reasons) states["errorSample_" + operation + "_reasons"] = result.reasons;
        if (result.preview) states.errorSample_actions = result.preview.text;
        if (result.workspace) states.errorSample_files = result.workspace.files;
      } catch (error) {
        states["errorSample_" + operation] = String((error as { code?: string }).code ?? "error");
      }
    }
    console.info(server.id, JSON.stringify({ filePath, ...states }));
  } finally {
    await manager.close();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5 });
  }
}
