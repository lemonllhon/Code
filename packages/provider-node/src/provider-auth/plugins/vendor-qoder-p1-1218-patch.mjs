import { replacePinned } from "./vendor-source-patch.mjs";

/**
 * R09: Qoder 0.2.71 行为级适配（保留 0.2.71 pin，严格排除 0.2.72..0.2.81 指纹伪装）：
 * 1) 单 Buffer 编码 segmentEncode（plugins edf4c0f2a / #2442）；
 * 2) qoder.com Enterprise byok_enterprise 组织模型与按 org 隔离目录缓存（plugins 909c2c643 / #2558）；
 * 3) Enterprise 101400 + upstream_code=insufficient_quota 映射为 429 并由 single-attempt 保留；
 * 4) Windows .cmd/.bat runtime-info 覆盖脚本经 cmd.exe 安全转义执行（plugins dd02c520c / #2606）。
 */
export function patchQoderP1(source) {
  // 根因：旧版 COSY_VERSION (1.1.69) 与现行 Qoder 桌面端 0.6.8 运行时不匹配，导致 Qoder CN 账号被卡在冻结 p4 队列（plugins d5ba5f0c8）。
  // 修复依据：仅对齐桌面协议兼容版本号至 1.1.107-hotfix.5，不引入任何指纹或系统提示伪装。
  source = replacePinned(
    source,
    'const COSY_VERSION = "1.1.69"',
    'const COSY_VERSION = "1.1.107-hotfix.5"',
  );
  source = replacePinned(
    source,
    'import { join, resolve } from "node:path"',
    'import { join, resolve, win32 } from "node:path"',
  );

  // 1) 单 Buffer 编码 segmentEncode：与逐字符拼接字节完全一致，20 MiB 请求内存从 2.45 GiB 降至 ~340 MiB。
  source = replacePinned(
    source,
    `function segmentEncode(bytes) {
  let s = ""
  let acc = 0
  let nb = 0
  for (const b of bytes) {
    acc = ((acc << 8) | b) & 0xffffff
    nb += 8
    while (nb >= 6) {
      nb -= 6
      s += ALPHABET[(acc >> nb) & 63]
    }
  }
  if (nb > 0) s += ALPHABET[(acc << (6 - nb)) & 63]
  while (s.length % 4) s += "$"
  return s
}`,
    `function segmentEncode(bytes) {
  const out = Buffer.alloc(4 * Math.ceil(bytes.length / 3))
  let at = 0
  let acc = 0
  let nb = 0
  for (let i = 0; i < bytes.length; i++) {
    acc = ((acc << 8) | bytes[i]) & 0xffffff
    nb += 8
    while (nb >= 6) {
      nb -= 6
      out[at++] = ALPHABET.charCodeAt((acc >> nb) & 63)
    }
  }
  if (nb > 0) out[at++] = ALPHABET.charCodeAt((acc << (6 - nb)) & 63)
  out.fill(36, at)
  return out.toString("ascii")
}`,
  );

  // 2) qoder.com Enterprise byok_enterprise 组织模型与 org 级目录缓存隔离。
  source = replacePinned(
    source,
    '    id: "qoder",\n    name: "Qoder",',
    '    id: "qoder",\n    name: "Qoder",\n    enterpriseModels: true,',
  );
  source = replacePinned(
    source,
    `function modelInfo(raw) {
  const { windows, defaultWindow } = windowsOf(raw)
  const m = {`,
    `function modelInfo(raw, site) {
  const { windows, defaultWindow } = windowsOf(raw)
  const enterprise = Boolean(site?.enterpriseModels && raw?.source === "organization")
  const m = {`,
  );
  source = replacePinned(source, "    free: freeOf(raw),", "    free: !enterprise && freeOf(raw),");
  source = replacePinned(
    source,
    `function modelInfos(listing, site) {
  if (site?.modelScene) {
    return (Array.isArray(listing?.[site.modelScene]) ? listing[site.modelScene] : [])
      .filter((m) => (site.listAllModels || m?.enable) && !["", "auto", "default"].includes(String(m.key ?? "").trim()))
      .map(modelInfo)
  }
  return sceneModels(listing)
    .filter((m) => m?.enable && !["", "auto", "default"].includes(String(m.key ?? "").trim()))
    .map(modelInfo)
}`,
    `function catalogEntries(listing, site) {
  if (site?.modelScene) return Array.isArray(listing?.[site.modelScene]) ? listing[site.modelScene] : []
  const entries = sceneModels(listing)
  if (!site?.enterpriseModels) return entries
  if (![listing?.app, listing?.chat, listing?.byok_enterprise, listing?.byok_teams].some(Array.isArray)) {
    throw new Error(\`\${site.name} models: no model list in the response\`)
  }
  if (Array.isArray(listing.byok_enterprise)) {
    for (const m of listing.byok_enterprise) if (m?.source === "organization") entries.push(m)
  }
  const seen = new Set()
  return entries.filter((m) => {
    if (typeof m?.key !== "string" || m.key.trim() !== m.key || seen.has(m.key)) return false
    seen.add(m.key)
    return true
  })
}

function modelInfos(listing, site) {
  return catalogEntries(listing, site)
    .filter((m) => (site?.listAllModels || m?.enable) && !["", "auto", "default"].includes(String(m?.key ?? "").trim()))
    .map((m) => modelInfo(m, site))
}`,
  );
  source = replacePinned(
    source,
    "      for (const m of s.modelScene ? (Array.isArray(listing?.[s.modelScene]) ? listing[s.modelScene] : []) : sceneModels(listing)) {",
    "      for (const m of catalogEntries(listing, s)) {",
  );
  source = replacePinned(
    source,
    "    key,\n    display_name: raw.display_name || key,",
    '    key,\n    ...(raw.source === "organization" && raw.enterprise_model_id != null ? { enterprise_model_id: raw.enterprise_model_id } : {}),\n    display_name: raw.display_name || key,',
  );
  source = replacePinned(
    source,
    '  const listingKey = (cred) => `${cred.vpc ?? ""}\\0${cred.uid}`',
    '  const listingKey = (cred) => site.enterpriseModels ? `${cred.vpc ?? ""}\\0${cred.uid}\\0${cred.machineId ?? ""}\\0${cred.orgId || cred.orgName || ""}` : `${cred.vpc ?? ""}\\0${cred.uid}`',
  );

  // 3) Enterprise 101400 + upstream_code === "insufficient_quota" -> HTTP 429 (带 allowance 标记，single-attempt 剥离并放行 429)。
  source = replacePinned(
    source,
    '  let code = ""\n  let queue',
    '  let code = ""\n  let upstreamCode = ""\n  let queue',
  );
  source = replacePinned(
    source,
    '    code = j?.code == null ? "" : String(j.code)',
    '    code = j?.code == null ? "" : String(j.code)\n    upstreamCode = typeof j?.upstream_code === "string" ? j.upstream_code.trim() : ""',
  );
  source = replacePinned(
    source,
    "  if (QUOTA_CODES.has(code))",
    `  if (code === "101400" && upstreamCode === "insufficient_quota") {
    let detail = msg
    const dataMatch = /^data: *(.+)$/m.exec(msg)
    if (dataMatch) {
      try { detail = JSON.parse(dataMatch[1])?.error?.message || msg } catch {}
    }
    return { status: 429, message: \`usage limit reached: \${detail} (Qoder \${code}: \${upstreamCode})\`, code: upstreamCode, signIn: "", allowance: true }
  }
  if (QUOTA_CODES.has(code))`,
  );

  // 4) Windows .cmd/.bat runtime-info 覆盖脚本安全转义执行（plugins dd02c520c / #2606）。
  source = replacePinned(
    source,
    "async function campaignMachine(uid, runtime = RUNTIMES.qoder) {",
    `const CMD_META = /([()\\][%!^"\`<>&|;, *?])/g
function cmdArgument(value) {
  let argument = String(value)
  if (/[\\0\\r\\n]/.test(argument)) throw new Error("a Windows command argument contains a line break or NUL")
  argument = argument.replace(/(?=(\\\\+?)?)\\1"/g, '$1$1\\\\"')
  argument = argument.replace(/(?=(\\\\+?)?)\\1$/, "$1$1")
  return \`"\${argument}"\`.replace(CMD_META, "^$1")
}
function runtimeSpawnSpec(file, args, platform = process.platform, env = process.env) {
  if (platform !== "win32" || !/\\.(?:cmd|bat)$/i.test(file)) return { file, args, options: {} }
  if (/[\\0\\r\\n]/.test(file)) throw new Error("a Windows command path contains a line break or NUL")
  const comspec = env.ComSpec || env.COMSPEC || win32.join(env.SystemRoot || env.SYSTEMROOT || "C:\\\\Windows", "System32", "cmd.exe")
  const command = [cmdArgument(file), ...args.map(cmdArgument)].join(" ")
  return { file: comspec, args: ["/d", "/s", "/c", \`"\${command}"\`], options: { windowsVerbatimArguments: true } }
}
async function campaignMachine(uid, runtime = RUNTIMES.qoder) {`,
  );
  return replacePinned(
    source,
    "    const child = execFile(file, args, { timeout: 20_000, windowsHide: true, maxBuffer: 1 << 20 }, (err, out) => {",
    "    const spec = runtimeSpawnSpec(file, args)\n    const child = execFile(spec.file, spec.args, { timeout: 20_000, windowsHide: true, maxBuffer: 1 << 20, ...spec.options }, (err, out) => {",
  );
}
