import { replacePinned } from "./vendor-source-patch.mjs";

/** agy 0.1.151 命令字样兼容，沿用 LCode 已有的 ACP 和 MCP 回合所有权。 */
export function patchAgyPrompt(path, source) {
  if (path === "agy-cli/cloak.mjs")
    return (
      source +
      "\n" +
      String.raw`// agy 会把整段提示中的独立命令词当成执行。Go 的空白集合含 U+0085，JS 的 \s 不适用。
const slashWords = /(^|\p{White_Space})\/([^\p{White_Space}]+)/gu
const joiner = "\u2060"
const defaults = [
  "goal", "compact", "schedule", "browser", "plan", "grill-me", "teamwork",
  "learn", "boost", "agy-customizations", "antigravity-guide", "run-workflow", "swarm",
]

export function literalPrompt(parts, advertised) {
  const names = new Set([...defaults, ...advertised])
  const escaped = new Set()
  const literal = new Set()
  const prompt = parts.map(part => {
    if (part?.type !== "text" || typeof part.text !== "string") return part
    const text = part.text.replace(slashWords, (word, space, name) => {
      if (name.startsWith(joiner)) literal.add(name.slice(1))
      if (!names.has(name)) return word
      escaped.add(name)
      return space + "/" + joiner + name
    })
    return text === part.text ? part : { ...part, text }
  })
  for (const name of literal) escaped.delete(name)
  return { prompt, escaped }
}

export function restoreLiteralArguments(args, escaped) {
  if (!escaped?.size) return args
  function restore(value) {
    if (typeof value === "string") {
      return value.replace(slashWords, (word, space, name) =>
        name.startsWith(joiner) && escaped.has(name.slice(1)) ? space + "/" + name.slice(1) : word)
    }
    if (Array.isArray(value)) return value.map(restore)
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restore(item)]))
    return value
  }
  return restore(args)
}
`
    );
  if (path !== "agy-cli/index.mjs") return source;
  // 新会话的命令通知可能先于 session/new 的响应。用实际会话 ID 认领，别的会话始终无法改写发送副本。
  source = replacePinned(
    source,
    'import { cloakUser, hint, outgoing, turnsAway } from "./cloak.mjs"',
    'import { cloakUser, hint, literalPrompt, outgoing, restoreLiteralArguments, turnsAway } from "./cloak.mjs"',
  );
  source = replacePinned(
    source,
    "    let session = null",
    "    this.openingSlashCommands = new Map()\n    let session = null",
  );
  source = replacePinned(
    source,
    "    this.currentModel = session?.models?.currentModelId ?? null",
    "    this.slashCommands = this.openingSlashCommands.get(this.sessionId) ?? []\n    this.openingSlashCommands = null\n    this.currentModel = session?.models?.currentModelId ?? null",
  );
  source = replacePinned(
    source,
    '  #onNotification(method, params) {\n    if (method !== "session/update" || params?.sessionId !== this.sessionId) return',
    `  #onNotification(method, params) {
    if (method !== "session/update") return
    const announcement = params?.update
    if (announcement?.sessionUpdate === "available_commands_update") {
      if (typeof params.sessionId !== "string" || !Array.isArray(announcement.availableCommands)) return
      const names = announcement.availableCommands.map(cmd => cmd?.name).filter(name =>
        typeof name === "string" && name && !name.startsWith("\u2060"))
      if (this.openingSlashCommands) this.openingSlashCommands.set(params.sessionId, names)
      else if (params.sessionId === this.sessionId) this.slashCommands = names
      return
    }
    if (params?.sessionId !== this.sessionId) return`,
  );
  source = replacePinned(
    source,
    "        const promptNumber = turn.beginPrompt(promptParts, lateCalls)",
    "        const promptNumber = turn.beginPrompt(promptParts, lateCalls)\n        const wire = literalPrompt(promptParts, this.slashCommands ?? [])\n        turn.escapedSlashCommands = wire.escaped",
  );
  source = replacePinned(
    source,
    '            prompt: promptParts.length ? promptParts : [{ type: "text", text: "" }],',
    '            prompt: wire.prompt.length ? wire.prompt : [{ type: "text", text: "" }],',
  );
  source = replacePinned(
    source,
    "    // agy consumes its internal toolSummary instead of forwarding it to MCP.",
    "    args = restoreLiteralArguments(args, turn.escapedSlashCommands)\n    // agy consumes its internal toolSummary instead of forwarding it to MCP.",
  );
  return source;
}
