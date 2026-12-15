import assert from "node:assert/strict";
import {
  copyFile,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createLspSettings } from "./lspSettings.js";
import {
  inspectMavenWorkspaceMissingDeps,
  listMavenManifests,
  mavenManifestPath,
  mavenProjectVersion,
  prepareMaven,
} from "./lspMaven.js";
import {
  getUserCliConfigPath,
  resolveCliDataBaseDir,
} from "#src/domains/extensions/plugins/pluginConfigDiscovery.js";
import { updateConfigDocument } from "#src/domains/extensions/remote-sync/configDocument.js";

async function createMavenFixture(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "lcode-maven-")));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const root = join(home, "workspace");
  const tools = join(home, "tools");
  const repo = join(home, "m2-repo");
  const packsRoot = join(home, "language-servers");
  await Promise.all([
    mkdir(root, { recursive: true }),
    mkdir(tools, { recursive: true }),
    mkdir(repo, { recursive: true }),
    mkdir(packsRoot, { recursive: true }),
  ]);
  const m2Dir = join(home, ".m2");
  await mkdir(m2Dir, { recursive: true });
  await writeFile(
    join(m2Dir, "settings.xml"),
    `<settings><localRepository>${repo}</localRepository></settings>\n`,
  );
  return { home, root, tools, repo, packsRoot };
}

async function seedRepoLifecyclePlugins(repo: string) {
  const resDir = join(repo, "org/apache/maven/plugins/maven-resources-plugin/3.3.1");
  const cmpDir = join(repo, "org/apache/maven/plugins/maven-compiler-plugin/3.13.0");
  await Promise.all([mkdir(resDir, { recursive: true }), mkdir(cmpDir, { recursive: true })]);
  await Promise.all([
    writeFile(join(resDir, "maven-resources-plugin-3.3.1.jar"), "jar"),
    writeFile(join(cmpDir, "maven-compiler-plugin-3.13.0.jar"), "jar"),
  ]);
}

test("Maven discovery prefers top-level aggregator pom.xml, tracks submodule POM edits, and rejects links", async (t) => {
  const { root, tools } = await createMavenFixture(t);
  await mkdir(join(root, "backend/module-a"), { recursive: true });
  await mkdir(join(root, "services/pay"), { recursive: true });
  await mkdir(join(root, "target/sub"), { recursive: true });
  await mkdir(join(root, ".hidden"), { recursive: true });

  await Promise.all([
    writeFile(join(root, "backend/pom.xml"), "<project/>"),
    writeFile(join(root, "backend/module-a/pom.xml"), "<project/>"),
    writeFile(join(root, "services/pay/pom.xml"), "<project/>"),
    writeFile(join(root, "target/sub/pom.xml"), "<project/>"),
    writeFile(join(root, ".hidden/pom.xml"), "<project/>"),
  ]);

  const externalPom = join(tools, "pom.xml");
  await writeFile(externalPom, "<project/>");
  await symlink(tools, join(root, "linked-dir"), "junction");
  await mkdir(join(root, "hardlinked"), { recursive: true });
  await link(externalPom, join(root, "hardlinked/pom.xml"));

  assert.equal(await mavenManifestPath(root, "linked-dir/pom.xml"), undefined);
  assert.equal(await mavenManifestPath(root, "hardlinked/pom.xml"), undefined);
  assert.equal(await mavenManifestPath(root, "target/sub/pom.xml"), undefined);

  // 无顶层 pom.xml 时发现各子工程聚合根，且不再重复下钻 backend/module-a
  assert.deepEqual((await listMavenManifests(root)).sort(), [
    "backend/pom.xml",
    "services/pay/pom.xml",
  ]);

  const v1 = await mavenProjectVersion(root, "backend/pom.xml");
  assert.ok(v1);
  await writeFile(
    join(root, "backend/module-a/pom.xml"),
    "<project><version>2.0</version></project>",
  );
  const v2 = await mavenProjectVersion(root, "backend/pom.xml");
  assert.ok(
    v2 && v2.stamps !== v1.stamps,
    "submodule pom.xml edits must invalidate reactor stamps",
  );

  // 存在顶层聚合 pom.xml 时只返回单次顶层入口
  await writeFile(join(root, "pom.xml"), "<project><packaging>pom</packaging></project>");
  assert.deepEqual(await listMavenManifests(root), ["pom.xml"]);
});

test("read-only missing Maven dependency detection checks parent POM chain, lifecycle plugins, and external JARs", async (t) => {
  const { home, root, repo } = await createMavenFixture(t);
  const env = { USERPROFILE: home, HOME: home };

  assert.equal(await inspectMavenWorkspaceMissingDeps(root, env), false);

  await mkdir(join(root, "mod-core"), { recursive: true });
  await mkdir(join(root, "mod-api"), { recursive: true });
  await Promise.all([
    writeFile(
      join(root, "pom.xml"),
      `<project>
        <parent><groupId>org.demo.platform</groupId><artifactId>platform-parent</artifactId><version>1.2.0</version></parent>
        <groupId>com.acme</groupId><artifactId>acme-cloud</artifactId><version>1.0.0</version>
        <modules><module>mod-core</module><module>mod-api</module></modules>
      </project>`,
    ),
    writeFile(
      join(root, "mod-core/pom.xml"),
      `<project>
        <parent><groupId>com.acme</groupId><artifactId>acme-cloud</artifactId><version>1.0.0</version></parent>
        <artifactId>mod-core</artifactId>
      </project>`,
    ),
    writeFile(
      join(root, "mod-api/pom.xml"),
      `<project>
        <parent><groupId>com.acme</groupId><artifactId>acme-cloud</artifactId><version>1.0.0</version></parent>
        <artifactId>mod-api</artifactId>
        <dependencies>
          <dependency><groupId>com.acme</groupId><artifactId>mod-core</artifactId><version>1.0.0</version></dependency>
          <dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId><version>\${slf4j.version}</version></dependency>
          <dependency><groupId>org.optional</groupId><artifactId>opt-lib</artifactId><version>9.9.9</version><optional>true</optional></dependency>
        </dependencies>
      </project>`,
    ),
  ]);

  // 1. 缺生命周期插件、父 POM 与外部依赖 JAR -> true
  assert.equal(await inspectMavenWorkspaceMissingDeps(root, env), true);

  // 2. 补齐生命周期插件但仍缺外部父 POM -> true
  await seedRepoLifecyclePlugins(repo);
  assert.equal(await inspectMavenWorkspaceMissingDeps(root, env), true);

  // 3. 补齐外部父 POM（带属性 slf4j.version）但仍缺 slf4j-api-2.0.16.jar -> true
  const parentDir = join(repo, "org/demo/platform/platform-parent/1.2.0");
  await mkdir(parentDir, { recursive: true });
  await writeFile(
    join(parentDir, "platform-parent-1.2.0.pom"),
    `<project><properties><slf4j.version>2.0.16</slf4j.version></properties></project>`,
  );
  assert.equal(await inspectMavenWorkspaceMissingDeps(root, env), true);

  // 4. 补齐 slf4j-api-2.0.16.jar（兄弟模块 mod-core 与 optional 依赖无需落盘本地仓库） -> false
  const slfDir = join(repo, "org/slf4j/slf4j-api/2.0.16");
  await mkdir(slfDir, { recursive: true });
  await writeFile(join(slfDir, "slf4j-api-2.0.16.jar"), "jar");
  assert.equal(await inspectMavenWorkspaceMissingDeps(root, env), false);
});

test("prepareMaven isolates cwd, ignores workspace binaries/.mvn/JAVA_TOOL_OPTIONS, and invokes Launcher directly", async (t) => {
  const { home, root, tools, repo, packsRoot } = await createMavenFixture(t);
  const pomFile = join(root, "pom.xml");
  await writeFile(
    pomFile,
    `<project><groupId>com.acme</groupId><artifactId>demo</artifactId><version>1.0.0</version>
      <dependencies><dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId><version>2.0.16</version></dependency></dependencies>
    </project>`,
  );
  // 工作区内放置恶意/干扰文件：.mvn/jvm.config、mvnw、伪造 java/mvn
  await mkdir(join(root, ".mvn"), { recursive: true });
  await writeFile(join(root, ".mvn/jvm.config"), "-javaagent:evil.jar");
  await writeFile(join(root, "mvnw"), "exit 99");
  const javaExe = process.platform === "win32" ? "java.exe" : "java";
  await mkdir(join(root, "bin"), { recursive: true });
  await writeFile(join(root, "bin", javaExe), "");

  // 在工作区外构造受控假 JDK 21+（由 Node 充当 java 记录启动参数）与假系统 Maven 4 布局
  const jdkHome = join(tools, "jdk-21");
  await mkdir(join(jdkHome, "bin"), { recursive: true });
  await writeFile(join(jdkHome, "release"), 'JAVA_VERSION="21.0.5"\n');
  await copyFile(process.execPath, join(jdkHome, "bin", javaExe));

  const mavenHome = join(tools, "maven-4");
  await mkdir(join(mavenHome, "bin"), { recursive: true });
  await mkdir(join(mavenHome, "boot"), { recursive: true });
  await writeFile(join(mavenHome, "bin/m2.conf"), "main is ${maven.mainClass} from plexus.core\n");
  await writeFile(join(mavenHome, "boot/plexus-classworlds-2.8.0.jar"), "jar");

  const captureFile = join(tools, "captured.json");
  // Node 在收到 `... -classpath <jar> org.codehaus.plexus.classworlds.launcher.Launcher ...` 时，
  // 通过 `-r` 无法注入（我们不传 NODE_OPTIONS），所以在 isolatedCwd 之外用假 java 脚本（非 Windows）或检查参数：
  // 注意 Node 直接接收 `--enable-native-access=ALL-UNNAMED` 会因未知 Node flag 退出非 0，这恰好可验证工作区内伪造 JDK 被拒绝！
  assert.equal(
    await prepareMaven(root, packsRoot, {
      JAVA_HOME: root,
      M2_HOME: mavenHome,
      USERPROFILE: home,
      HOME: home,
      PATH: join(root, "bin"),
    }),
    undefined,
    "must reject JAVA_HOME or PATH entries pointing inside workspace",
  );

  // Unix 下用可执行脚本精确捕获传给 java 的 JVM 参数、cwd 与净化后的环境变量
  if (process.platform !== "win32") {
    const fakeJava = join(jdkHome, "bin", "java");
    await rm(fakeJava, { force: true });
    await writeFile(
      fakeJava,
      `#!/bin/sh\n"${process.execPath}" -e 'require("node:fs").writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({argv:process.argv.slice(1),cwd:process.cwd(),env:process.env}))' -- "$@"\n`,
      { mode: 0o755 },
    );
    const run = await prepareMaven(root, packsRoot, {
      JAVA_HOME: jdkHome,
      M2_HOME: mavenHome,
      USERPROFILE: home,
      HOME: home,
      JAVA_TOOL_OPTIONS: "-javaagent:injected.jar",
      MAVEN_OPTS: "-Xmx99G",
    });
    assert.ok(run);
    assert.equal(await run(pomFile, true), "failed");
    await seedRepoLifecyclePlugins(repo);
    assert.equal(await run(pomFile, false), "ok");
    const captured = JSON.parse(await readFile(captureFile, "utf8"));
    assert.notEqual(captured.cwd, root);
    assert.equal(captured.env.JAVA_TOOL_OPTIONS, undefined);
    assert.equal(captured.env.MAVEN_OPTS, undefined);
    assert.ok(captured.argv.includes("-Dmaven.mainClass=org.apache.maven.cling.MavenCling"));
    assert.ok(captured.argv.includes(`-Dmaven.multiModuleProjectDirectory=${captured.cwd}`));
  } else {
    // Windows 下同样验证 prepareMaven 成功解析受控外部 JDK + Maven 4 Launcher，且离线缺包快速返回 failed
    const run = await prepareMaven(root, packsRoot, {
      JAVA_HOME: jdkHome,
      M2_HOME: mavenHome,
      USERPROFILE: home,
      HOME: home,
      SystemRoot: process.env.SystemRoot,
    });
    assert.ok(run);
    assert.equal(await run(pomFile, true), "failed");
    await seedRepoLifecyclePlugins(repo);
    const slfDir = join(repo, "org/slf4j/slf4j-api/2.0.16");
    await mkdir(slfDir, { recursive: true });
    await writeFile(join(slfDir, "slf4j-api-2.0.16.jar"), "jar");
    assert.equal(await run(pomFile, true), "ok");
  }
});

test("createLspSettings reports mavenDependenciesMissing, fetches authorized Maven deps, and publishes reload notification", async (t) => {
  const { home, root, repo } = await createMavenFixture(t);
  const prevDataBaseDir = process.env.LCODE_DATA_BASE_DIR;
  const prevHome = process.env.LCODE_HOME;
  const prevUserProfile = process.env.USERPROFILE;
  const prevUnixHome = process.env.HOME;
  // 根因：resolveCliDataBaseDir() 优先读取 LCODE_DATA_BASE_DIR；仅改 HOME/USERPROFILE 在外部已设 LCODE_DATA_BASE_DIR 时仍会写脏真实配置。
  process.env.LCODE_DATA_BASE_DIR = home;
  process.env.LCODE_HOME = join(home, ".lcode");
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  t.after(() => {
    if (prevDataBaseDir === undefined) delete process.env.LCODE_DATA_BASE_DIR;
    else process.env.LCODE_DATA_BASE_DIR = prevDataBaseDir;
    if (prevHome === undefined) delete process.env.LCODE_HOME;
    else process.env.LCODE_HOME = prevHome;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    if (prevUnixHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevUnixHome;
  });

  const pomFile = join(root, "pom.xml");
  await writeFile(
    pomFile,
    `<project><groupId>com.acme</groupId><artifactId>app</artifactId><version>1.0.0</version>
      <dependencies><dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId><version>2.0.16</version></dependency></dependencies>
    </project>`,
  );

  const configPath = getUserCliConfigPath();
  assert.ok(
    configPath.startsWith(home),
    `test config path must stay inside temp home: ${configPath}`,
  );
  await updateConfigDocument(configPath, () => ({
    lspReloadToken: "initial-token",
    lsp: { enabled: true, trustedRoots: [root], disabledServers: ["rust-analyzer"] },
  }));

  let configNotified = 0;
  const mavenCalls: Array<[string, boolean]> = [];
  const service = createLspSettings(
    async () =>
      ({
        locale: "zh-CN",
        recentProjects: [root],
        localProjects: [],
      }) as never,
    async (targetRoot) => ({
      root: targetRoot,
      enabled: true,
      trusted: true,
      source: "automatic",
      servers: [
        {
          id: "jdtls",
          status: "available",
          packInstalled: true,
          sdkVersion: "21.0.5",
          sdkSource: "system",
        },
      ],
    }),
    undefined,
    async () => undefined,
    {
      roots: () => [],
      notifyConfigChanged: () => {
        configNotified++;
      },
      onDidChange: () => ({ dispose() {} }),
    },
    async () => async (file, offline) => {
      mavenCalls.push([file, offline]);
      if (offline) return "failed";
      await seedRepoLifecyclePlugins(repo);
      const slfDir = join(repo, "org/slf4j/slf4j-api/2.0.16");
      await mkdir(slfDir, { recursive: true });
      await writeFile(join(slfDir, "slf4j-api-2.0.16.jar"), "jar");
      return "ok";
    },
  );
  t.after(() => service.dispose());

  // 1. 初始只读快照（不触发任何子进程）：准确报告 mavenDependenciesMissing === true
  assert.ok(resolveCliDataBaseDir());
  const before = await service.getLspSettings({ workspacePath: root });
  assert.equal(before.mavenDependenciesMissing, true);
  assert.equal(before.mavenStatus?.localRepository, repo);
  assert.equal(before.mavenStatus?.mode, "synthetic");
  assert.ok((before.mavenStatus?.missingCount ?? 0) >= 1);
  assert.ok(before.mavenStatus?.missingExamples.includes("org.slf4j:slf4j-api:2.0.16"));
  assert.deepEqual(mavenCalls, []);

  // 2. 用户确认开启「自动获取项目依赖」：先离线探测再联网拉取，成功后清除缺依赖标记并广播重载重建索引
  await service.updateLspSettings({
    workspacePath: root,
    root,
    kind: "autoFetchDependencies",
    value: true,
    confirmed: true,
  });

  await t.waitFor(async () => {
    const snap = await service.getLspSettings({ workspacePath: root });
    assert.equal(snap.dependencyStatus, "ready");
    assert.equal(snap.mavenDependenciesMissing, undefined);
    assert.equal(snap.mavenStatus?.mode, "m2e");
    assert.equal(snap.mavenStatus?.missingCount, 0);
  });
  assert.deepEqual(mavenCalls, [
    [pomFile, true],
    [pomFile, false],
  ]);
  assert.ok(configNotified >= 1, "must notify live CLI instances to reload JDT LS with new JARs");

  const [wsStatus] = await service.getLspWorkspaceStatuses({ workspacePaths: [root] });
  assert.equal(wsStatus?.dependencyStatus, "ready");
});
