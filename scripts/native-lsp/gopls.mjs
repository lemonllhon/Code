import { execFile } from "node:child_process";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const modulePath = "golang.org/x/tools/gopls";

export async function buildGopls(server, target, dest, cache, offline, cwd) {
  const [platform, arch] = target.split("-");
  const env = {
    ...process.env,
    GOOS: platform === "win32" ? "windows" : platform,
    GOARCH: arch === "x64" ? "amd64" : arch,
    CGO_ENABLED: "0",
    GOENV: "off",
    GOFLAGS: "",
    GOWORK: "off",
    GOTOOLCHAIN: "local",
    GOPROXY: offline ? "off" : "https://proxy.golang.org",
    GOPRIVATE: "",
    GONOPROXY: "none",
    GONOSUMDB: "none",
    GOSUMDB: offline ? "off" : "sum.golang.org",
    GOPATH: join(cache, "go"),
    GOMODCACHE: join(cache, "go/mod"),
    GOCACHE: join(cache, "go-build"),
    GOTMPDIR: cwd,
  };
  await mkdir(cwd, { recursive: true });
  const go = async (...args) => (await run("go", args, { cwd, env, windowsHide: true })).stdout;
  const { version, digest, modDigest, entry } = server;
  const mod = JSON.parse(await go("mod", "download", "-json", `${modulePath}@${version}`));
  if (
    mod.Path !== modulePath ||
    mod.Version !== version ||
    mod.Sum !== digest ||
    mod.GoModSum !== modDigest
  ) {
    throw new Error(`Go module checksum mismatch for ${modulePath}@${version}`);
  }

  // 直接在源码目录编译会把版本记为 (devel)，go install @version 离线时仍需查询撤回信息。
  // 只引用锁定版本，保留原模块的依赖约束和校验和，并让链接器写入真实的模块版本。
  const manifest = await readFile(mod.GoMod, "utf8");
  await writeFile(
    join(cwd, "go.mod"),
    manifest.replace(
      `module ${modulePath}`,
      `module lcode.local/native-lsp\n\nrequire ${modulePath} ${version}`,
    ),
  );
  const sums = await readFile(join(mod.Dir, "go.sum"), "utf8");
  await writeFile(
    join(cwd, "go.sum"),
    `${sums}\n${modulePath} ${version} ${digest}\n${modulePath} ${version}/go.mod ${modDigest}\n`,
  );
  const modules = await go(
    "list",
    "-deps",
    "-mod=readonly",
    "-f",
    "{{if .Module}}{{.Module.Dir}}{{end}}",
    modulePath,
  );
  await go("mod", "verify");
  await go(
    "build",
    "-mod=readonly",
    "-buildvcs=false",
    "-trimpath",
    "-ldflags=-s -w",
    "-o",
    join(dest, entry),
    modulePath,
  );
  await copyFile(join(mod.Dir, "LICENSE"), join(dest, "LICENSE"));
  const notices = [];
  for (const dir of new Set(modules.split(/\r?\n/u).filter(Boolean))) {
    if (dir === mod.Dir) continue;
    const names = (await readdir(dir)).filter((name) => /^(?:license|notice|copying)/iu.test(name));
    if (!names.length) throw new Error(`No license in ${dir}`);
    for (const name of names) {
      const label = dir.slice(env.GOMODCACHE.length + 1).replaceAll("\\", "/");
      notices.push(`${label}/${name}\n${await readFile(join(dir, name), "utf8")}`);
    }
  }
  await writeFile(join(dest, "THIRD-PARTY-NOTICES.txt"), notices.join("\n\n"));
}
