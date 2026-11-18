import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";

/** 启动原来把所有等待都称为 handshake；固定阶段只说明等待点，不能据此判定网络/凭据。 */
export function patchAgyStartup(source) {
  source = replacePinned(
    source,
    "          reject(new Error(timeoutMessage || `agy bridge: ${method} timed out after ${timeoutMs}ms`))",
    "          reject(Object.assign(new Error(timeoutMessage || `agy bridge: ${method} timed out after ${timeoutMs}ms`), { acpRequestTimedOut: true }))",
  );
  source = replacePinned(
    source,
    "  async start() {\n    await this.#spawn()\n    await this.#withStartTimeout(async () => {\n      await this.#initialize()",
    "  async start() {\n    await this.#withStartTimeout(async () => {\n      await this.#spawn()\n      await this.#initialize()",
  );
  source = replacePinned(
    source,
    "  async warm() {\n    await this.#spawn()\n    await this.#withStartTimeout(() => this.#initialize())\n  }",
    "  async warm() {\n    await this.#withStartTimeout(async () => {\n      await this.#spawn()\n      await this.#initialize()\n    })\n  }",
  );
  source = replacePinnedRegion(
    source,
    "  async #withStartTimeout(step) {",
    "  async #initialize() {",
    `  async #withStartTimeout(step) {
    return globalThis.__lcodeAgyStartup(this, step,
      configuredTimeout("AGY_BRIDGE_START_TIMEOUT_MS", DEFAULT_PROC_START_TIMEOUT_MS))
  }

`,
  );
  source = replacePinned(
    source,
    "  async #spawn() {\n    await ensureControlServer()",
    '  async #spawn() {\n    this.startup.enter("prepare")\n    await ensureControlServer()\n    this.startup.enter("prepare")',
  );
  // 每次异步准备后检查同一启动 owner；超时后不能继续写文件或迟到启动子进程。
  for (const statement of [
    "    const bin = await ensureShimDir()",
    '    this.workspace = await fs.promises.mkdtemp(path.join(os.tmpdir(), "magpie-agy-bridge-"))',
    "    await fs.promises.mkdir(agentDir, { recursive: true })",
    '    await fs.promises.writeFile(path.join(agentDir, "agent.md"), agentDefinition(), { mode: 0o600 })',
    "    args.push(...await noDefaultCustomizationsArgs(this.agyPath))",
    "    args.push(...await telemetryArgs(this.agyPath))",
    "    const own = await geminiDirArgs(this.agyPath)",
  ])
    source = replacePinned(source, statement, statement + '\n    this.startup.enter("prepare")');
  source = replacePinned(
    source,
    "      this.child = spawnAgy(this.agyPath, args, {",
    '      this.startup.enter("spawn")\n      this.child = spawnAgy(this.agyPath, args, {',
  );
  for (const [original, replacement] of [
    [
      "  async #initialize() {\n    const init",
      '  async #initialize() {\n    this.startup.enter("initialize")\n    const init',
    ],
    [
      '        session = await this.conn.request("session/resume", {',
      '        this.startup.enter("session_resume")\n        session = await this.conn.request("session/resume", {',
    ],
    [
      '      session = await this.conn.request("session/new", { cwd:',
      '      this.startup.enter("session_new")\n      session = await this.conn.request("session/new", { cwd:',
    ],
    [
      "    if (this.tools.length) await this.#waitForToolList(this.toolsVersion)",
      '    this.startup.enter("mcp_tools")\n    if (this.tools.length) await this.#waitForToolList(this.toolsVersion)',
    ],
    [
      "  async #setConfig(config, value) {\n    const result",
      '  async #setConfig(config, value) {\n    this.startup?.enter("model_config")\n    const result',
    ],
    [
      '        await this.conn.request("session/set_model",',
      '        this.startup?.enter("model_select")\n        await this.conn.request("session/set_model",',
    ],
    [
      "      // Google turned the account away (#3501): agy's session offers no",
      "      this.startup?.check(error)\n      // Google turned the account away (#3501): agy's session offers no",
    ],
    [
      "return jsonError(error.statusCode ?? 502, error.message, error.code, { noRetry: error.noRetry })",
      "return jsonError(error.statusCode ?? 502, error.message, error.code, { noRetry: error.noRetry, extra: { diagnostic: globalThis.__lcodeAgyStartupDiagnostic(error) } })",
    ],
  ])
    source = replacePinned(source, original, replacement);
  return source;
}
