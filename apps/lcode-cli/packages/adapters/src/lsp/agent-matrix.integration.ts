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
const fixtures: Record<string, string> = {
  "main.ts": ts,
  "main.tsx": ts,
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
  "main.yaml": "lookup: 1",
  "main.xml": "<lookup>1</lookup>",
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
    await writeFile(join(workspaceRoot, filePath), broken);
    manager.notifyFilesChanged?.([join(workspaceRoot, filePath)], workspaceRoot);
    for (const operation of ["diagnostics", "codeActions"] as const) {
      try {
        const result = await manager.query(
          {
            workspaceRoot,
            filePath,
            operation,
            position:
              operation === "diagnostics"
                ? { line: 0, character: 0 }
                : { line, character: broken.split("\n")[line]!.indexOf("lookup") },
          },
          { signal: AbortSignal.timeout(35000) },
        );
        states["errorSample_" + operation] = result.status;
      } catch (error) {
        states["errorSample_" + operation] = String((error as { code?: string }).code ?? "error");
      }
    }
    console.info(server.id, JSON.stringify(states));
  } finally {
    await manager.close();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5 });
  }
}
