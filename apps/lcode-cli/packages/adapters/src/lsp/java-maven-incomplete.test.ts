import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { createLspManager } from "./index.js";
import { prepareJavaLaunch } from "./java-config.js";

const missingJarMockServer = String.raw`
let pending = Buffer.alloc(0);
let openDoc = null;
function send(payload) {
  const body = JSON.stringify({ jsonrpc: "2.0", ...payload });
  process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
}
function handle(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    send({
      id,
      result: {
        capabilities: {
          textDocumentSync: 1,
          definitionProvider: true,
          referencesProvider: true,
          hoverProvider: true,
          documentSymbolProvider: true,
        },
      },
    });
    return;
  }
  if (method === "initialized") {
    send({ method: "language/status", params: { type: "ProjectStatus", message: "OK" } });
    send({ method: "language/status", params: { type: "ServiceReady", message: "ServiceReady" } });
    return;
  }
  if (method === "textDocument/didOpen") {
    openDoc = params.textDocument;
    send({
      method: "textDocument/publishDiagnostics",
      params: {
        uri: openDoc.uri,
        diagnostics: [
          {
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 10 } },
            severity: 1,
            code: "268435846",
            source: "Java",
            message: "The import org.springframework.web cannot be resolved",
          },
        ],
      },
    });
    return;
  }
  if (method === "textDocument/didClose") {
    openDoc = null;
    return;
  }
  if (method === "textDocument/definition" || method === "textDocument/references") {
    send({
      id,
      result: openDoc
        ? [
            {
              uri: openDoc.uri,
              range: { start: { line: 0, character: 6 }, end: { line: 0, character: 17 } },
            },
          ]
        : [],
    });
    return;
  }
  if (method === "textDocument/hover") {
    send({ id, result: { contents: { kind: "markdown", value: "\x60DemoService\x60" } } });
    return;
  }
  if (method === "textDocument/documentSymbol") {
    send({
      id,
      result: [
        {
          name: "DemoService",
          kind: 5,
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 20 } },
          selectionRange: { start: { line: 0, character: 6 }, end: { line: 0, character: 17 } },
        },
      ],
    });
    return;
  }
  if (method === "shutdown") {
    send({ id, result: null });
    return;
  }
  if (method === "exit") process.exit(0);
}
process.stdin.on("data", (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  for (;;) {
    const sep = pending.indexOf("\r\n\r\n");
    if (sep < 0) return;
    const len = Number(pending.subarray(0, sep).toString().split(":")[1]);
    const end = sep + 4 + len;
    if (pending.length < end) return;
    const body = pending.subarray(sep + 4, end).toString("utf8");
    pending = pending.subarray(end);
    handle(JSON.parse(body));
  }
});
`;

test("missing external Maven dependencies mark non-empty diagnostics/hover/definitions partial and switch -data cache to m2e once resolved", async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "lcode-java-cache-switch-")));
  const managers: Array<{ close: () => Promise<void> }> = [];
  t.after(async () => {
    for (const m of managers) await m.close();
    await rm(base, { recursive: true, force: true });
  });

  const home = join(base, "home");
  const repo = join(base, "m2-repo");
  const packsRoot = join(base, "packs");
  const configDir = join(packsRoot, "java/jdtls/config_win");
  const pluginsDir = join(packsRoot, "java/jdtls/plugins");
  const workspaceRoot = join(base, "workspace");
  const srcDir = join(workspaceRoot, "mod-web/src/main/java/demo");
  await Promise.all([
    mkdir(join(home, ".m2"), { recursive: true }),
    mkdir(repo, { recursive: true }),
    mkdir(configDir, { recursive: true }),
    mkdir(pluginsDir, { recursive: true }),
    mkdir(srcDir, { recursive: true }),
  ]);
  await writeFile(
    join(home, ".m2/settings.xml"),
    `<settings><localRepository>${repo}</localRepository></settings>\n`,
  );
  const javaFile = join(srcDir, "DemoService.java");
  const serverScript = join(base, "mock-jdtls.cjs");
  await Promise.all([
    writeFile(serverScript, missingJarMockServer),
    writeFile(
      join(workspaceRoot, "pom.xml"),
      `<project>
        <parent><groupId>org.demo</groupId><artifactId>cloud-parent</artifactId><version>1.0.0</version></parent>
        <groupId>com.acme</groupId><artifactId>acme-root</artifactId><version>1.0.0</version>
        <modules><module>mod-web</module></modules>
      </project>`,
    ),
    writeFile(
      join(workspaceRoot, "mod-web/pom.xml"),
      `<project>
        <parent><groupId>com.acme</groupId><artifactId>acme-root</artifactId><version>1.0.0</version></parent>
        <artifactId>mod-web</artifactId>
        <dependencies>
          <dependency><groupId>org.springframework</groupId><artifactId>spring-web</artifactId><version>6.2.0</version></dependency>
        </dependencies>
      </project>`,
    ),
    writeFile(javaFile, "package demo; public class DemoService {}"),
  ]);

  const env = { USERPROFILE: home, HOME: home };

  // 1. 缺外部父 POM 与 spring-web JAR：采用 synthetic 模式且非空 diagnostics / hover / definition 全标 partial + workspace_incomplete
  const synLaunch = await prepareJavaLaunch({
    packsRoot,
    serverRoot: workspaceRoot,
    configDir,
    pluginsDir,
    launcherJar: "launcher.jar",
    env,
  });
  assert.equal(synLaunch.workspaceIncomplete, true);
  assert.equal(synLaunch.settings.java.import.maven.enabled, false);
  const synDataDir = synLaunch.args[synLaunch.args.indexOf("-data") + 1]!;
  assert.match(basename(dirname(synDataDir)), /-syn-/);
  await synLaunch.cleanup();

  const incompleteManager = createLspManager([
    {
      id: "jdtls",
      command: process.execPath,
      args: [serverScript],
      extensions: { ".java": "java" },
      projectRootMode: "java",
      waitForJava: true,
      allowUnversionedPushDiagnostics: true,
      reuse: true,
      prepare: async (serverRoot) => {
        const prepared = await prepareJavaLaunch({
          packsRoot,
          serverRoot,
          configDir,
          pluginsDir,
          launcherJar: "launcher.jar",
          env,
        });
        return { ...prepared, args: [serverScript] };
      },
    },
  ]);
  managers.push(incompleteManager);

  const diag = await incompleteManager.query({
    workspaceRoot,
    filePath: javaFile,
    operation: "diagnostics",
    position: { line: 0, character: 0 },
  });
  assert.equal(diag.operation, "diagnostics");
  assert.equal(diag.diagnostics?.length, 1);
  assert.equal(diag.status, "partial");
  assert.deepEqual(diag.reasons, ["workspace_incomplete"]);

  const hover = await incompleteManager.query({
    workspaceRoot,
    filePath: javaFile,
    operation: "hover",
    position: { line: 0, character: 27 },
  });
  assert.equal(hover.status, "partial");
  assert.deepEqual(hover.reasons, ["workspace_incomplete"]);

  const def = await incompleteManager.query({
    workspaceRoot,
    filePath: javaFile,
    operation: "goToDefinition",
    position: { line: 0, character: 27 },
  });
  assert.equal(def.operation, "goToDefinition");
  assert.equal(def.locations?.length, 1);
  assert.equal(def.status, "partial");
  assert.deepEqual(def.reasons, ["workspace_incomplete"]);

  const sym = await incompleteManager.query({
    workspaceRoot,
    filePath: javaFile,
    operation: "documentSymbol",
    position: { line: 0, character: 0 },
  });
  assert.equal(sym.status, "ok");
  await incompleteManager.close();

  // 2. Maven 依赖下载完成后：自动切换至全新 -m2e/data 持久化目录、启用原生 m2e 并清理旧 -syn-* 缓存
  for (const rel of [
    "org/apache/maven/plugins/maven-resources-plugin/3.3.1/maven-resources-plugin-3.3.1.jar",
    "org/apache/maven/plugins/maven-compiler-plugin/3.13.0/maven-compiler-plugin-3.13.0.jar",
    "org/demo/cloud-parent/1.0.0/cloud-parent-1.0.0.pom",
    "org/springframework/spring-web/6.2.0/spring-web-6.2.0.jar",
  ]) {
    const full = join(repo, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, rel.endsWith(".pom") ? "<project/>" : "jar");
  }

  const m2eLaunch = await prepareJavaLaunch({
    packsRoot,
    serverRoot: workspaceRoot,
    configDir,
    pluginsDir,
    launcherJar: "launcher.jar",
    env,
  });
  assert.equal(m2eLaunch.workspaceIncomplete, undefined);
  assert.equal(m2eLaunch.settings.java.import.maven.enabled, true);
  const m2eDataDir = m2eLaunch.args[m2eLaunch.args.indexOf("-data") + 1]!;
  assert.match(basename(dirname(m2eDataDir)), /-m2e$/);
  assert.notEqual(m2eDataDir, synDataDir);
  await m2eLaunch.cleanup();

  const cacheEntries = await readdir(join(packsRoot, "java/.cache"));
  assert.equal(
    cacheEntries.some((name) => name.includes("-syn-")),
    false,
    `stale synthetic cache must be pruned after switching to m2e: ${JSON.stringify(cacheEntries)}`,
  );
});
