import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createLspManager } from "../../apps/lcode-cli/packages/adapters/src/lsp/index.ts";
import { optionalServers } from "../../apps/lcode-cli/packages/adapters/src/lsp/optional.ts";

const packRoot = resolve(
  process.argv[2] ??
    join(process.env.USERPROFILE || process.env.HOME || "", ".lcode/language-servers"),
);

test("JDT LS multi-module Maven project resolves cross-module definitions, subtypes, implementations, callers, references, and semantic diagnostics on cold start", async (t) => {
  const servers = await optionalServers(packRoot, process.env);
  const server = servers.find((s) => s.id === "jdtls");
  assert.ok(server, `jdtls not available under ${packRoot}`);

  const workspaceRoot = await realpath(await mkdtemp(join(tmpdir(), "lcode-jdtls-maven-multi-")));
  const dataDirs = [];
  let starts = 0;

  const trackedServer = {
    ...server,
    async prepare(serverRoot, sourceRoot) {
      starts++;
      const prepared = await server.prepare(serverRoot, sourceRoot);
      const dataIdx = prepared.args.indexOf("-data");
      if (dataIdx >= 0 && prepared.args[dataIdx + 1]) dataDirs.push(prepared.args[dataIdx + 1]);
      return prepared;
    },
  };

  // Multi-module Maven workspace matching dante-cloud structure:
  // root/pom.xml -> modules: [module-core, module-upms]
  const coreJavaDir = join(workspaceRoot, "module-core/src/main/java/cn/demo/core");
  const upmsJavaDir = join(workspaceRoot, "module-upms/src/main/java/cn/demo/upms");
  await mkdir(coreJavaDir, { recursive: true });
  await mkdir(upmsJavaDir, { recursive: true });

  await writeFile(
    join(workspaceRoot, "pom.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>cn.demo</groupId>
  <artifactId>demo-cloud</artifactId>
  <version>1.0.0</version>
  <packaging>pom</packaging>
  <properties>
    <maven.compiler.source>21</maven.compiler.source>
    <maven.compiler.target>21</maven.compiler.target>
  </properties>
  <modules>
    <module>module-core</module>
    <module>module-upms</module>
  </modules>
</project>
`,
  );

  await writeFile(
    join(workspaceRoot, "module-core/pom.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <parent>
    <groupId>cn.demo</groupId>
    <artifactId>demo-cloud</artifactId>
    <version>1.0.0</version>
  </parent>
  <artifactId>module-core</artifactId>
</project>
`,
  );

  await writeFile(
    join(workspaceRoot, "module-upms/pom.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <parent>
    <groupId>cn.demo</groupId>
    <artifactId>demo-cloud</artifactId>
    <version>1.0.0</version>
  </parent>
  <artifactId>module-upms</artifactId>
  <dependencies>
    <dependency>
      <groupId>cn.demo</groupId>
      <artifactId>module-core</artifactId>
      <version>1.0.0</version>
    </dependency>
  </dependencies>
</project>
`,
  );

  const abstractServicePath = join(coreJavaDir, "AbstractStrategyUserDetailsService.java");
  const repoPath = join(coreJavaDir, "ActIdUserRepository.java");
  const feignImplPath = join(upmsJavaDir, "FeignStrategyUserDetailsService.java");
  const localImplPath = join(upmsJavaDir, "LocalStrategyUserDetailsService.java");
  const actUserServicePath = join(upmsJavaDir, "ActIdUserService.java");
  const brokenTypePath = join(upmsJavaDir, "BrokenTypeCheck.java");

  await Promise.all([
    writeFile(
      abstractServicePath,
      `package cn.demo.core;
public abstract class AbstractStrategyUserDetailsService {
  public abstract String loadUser(String username);
  protected String convertSysUser(String raw) {
    return raw.trim();
  }
}
`,
    ),
    writeFile(
      repoPath,
      `package cn.demo.core;
public interface ActIdUserRepository {
  String findById(String id);
}
`,
    ),
    writeFile(
      feignImplPath,
      `package cn.demo.upms;
import cn.demo.core.AbstractStrategyUserDetailsService;
public class FeignStrategyUserDetailsService extends AbstractStrategyUserDetailsService {
  @Override
  public String loadUser(String username) {
    return convertSysUser(username);
  }
}
`,
    ),
    writeFile(
      localImplPath,
      `package cn.demo.upms;
import cn.demo.core.AbstractStrategyUserDetailsService;
public class LocalStrategyUserDetailsService extends AbstractStrategyUserDetailsService {
  @Override
  public String loadUser(String username) {
    return convertSysUser(username);
  }
}
`,
    ),
    writeFile(
      actUserServicePath,
      `package cn.demo.upms;
import cn.demo.core.ActIdUserRepository;
public class ActIdUserService {
  private final ActIdUserRepository repository;
  public ActIdUserService(ActIdUserRepository repository) {
    this.repository = repository;
  }
  public String query(String id) {
    return repository.findById(id);
  }
}
`,
    ),
    writeFile(
      brokenTypePath,
      `package cn.demo.upms;
public class BrokenTypeCheck {
  public String bad() {
    String wrong = 12345;
    return wrong;
  }
}
`,
    ),
  ]);

  const manager = createLspManager([trackedServer]);
  t.after(async () => {
    await manager.close();
    if (dataDirs[0]) await rm(join(dataDirs[0], ".."), { recursive: true, force: true });
    await rm(workspaceRoot, { recursive: true, force: true });
  });

  // 1. FIRST COLD QUERY: Cross-module goToDefinition from ActIdUserService -> ActIdUserRepository
  //    (Never opened ActIdUserRepository.java beforehand!)
  const coldStart = performance.now();
  const def = await manager.query({
    workspaceRoot,
    filePath: actUserServicePath,
    operation: "goToDefinition",
    position: { line: 8, character: 22 },
    symbolName: "findById",
  });
  t.diagnostic(`cold cross-module goToDefinition: ${Math.round(performance.now() - coldStart)} ms`);
  assert.equal(def.status, "ok");
  assert.equal(
    def.locations?.[0]?.file_path,
    "module-core/src/main/java/cn/demo/core/ActIdUserRepository.java",
  );

  // 2. Clean Maven project file diagnostics: ZERO "non-project file" warning!
  const cleanDiag = await manager.query({
    workspaceRoot,
    filePath: actUserServicePath,
    operation: "diagnostics",
    position: { line: 0, character: 0 },
  });
  assert.equal(cleanDiag.status, "empty");
  assert.equal(cleanDiag.reasons, undefined);

  // 3. Semantic type error diagnostics: catches "Type mismatch: cannot convert from int to String"
  const brokenDiag = await manager.query({
    workspaceRoot,
    filePath: brokenTypePath,
    operation: "diagnostics",
    position: { line: 0, character: 0 },
  });
  assert.equal(brokenDiag.status, "ok");
  assert.ok(brokenDiag.diagnostics?.some((d) => d.severity === 1));
  assert.ok(!brokenDiag.diagnostics?.some((d) => /non-project file/i.test(d.message)));

  // 4. subtypes & goToImplementation on AbstractStrategyUserDetailsService find BOTH subclasses in sibling module-upms
  const warmStart = performance.now();
  const subtypes = await manager.query({
    workspaceRoot,
    filePath: abstractServicePath,
    operation: "subtypes",
    position: { line: 1, character: 22 },
    symbolName: "AbstractStrategyUserDetailsService",
  });
  t.diagnostic(`warm cross-module subtypes: ${Math.round(performance.now() - warmStart)} ms`);
  assert.equal(subtypes.status, "ok");
  assert.equal(subtypes.locations?.length, 2);

  const impls = await manager.query({
    workspaceRoot,
    filePath: abstractServicePath,
    operation: "goToImplementation",
    position: { line: 2, character: 25 },
    symbolName: "loadUser",
  });
  assert.equal(impls.status, "ok");
  assert.equal(impls.locations?.length, 2);

  // 5. incomingCalls, findReferences, and impact on convertSysUser find ALL cross-module callers & references
  const callers = await manager.query({
    workspaceRoot,
    filePath: abstractServicePath,
    operation: "incomingCalls",
    position: { line: 3, character: 19 },
    symbolName: "convertSysUser",
  });
  assert.equal(callers.status, "ok");
  assert.equal(callers.locations?.length, 2);

  const refs = await manager.query({
    workspaceRoot,
    filePath: abstractServicePath,
    operation: "findReferences",
    position: { line: 3, character: 19 },
    symbolName: "convertSysUser",
  });
  assert.equal(refs.status, "ok");
  assert.equal(refs.locations?.length, 3);

  // 6. Process reuse: all 7 queries across both submodules shared ONE single JDT LS JVM launch!
  assert.equal(starts, 1, "all queries in multi-module workspace must reuse one JDT LS instance");

  // 7. Persisted -data cache: closing and starting a new manager reuses the exact same -data cache directory!
  await manager.close();
  const manager2 = createLspManager([trackedServer]);
  t.after(() => manager2.close());
  const warmCacheStart = performance.now();
  const def2 = await manager2.query({
    workspaceRoot,
    filePath: actUserServicePath,
    operation: "goToDefinition",
    position: { line: 8, character: 22 },
    symbolName: "findById",
  });
  t.diagnostic(
    `persisted -data warm restart goToDefinition: ${Math.round(performance.now() - warmCacheStart)} ms`,
  );
  assert.equal(def2.status, "ok");
  assert.equal(starts, 2);
  assert.equal(
    dataDirs[1],
    dataDirs[0],
    "persisted -data directory must be reused across restarts",
  );
});
