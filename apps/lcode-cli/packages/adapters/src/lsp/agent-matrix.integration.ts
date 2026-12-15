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
    const states: Record<string, string> = {};
    for (const operation of [
      "goToDeclaration",
      "signatureHelp",
      "listMembers",
      "previewRename",
      "codeActions",
      "workspaceDiagnostics",
    ] satisfies LspOperation[]) {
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
        states[operation] = result.status;
      } catch (error) {
        states[operation] = String((error as { code?: string }).code ?? "error");
      }
    }
    console.info(server.id, JSON.stringify(states));
  } finally {
    await manager.close();
    await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5 });
  }
}
