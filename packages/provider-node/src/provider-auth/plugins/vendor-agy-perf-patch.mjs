import { replacePinned } from "./vendor-source-patch.mjs";

/**
 * 全平台（Windows / macOS / Linux）Antigravity CLI 响应与性能补丁：
 * 1. signin.mjs：并发在途原始读取单飞合并、Windows 优先走缓存的 cred-read.exe（失败降级 PowerShell）、
 *    storedEmail 反哺 storedSignIn 缓存避免单次请求后紧接着二次读钥匙环。
 * 2. index.mjs：默认关闭后台 warmSpare 预热进程（支持 AGY_BRIDGE_SPARE=1 显式启用），
 *    并按需解析 mcp-server.mjs 路径直接写入子进程 env，避免多 Worker 覆写共享 process.env。
 * 3. usage.mjs：按二进制 (path, mtimeMs, size) 缓存成功的 agy --version，direct 命中时跳过临时目录与 CLI 启动。
 */
export function patchAgyPerf(path, source) {
  if (path === "agy-cli/signin.mjs") {
    source = replacePinned(
      source,
      "async function readStoredValue({ platform = process.platform, exec = run, env = process.env, home = currentHome() } = {}) {",
      `const rawInFlight = new Map()
async function readStoredValue(opts = {}) {
  const platform = opts.platform ?? process.platform
  const exec = opts.exec ?? run
  const env = opts.env ?? process.env
  const home = "home" in opts ? opts.home : currentHome()
  // 根因：同账号并发请求（如 fetch/models/quota）会同时拉起多个系统凭据子进程。
  // 修复依据：仅对默认生产 exec 做零 TTL 的在途单飞合并；单测自定义 exec 保持直调。
  if (exec === run) {
    const key = \`\${platform}\\0\${home ?? ""}\`
    const existing = rawInFlight.get(key)
    if (existing) return existing
    const pending = readStoredValueUncached({ platform, exec, env, home }).finally(() => {
      if (rawInFlight.get(key) === pending) rawInFlight.delete(key)
    })
    rawInFlight.set(key, pending)
    return pending
  }
  return readStoredValueUncached({ platform, exec, env, home })
}
async function readStoredValueUncached({ platform = process.platform, exec = run, env = process.env, home = currentHome() } = {}) {`,
    );
    source = replacePinned(
      source,
      '  if (platform === "win32") {\n    const users = await keyringUsers(env)\n    if (!users) return { state: "unknown" }\n    const r = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", windowsScriptFor(users)])',
      `  if (platform === "win32") {
    const users = await keyringUsers(env)
    if (!users) return { state: "unknown" }
    if (exec === run && typeof globalThis.__lcodeReadWindowsAgySignIn === "function") {
      let fastOk = true
      for (const user of users) {
        const fast = await globalThis.__lcodeReadWindowsAgySignIn({ target: \`\${SERVICE}:\${user}\`, exec })
        if (!fast) { fastOk = false; break }
        if ("raw" in fast || fast.state !== "missing") return fast
      }
      if (fastOk) return { state: "missing" }
    }
    const r = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", windowsScriptFor(users)])`,
    );
    source = replacePinned(
      source,
      "export async function storedEmail(opts) {\n  try {\n    const v = await readStoredValue(opts)",
      `export async function storedEmail(opts) {
  try {
    const v = await readStoredValue(opts)
    // 根因：storedEmail 每次读出原始凭据后直接丢弃，导致 1ms 后 storedSignIn/storedSignInNow 再次拉起系统凭据进程。
    // 修复依据：生产调用将最新读取反哺给原 reads 缓存（不改变 readStoredSignIn 直读或跨次身份检查）。
    if (!opts?.exec) {
      const homeKey = opts && "home" in opts ? opts.home : currentHome()
      const slot = readsOf(homeKey)
      const now = Date.now()
      slot.cached = { at: now, value: "raw" in v ? parseStored(v.raw, now) : v }
    }`,
    );
    return source;
  }

  if (path === "agy-cli/usage.mjs") {
    source = replacePinned(
      source,
      "export async function fetchUsage(agy, {",
      `const agyVersionCache = new Map()
async function agyVersionKey(agy) {
  try {
    const st = await fs.stat(agy)
    return \`\${agy}\\0\${st.mtimeMs}\\0\${st.size}\`
  } catch {
    return ""
  }
}
export async function fetchUsage(agy, {`,
    );
    source = replacePinned(
      source,
      '  const deadline = Date.now() + timeout(timeoutMs)\n  const directory = await fs.mkdtemp(path.join(tempRoot, "magpie-agy-usage-"))',
      `  const deadline = Date.now() + timeout(timeoutMs)
  const verKey = await agyVersionKey(agy)
  const cachedVer = verKey ? agyVersionCache.get(verKey) : undefined
  // 根因：每次额度查询都先建临时目录并启动一次 agy --version；direct 模式下原本全程可纯 HTTP 完成。
  // 修复依据：按 (path, mtimeMs, size) 缓存成功的版本探针，direct 命中缓存直接发 HTTP 请求。
  if (direct && cachedVer) {
    let data
    try {
      data = await quota({ env, version: cachedVer, deadline, signal })
    } catch (error) {
      if (signal?.aborted) throw new UsageError("agy usage query was cancelled.", { kind: "cancel" })
      if (error instanceof UsageError) throw error
      throw new UsageError("agy's stored sign-in couldn't be renewed. Check the network or proxy.")
    }
    return parseUsageReport({ status: "SUCCESS", command: { name: "usage", data } })
  }
  const directory = await fs.mkdtemp(path.join(tempRoot, "magpie-agy-usage-"))`,
    );
    source = replacePinned(
      source,
      `    // --version needs no sign-in, so its hang is never read as one
    const version = await run(agy, ["--version"], { ...options, deadline: Math.min(deadline, Date.now() + 3000) }).catch((error) => {
      if (error?.kind === "timeout") throw new UsageError(error.message)
      throw error
    })
    if (version.code !== 0) throw commandFailure(version.stderr)
    if (!supportedVersion(version.stdout)) throw new UsageError("agy usage reports require a verified agy version 1.1.11 or later. Update the CLI.")`,
      `    // --version needs no sign-in, so its hang is never read as one
    let versionText = cachedVer
    if (!versionText) {
      const version = await run(agy, ["--version"], { ...options, deadline: Math.min(deadline, Date.now() + 3000) }).catch((error) => {
        if (error?.kind === "timeout") throw new UsageError(error.message)
        throw error
      })
      if (version.code !== 0) throw commandFailure(version.stderr)
      if (!supportedVersion(version.stdout)) throw new UsageError("agy usage reports require a verified agy version 1.1.11 or later. Update the CLI.")
      versionText = version.stdout.trim()
      if (verKey) agyVersionCache.set(verKey, versionText)
    }`,
    );
    const occurrences = source.split("version: version.stdout.trim()").length - 1;
    if (occurrences !== 2) {
      throw new Error(`Pinned agy usage version references changed (found ${occurrences})`);
    }
    return source.replaceAll("version: version.stdout.trim()", "version: versionText");
  }

  if (path !== "agy-cli/index.mjs") return source;

  // 根因：LCode 中每个账号 Worker 空闲 5 分钟回收且同会话已复用 pool；默认 warmSpare 会在首个请求时
  // 后台额外拉起 1-2 套 agy acp + Electron MCP 重进程树，放大三平台内存/CPU 抖动与 Windows 进程启动开销。
  // 修复依据：改为显式 AGY_BRIDGE_SPARE=1 才开启预热，默认关闭且不影响活跃会话池复用。
  source = replacePinned(
    source,
    'function sparesOn() {\n  return !/^(?:0|false|off|no|disabled)$/i.test(process.env.AGY_BRIDGE_SPARE || "")\n}',
    'function sparesOn() {\n  return /^(?:1|true|on|yes|enabled)$/i.test(process.env.AGY_BRIDGE_SPARE || "")\n}',
  );
  source = replacePinned(
    source,
    '      await fs.promises.writeFile(path.join(dir, "nc"),\n        globalThis.__lcodeAgyMcpShell(process.execPath, MCP_SERVER_PATH), { mode: 0o700 })',
    `      const mcpScript = globalThis.__lcodeEnsureAgyMcpScript ? await globalThis.__lcodeEnsureAgyMcpScript() : MCP_SERVER_PATH
      await fs.promises.writeFile(path.join(dir, "nc"),
        globalThis.__lcodeAgyMcpShell(process.execPath, mcpScript), { mode: 0o700 })`,
  );
  source = replacePinned(
    source,
    '    const bin = await ensureShimDir()\n    this.startup.enter("prepare")',
    `    const bin = await ensureShimDir()
    this.startup.enter("prepare")
    const mcpScript = globalThis.__lcodeEnsureAgyMcpScript ? await globalThis.__lcodeEnsureAgyMcpScript() : MCP_SERVER_PATH
    this.startup.enter("prepare")`,
  );
  source = replacePinned(
    source,
    `          AGY_BRIDGE_CONTROL_PORT: String(controlServer.address().port),
          AGY_BRIDGE_TOKEN: this.token,`,
    `          AGY_BRIDGE_CONTROL_PORT: String(controlServer.address().port),
          AGY_BRIDGE_TOKEN: this.token,
          LCODE_AGY_MCP_NODE: process.execPath,
          LCODE_AGY_MCP_SERVER: mcpScript,`,
  );
  return source;
}
