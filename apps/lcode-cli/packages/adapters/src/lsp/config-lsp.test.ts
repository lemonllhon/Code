import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { stageConfigServers } from "../../../../../../scripts/config-lsp/index.mjs";
import { createLspManager } from "./index.js";

test("built-in YAML and XML language servers support symbols, diagnostics, hover, definitions, and references", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-config-lsp-")));
  const staged = join(root, ".staged-servers");

  const manifestEntries = await stageConfigServers(staged);
  assert.deepEqual(
    manifestEntries.map((s: { id: string }) => s.id),
    ["yaml", "xml"],
  );

  const appYaml = join(root, "application.yaml");
  await writeFile(
    appYaml,
    [
      "defaults: &defaultRoute",
      "  stripPrefix: 1",
      "spring:",
      "  application:",
      "    name: demo-cloud-gateway",
      "  cloud:",
      "    gateway:",
      "      routes:",
      "        - id: upms-route",
      "          uri: lb://demo-cloud-upms",
      "          filters: *defaultRoute",
      "",
    ].join("\n"),
    "utf8",
  );

  const parentPom = join(root, "pom.xml");
  const subDir = join(root, "module-upms");
  await mkdir(subDir, { recursive: true });
  const childPom = join(subDir, "pom.xml");
  const mapperXml = join(subDir, "UserMapper.xml");

  await writeFile(
    parentPom,
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<project>",
      "  <groupId>com.example.demo</groupId>",
      "  <artifactId>demo-cloud</artifactId>",
      "  <packaging>pom</packaging>",
      "  <modules>",
      "    <module>module-upms</module>",
      "  </modules>",
      "  <properties>",
      "    <demo.version>3.5.6</demo.version>",
      "  </properties>",
      "</project>",
      "",
    ].join("\n"),
    "utf8",
  );

  await writeFile(
    childPom,
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<project>",
      "  <artifactId>module-upms</artifactId>",
      "  <dependencies>",
      "    <dependency>",
      "      <groupId>com.example.demo</groupId>",
      "      <artifactId>demo-core</artifactId>",
      "      <version>${demo.version}</version>",
      "    </dependency>",
      "  </dependencies>",
      "</project>",
      "",
    ].join("\n"),
    "utf8",
  );

  await writeFile(
    mapperXml,
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<mapper namespace="com.example.demo.UserMapper">',
      '  <resultMap id="BaseResultMap" type="SysUser" />',
      '  <select id="findByUsername" resultMap="BaseResultMap">SELECT * FROM sys_user</select>',
      "</mapper>",
      "",
    ].join("\n"),
    "utf8",
  );

  const manager = createLspManager([
    {
      id: "yaml",
      command: process.execPath,
      args: [resolve(staged, "yaml/lib/server.cjs"), "--stdio"],
      extensions: { ".yaml": "yaml", ".yml": "yaml" },
      reuse: true,
    },
    {
      id: "xml",
      command: process.execPath,
      args: [resolve(staged, "xml/lib/server.cjs"), "--stdio"],
      extensions: { ".xml": "xml", ".pom": "xml" },
      reuse: true,
    },
  ]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true });
  });

  // 1. YAML documentSymbol, diagnostics, hover, anchor definition & references, workspaceSymbol
  const yamlSyms = await manager.query({
    workspaceRoot: root,
    filePath: appYaml,
    operation: "documentSymbol",
    position: { line: 0, character: 0 },
  });
  assert.equal(yamlSyms.status, "ok");
  assert.ok(yamlSyms.locations?.some((l) => l.name?.includes("spring.cloud.gateway.routes")));
  assert.ok(yamlSyms.locations?.some((l) => l.name?.includes("[0] upms-route")));

  const yamlDiag = await manager.query({
    workspaceRoot: root,
    filePath: appYaml,
    operation: "diagnostics",
    position: { line: 0, character: 0 },
  });
  assert.equal(yamlDiag.status, "empty");

  const yamlHover = await manager.query({
    workspaceRoot: root,
    filePath: appYaml,
    operation: "hover",
    position: { line: 4, character: 5 },
  });
  assert.equal(yamlHover.status, "ok");
  assert.match(yamlHover.hover?.text ?? "", /spring\.application\.name/);
  assert.match(yamlHover.hover?.text ?? "", /demo-cloud-gateway/);

  const yamlUriHover = await manager.query({
    workspaceRoot: root,
    filePath: appYaml,
    operation: "hover",
    position: { line: 9, character: 11 },
  });
  assert.match(yamlUriHover.hover?.text ?? "", /spring\.cloud\.gateway\.routes\[0\]\.uri/);

  const yamlAliasDef = await manager.query({
    workspaceRoot: root,
    filePath: appYaml,
    operation: "goToDefinition",
    position: { line: 10, character: 21 },
  });
  assert.equal(yamlAliasDef.status, "ok");
  assert.equal(yamlAliasDef.locations?.[0]?.range?.start.line, 1);

  const yamlAliasRefs = await manager.query({
    workspaceRoot: root,
    filePath: appYaml,
    operation: "findReferences",
    position: { line: 10, character: 21 },
  });
  assert.equal(yamlAliasRefs.status, "ok");
  assert.equal(yamlAliasRefs.locations?.length, 2);

  const yamlWs = await manager.query({
    workspaceRoot: root,
    filePath: appYaml,
    operation: "workspaceSymbol",
    query: "gateway.routes",
    position: { line: 0, character: 0 },
  });
  assert.equal(yamlWs.status, "ok");
  assert.ok(yamlWs.locations?.some((l) => l.file_path === "application.yaml"));

  // Broken YAML reports exact syntax/duplicate-key diagnostics
  const badYaml = join(root, "broken.yaml");
  await writeFile(badYaml, "server:\n  port: 8080\n  port: 9090\n", "utf8");
  const badYamlDiag = await manager.query({
    workspaceRoot: root,
    filePath: badYaml,
    operation: "diagnostics",
    position: { line: 0, character: 0 },
  });
  assert.equal(badYamlDiag.status, "ok");
  assert.ok((badYamlDiag.diagnostics?.length ?? 0) >= 1);

  // Spring Boot / Maven @...@ resource-filtering placeholders produce 0 false errors and keep raw hover preview
  const mavenYaml = join(root, "application-maven.yaml");
  await writeFile(
    mavenYaml,
    [
      "spring:",
      "  application:",
      "    name: @artifactId@ # from pom.xml",
      "  profiles:",
      "    active: @environment.active@",
      "",
    ].join("\n"),
    "utf8",
  );
  const mavenYamlDiag = await manager.query({
    workspaceRoot: root,
    filePath: mavenYaml,
    operation: "diagnostics",
    position: { line: 0, character: 0 },
  });
  assert.equal(mavenYamlDiag.status, "empty");

  const mavenYamlHover = await manager.query({
    workspaceRoot: root,
    filePath: mavenYaml,
    operation: "hover",
    position: { line: 2, character: 5 },
  });
  assert.equal(mavenYamlHover.status, "ok");
  assert.match(mavenYamlHover.hover?.text ?? "", /@artifactId@/);

  // Negative control: unclosed leading @ token must still report a YAML parse error
  const unclosedAtYaml = join(root, "unclosed-at.yaml");
  await writeFile(unclosedAtYaml, "spring:\n  name: @unclosed_token\n", "utf8");
  const unclosedAtDiag = await manager.query({
    workspaceRoot: root,
    filePath: unclosedAtYaml,
    operation: "diagnostics",
    position: { line: 0, character: 0 },
  });
  assert.equal(unclosedAtDiag.status, "ok");
  assert.ok((unclosedAtDiag.diagnostics?.length ?? 0) >= 1);

  // 2. XML / Maven POM documentSymbol, cross-POM ${property} definition/references/hover, <module> jump, MyBatis resultMap jump, diagnostics
  const pomSyms = await manager.query({
    workspaceRoot: root,
    filePath: childPom,
    operation: "documentSymbol",
    position: { line: 0, character: 0 },
  });
  assert.equal(pomSyms.status, "ok");
  assert.ok(
    pomSyms.locations?.some((l) => l.name?.includes("com.example.demo:demo-core")),
  );

  const propDef = await manager.query({
    workspaceRoot: root,
    filePath: childPom,
    operation: "goToDefinition",
    position: { line: 7, character: 18 },
  });
  assert.equal(propDef.status, "ok");
  assert.equal(propDef.locations?.[0]?.file_path, "pom.xml");
  assert.equal(propDef.locations?.[0]?.range?.start.line, 10);

  const propHover = await manager.query({
    workspaceRoot: root,
    filePath: childPom,
    operation: "hover",
    position: { line: 7, character: 18 },
  });
  assert.equal(propHover.status, "ok");
  assert.match(propHover.hover?.text ?? "", /3\.5\.6/);

  const propRefs = await manager.query({
    workspaceRoot: root,
    filePath: parentPom,
    operation: "findReferences",
    position: { line: 9, character: 8 },
  });
  assert.equal(propRefs.status, "ok");
  assert.equal(propRefs.locations?.length, 2);

  const moduleJump = await manager.query({
    workspaceRoot: root,
    filePath: parentPom,
    operation: "goToDefinition",
    position: { line: 6, character: 14 },
  });
  assert.equal(moduleJump.status, "ok");
  assert.equal(moduleJump.locations?.[0]?.file_path, "module-upms/pom.xml");

  const mapperJump = await manager.query({
    workspaceRoot: root,
    filePath: mapperXml,
    operation: "goToDefinition",
    position: { line: 3, character: 44 },
  });
  assert.equal(mapperJump.status, "ok");
  assert.equal(mapperJump.locations?.[0]?.range?.start.line, 3);

  const brokenXml = join(root, "broken.xml");
  await writeFile(brokenXml, "<project><dependencies></project>", "utf8");
  const brokenXmlDiag = await manager.query({
    workspaceRoot: root,
    filePath: brokenXml,
    operation: "diagnostics",
    position: { line: 0, character: 0 },
  });
  assert.equal(brokenXmlDiag.status, "ok");
  assert.ok(brokenXmlDiag.diagnostics?.some((d) => d.code === "xml_tag_mismatch"));
});
