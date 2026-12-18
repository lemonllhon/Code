import { replacePinned } from "./vendor-source-patch.mjs";

export function patchAgyAccountUnified(source) {
  // 原因：agy >= 1.5.30 在隔离文件模式下按 antigravity-oauth-token-unified-session 标记读写 unified 凭据。
  return replacePinned(
    source,
    `export function tokenFile(home) {
  return path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token")
}`,
    `export function tokenFile(home) {
  return path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token")
}
export function unifiedTokenFile(home) {
  return path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token-unified")
}
export function unifiedTokenFlag(home) {
  return path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token-unified-session")
}
export async function readTokenText(home) {
  let unified = false
  try {
    await fs.promises.stat(unifiedTokenFlag(home))
    unified = true
  } catch (error) {
    if (error?.code !== "ENOENT") return { state: "unknown" }
  }
  const files = unified ? [unifiedTokenFile(home), tokenFile(home)] : [tokenFile(home), unifiedTokenFile(home)]
  for (const file of files) {
    try {
      return { raw: await fs.promises.readFile(file, "utf8") }
    } catch (error) {
      if (error?.code === "ENOENT") continue
      return { state: "unknown" }
    }
  }
  return { state: "missing" }
}`,
  );
}

export function patchAgySigninUnified(source) {
  source = replacePinned(
    source,
    'import { currentHome, tokenFile } from "./account.mjs"',
    'import os from "node:os"\nimport path from "node:path"\nimport { currentHome, readTokenText, tokenFile } from "./account.mjs"',
  );
  source = replacePinned(
    source,
    'const USER = "antigravity"',
    `const USER = "antigravity"
const UNIFIED_USER = "antigravity-unified"
async function keyringUsers(env = process.env) {
  const homeDir = env.HOME || env.USERPROFILE || os.homedir()
  const flag = path.join(homeDir, ".gemini", "antigravity-unified-session")
  try {
    await fs.promises.stat(flag)
    return [UNIFIED_USER, USER]
  } catch (error) {
    if (error?.code === "ENOENT") return [USER, UNIFIED_USER]
    return null
  }
}
function windowsScriptFor(users) {
  const targets = users.map((u) => \`'\${SERVICE}:\${u}'\`).join(", ")
  return \`
$ErrorActionPreference = 'Stop'
Add-Type -Namespace MagpieAgy -Name Cred -MemberDefinition @'
[DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern bool CredRead(string target, int type, int flags, out IntPtr cred);
[DllImport("advapi32.dll", EntryPoint = "CredFree")]
public static extern void CredFree(IntPtr cred);
'@
foreach ($t in @(\${targets})) {
  $p = [IntPtr]::Zero
  if (-not [MagpieAgy.Cred]::CredRead($t, 1, 0, [ref]$p)) {
    $e = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
    if ($e -eq 1168) { continue }
    "ERROR $e"
    exit 0
  }
  try {
    $ptr = [IntPtr]::Size
    $sizeAt = 8 + 2 * $ptr + 8
    $blobAt = $sizeAt + 4
    if ($blobAt % $ptr) { $blobAt += $ptr - ($blobAt % $ptr) }
    $size = [Runtime.InteropServices.Marshal]::ReadInt32($p, $sizeAt)
    $blob = [Runtime.InteropServices.Marshal]::ReadIntPtr($p, $blobAt)
    $bytes = New-Object byte[] $size
    if ($size -gt 0) { [Runtime.InteropServices.Marshal]::Copy($blob, $bytes, 0, $size) }
    'OK ' + [Convert]::ToBase64String($bytes)
    exit 0
  } finally { [MagpieAgy.Cred]::CredFree($p) }
}
'MISSING'
\`
}`,
  );
  source = replacePinned(
    source,
    `  if (home) {
    try {
      return { raw: await fs.promises.readFile(tokenFile(home), "utf8") }
    } catch (error) {
      return { state: error?.code === "ENOENT" ? "missing" : "unknown" }
    }
  }`,
    `  if (home) {
    return readTokenText(home)
  }`,
  );
  return replacePinned(
    source,
    `  if (platform === "darwin") {
    const r = await exec("/usr/bin/security", ["find-generic-password", "-s", SERVICE, "-a", USER, "-w"])
    // 44: errSecItemNotFound
    if (r.code === 44) return { state: "missing" }
    if (r.code !== 0) return { state: "unknown" }
    return { raw: r.stdout }
  }
  if (platform === "win32") {
    const r = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WINDOWS_SCRIPT])`,
    `  if (platform === "linux") return globalThis.__lcodeReadLinuxAgySignIn({ env, exec })
  if (platform === "darwin") {
    const users = await keyringUsers(env)
    if (!users) return { state: "unknown" }
    for (const user of users) {
      const r = await exec("/usr/bin/security", ["find-generic-password", "-s", SERVICE, "-a", user, "-w"])
      if (r.code === 44) continue
      if (r.code !== 0) return { state: "unknown" }
      return { raw: r.stdout }
    }
    return { state: "missing" }
  }
  if (platform === "win32") {
    const users = await keyringUsers(env)
    if (!users) return { state: "unknown" }
    const r = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", windowsScriptFor(users)])`,
  );
}

export function patchAgyUsageLimit(source) {
  // 原因：agy 1.5.x 将第三方 N-hour/day/week/month 限额输出为 "⚠ 5-hour third-party usage limit reached... Resets in ..."，
  // 若仅匹配 "individual quota reached" 会把限额横幅当正常正文泄漏给用户而不触发 429 恢复（plugins be616c666）。
  source = replacePinned(
    source,
    'const quotaReached = (detail) => /\\bindividual quota reached\\b/i.test(detail || "")',
    `const LIMIT_LINE = /^⚠ \\d+-(?:hour|day|week|month) (?:[A-Za-z-]+ ){0,3}usage limit reached\\b/i
const LIMIT_UNITS = ["hour", "day", "week", "month"]
const LIMIT_WORDS = "usage limit reached"
const LIMIT_HOLD_MAX = 96
function limitHead(line) {
  if (LIMIT_LINE.test(line)) return "full"
  if (line.includes("\\n") || line.length > LIMIT_HOLD_MAX) return null
  const m = /^⚠(?: (?:\\d+(?:-([A-Za-z]*)(?: (.*))?)?)?)?$/.exec(line)
  if (!m) return null
  const unit = (m[1] ?? "").toLowerCase()
  if (m[2] === undefined) return LIMIT_UNITS.some((known) => known.startsWith(unit)) ? "partial" : null
  if (!LIMIT_UNITS.includes(unit)) return null
  const rest = m[2].toLowerCase()
  for (let at = 0, words = 0; ; words++) {
    if (LIMIT_WORDS.startsWith(rest.slice(at))) return "partial"
    const space = rest.indexOf(" ", at)
    if (words === 3 || space < 0 || !/^[a-z-]+$/.test(rest.slice(at, space))) return null
    at = space + 1
  }
}
const quotaReached = (detail) => /\\b(?:(?:individual|third-party) quota|\\d+-(?:hour|day|week|month) (?:[a-z-]+ ){0,3}usage limit) reached\\b/i.test(detail || "")`,
  );
  source = replacePinned(
    source,
    "  ...AGENT_ERROR_MARKERS.map((marker) => marker.length), CAP_MARKER.length, CAP_TAIL_CORE.length, QUOTA_MARKER.length, BUSY_MARKER.length,",
    "  ...AGENT_ERROR_MARKERS.map((marker) => marker.length), CAP_MARKER.length, CAP_TAIL_CORE.length, QUOTA_MARKER.length, BUSY_MARKER.length, LIMIT_HOLD_MAX + 1,",
  );
  source = replacePinned(
    source,
    `      if (AGENT_ERROR_MARKERS.some((marker) => marker.startsWith(tail)) || QUOTA_MARKER.startsWith(tail) ||
        BUSY_MARKER.startsWith(tail) || (keep > 1 && (RETRY_MARKER.startsWith(tail) || ATTEMPT_MARKER.startsWith(tail) ||
          CAP_MARKER.startsWith(tail)))) {`,
    `      const at = text.length - keep
      const startsLine = at > 0 ? text[at - 1] === "\\n" : this.textTail === "" || this.textTail === "\\n"
      if (AGENT_ERROR_MARKERS.some((marker) => marker.startsWith(tail)) || QUOTA_MARKER.startsWith(tail) ||
        (tail[0] === "\\n" && limitHead(tail.slice(1)) === "partial") || (startsLine && limitHead(tail) === "partial") ||
        BUSY_MARKER.startsWith(tail) || (keep > 1 && (RETRY_MARKER.startsWith(tail) || ATTEMPT_MARKER.startsWith(tail) ||
          CAP_MARKER.startsWith(tail)))) {`,
  );
  return replacePinned(
    source,
    `  quotaEnding(text, core = QUOTA_CORE) {
    const at = text.lastIndexOf(core)
    if (at < 0) return -1
    const lineStart = at > 0 ? text[at - 1] === "\\n" : this.textTail === "" || this.textTail === "\\n"
    if (!lineStart || text.slice(at).trimEnd().includes("\\n")) return -1
    return at > 0 ? at - 1 : at
  }`,
    `  limitEnding(text) {
    const end = text.trimEnd().length
    const at = end > 0 ? text.lastIndexOf("⚠", end - 1) : -1
    if (at < 0) return -1
    const line = text.slice(at, end)
    const lineStart = at > 0 ? text[at - 1] === "\\n" : this.textTail === "" || this.textTail === "\\n"
    if (line.includes("\\n") || !lineStart || !LIMIT_LINE.test(line)) return -1
    return at > 0 ? at - 1 : at
  }
  quotaEnding(text, core = QUOTA_CORE) {
    const limitAt = core === QUOTA_CORE ? this.limitEnding(text) : -1
    const at = text.lastIndexOf(core)
    if (at < 0) return limitAt
    const lineStart = at > 0 ? text[at - 1] === "\\n" : this.textTail === "" || this.textTail === "\\n"
    if (!lineStart || text.slice(at).trimEnd().includes("\\n")) return limitAt
    return Math.max(limitAt, at > 0 ? at - 1 : at)
  }`,
  );
}
