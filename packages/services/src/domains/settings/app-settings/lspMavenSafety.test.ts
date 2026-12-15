import assert from "node:assert/strict";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import test, { type TestContext } from "node:test";
import { discoverMavenSettingsAndRepo, inspectMavenReactorDetail } from "./lspMavenInspect.js";
import { prepareSafeMavenInputs } from "./lspMavenSafety.js";

async function fixture(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "lcode-maven-inputs-")));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const root = join(home, "workspace");
  const cwd = join(home, "isolated");
  const repo = join(home, "cache", "repository");
  const file = join(root, "pom.xml");
  await Promise.all([mkdir(root), mkdir(cwd), mkdir(join(home, ".m2"))]);
  await writeFile(file, "<project/>");
  const discover = async (path: string) => {
    await writeFile(
      join(home, ".m2", "settings.xml"),
      `<settings><localRepository>${path}</localRepository></settings>`,
    );
    return discoverMavenSettingsAndRepo(root, { HOME: home, USERPROFILE: home });
  };
  return { home, root, file, cwd, repo, discover };
}

test("Maven repository rejects junctions into the project including missing suffixes", async (t) => {
  const { root, repo, discover } = await fixture(t);
  await symlink(root, dirname(repo), "junction");
  assert.equal(await discover(repo), undefined);
  assert.equal(await discover(dirname(repo)), undefined);
});

test("Maven repository canonicalizes an external ancestor without creating the cache", async (t) => {
  const { home, repo, discover } = await fixture(t);
  const external = join(home, "external");
  await mkdir(external);
  await symlink(external, dirname(repo), "junction");
  assert.equal((await discover(repo))?.localRepoDir, join(external, "repository"));
  assert.deepEqual(await readdir(external), []);
  await rm(external, { recursive: true });
  assert.equal(await discover(repo), undefined);
  await writeFile(external, "not a directory");
  assert.equal(await discover(external), undefined);
  assert.equal(await discover("relative/cache"), undefined);
});

test("read-only checks cannot satisfy a parent from outside the checked list", async (t) => {
  const { home, file, repo } = await fixture(t);
  await writeFile(join(home, "pom.xml"), "<project/>");
  await writeFile(
    file,
    `<project><parent><groupId>example</groupId><artifactId>base</artifactId>
    <version>1</version><relativePath>../pom.xml</relativePath></parent></project>`,
  );
  const detail = await inspectMavenReactorDetail([file], repo);
  assert.ok(detail.missingExamples.includes("example:base:1"));
});

test("snapshots only checked POMs, preserving parent, module and dependency resolution", async (t) => {
  const { root, cwd, repo } = await fixture(t);
  const base = join(root, "backend");
  const file = join(base, "pom.xml");
  const parent = `<?xml version="1.0" encoding="UTF-8"?>
    <project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
      <!-- <module>../not-a-module</module> -->
      <parent><artifactId>upstream</artifactId><relativePath/></parent>
      <modules><module>lib</module><module>app/pom.xml</module></modules>
      <properties><lib.version>1.0</lib.version></properties>
      <build><plugins><plugin><extensions>false</extensions></plugin></plugins></build>
    </project>`;
  const child = `<project><parent><relativePath>../pom.xml</relativePath></parent>
    <dependencies><dependency><artifactId>lib</artifactId><version>\${lib.version}</version></dependency></dependencies>
  </project>`;
  for (const dir of ["lib", "app", ".mvn", "target"]) {
    await mkdir(join(base, dir), { recursive: true });
  }
  await writeFile(file, parent);
  await writeFile(join(base, "app/pom.xml"), child);
  await writeFile(
    join(base, "lib/pom.xml"),
    "<project><parent><artifactId>base</artifactId></parent></project>",
  );
  await writeFile(join(base, ".mvn/extensions.xml"), "<extensions/>");
  await writeFile(join(base, "target/pom.xml"), "<project/>");
  await writeFile(join(base, "mvnw"), "ignored");
  const result = await prepareSafeMavenInputs(root, file, cwd, repo);
  assert.ok(result);
  assert.equal(result.localRepoDir, repo);
  assert.ok(relative(cwd, result.file).split(sep).length >= 2);
  assert.ok(result.file.startsWith(cwd + sep));
  const snapshot = dirname(result.file);
  assert.deepEqual((await readdir(snapshot)).sort(), ["app", "lib", "pom.xml"]);
  await writeFile(file, "<project/>");
  assert.equal(await readFile(result.file, "utf8"), parent);
  assert.equal(await readFile(join(snapshot, "app/pom.xml"), "utf8"), child);
});

test("rejects unsafe reactor references and extensions, including dormant profiles", async (t) => {
  const { home, root, file, repo } = await fixture(t);
  await writeFile(join(home, "pom.xml"), "<project/>");
  await symlink(home, join(root, "linked"), "junction");
  await mkdir(join(root, "hard"));
  await link(join(home, "pom.xml"), join(root, "hard/pom.xml"));
  await mkdir(join(root, "lib"));
  await writeFile(join(root, "lib/pom.xml"), "<project/>");
  for (const body of [
    ...["../", "linked", "hard", "missing", "${dir}", "&#46;&#46;/", "..\\x", home].map(
      (path) => `<modules><module>${path}</module></modules>`,
    ),
    "<profiles><profile><subprojects><subproject>../app</subproject></subprojects></profile></profiles>",
    "<parent><relativePath>../pom.xml</relativePath></parent>",
    "<parent><relativePath>${path}</relativePath></parent>",
    "<build><extensions><extension><artifactId>ext</artifactId></extension></extensions></build>",
    ...["true", "tr<!-- -->ue", "&#116;rue", "${enabled}", "<![CDATA[true]]>"].map(
      (value) =>
        `<build><plugins><plugin><extensions>${value}</extensions></plugin></plugins></build>`,
    ),
    "<repositories><repository><url>file:///data</url></repository></repositories>",
    "<pluginRepositories><pluginRepository><url>${scheme}:/data</url></pluginRepository></pluginRepositories>",
    "<profiles><profile><activation><file><exists>../x</exists></file></activation></profile></profiles>",
    "<dependencies><dependency><systemPath>/x</systemPath></dependency></dependencies>",
    "<modules><module>lib</modules>",
    "<m:module>../pom.xml</m:module>",
  ]) {
    await writeFile(file, `<project>${body}</project>`);
    const cwd = await mkdtemp(join(home, "run-"));
    assert.equal(await prepareSafeMavenInputs(root, file, cwd, repo), undefined, body);
  }
});

test("checks nested POM bytes, encoding and XML declarations before admitting the reactor", async (t) => {
  const { home, root, file, repo } = await fixture(t);
  await mkdir(join(root, "lib"));
  await writeFile(file, "<project><modules><module>lib</module></modules></project>");
  for (const content of [
    '<!DOCTYPE project [<!ENTITY x "true">]><project/>',
    '<?xml version="1.0" encoding="UTF-16"?><project/>',
    Buffer.from("<project/>", "utf16le"),
    "<project>" + " ".repeat(1024 * 1024) + "</project>",
    "<project><build><extensions><extension/></extensions></build></project>",
    "<project><parent><relativePath>../../pom.xml</relativePath></parent></project>",
  ]) {
    await writeFile(join(root, "lib/pom.xml"), content);
    const cwd = await mkdtemp(join(home, "run-"));
    assert.equal(await prepareSafeMavenInputs(root, file, cwd, repo), undefined);
  }
});

test("rechecks admission after discovery and never writes to a workspace cwd", async (t) => {
  const { home, root, file, cwd, repo, discover } = await fixture(t);
  const settings = await discover(repo);
  assert.ok(settings);
  await writeFile(join(home, "pom.xml"), "<project/>");
  assert.equal(await prepareSafeMavenInputs(root, join(home, "pom.xml"), cwd, repo), undefined);
  assert.equal(await prepareSafeMavenInputs(root, file, root, repo), undefined);
  assert.equal(await prepareSafeMavenInputs(root, file, cwd, repo, AbortSignal.abort()), undefined);
  assert.deepEqual(await readdir(root), ["pom.xml"]);
  await symlink(root, dirname(repo), "junction");
  assert.equal(await prepareSafeMavenInputs(root, file, cwd, settings.localRepoDir), undefined);
});
