import { replacePinned } from "./vendor-source-patch.mjs";

// 适配 plugins 9bf3fe6a、f2181045。历史裁剪只能续接服务端原本持有且仍在等待的调用。
export function patchAgyDecember(source) {
  source = replacePinned(
    source,
    "  listTools() {",
    `  clientToolName(wire) {
    return this.tools.find(tool => agyToolName(tool.name) === wire)?.name ?? wire
  }

  listTools() {`,
  );
  source = replacePinned(
    source,
    "function agentDefinition() {",
    `export function agyToolName(name) {
  if (typeof name !== "string" || name.length <= 50) return name
  return "t" + digest(name).slice(0, 16) + "_" + name.slice(-32)
}
function agentDefinition() {`,
  );
  source = replacePinned(
    source,
    "      this.fitted = fitTools(this.tools.map((tool) => ({ ...tool, _meta:",
    `      const wireNames = this.tools.map(tool => agyToolName(tool.name))
      if (new Set(wireNames).size !== wireNames.length) throw new UnsupportedContent("ambiguous ACP tool names")
      this.fitted = fitTools(this.tools.map((tool) => ({ ...tool, name: agyToolName(tool.name), _meta:`,
  );
  source = replacePinned(
    source,
    "const tool = ideToolOf(params?.toolCall)",
    "const tool = this.clientToolName(ideToolOf(params?.toolCall))",
  );
  source = replacePinned(
    source,
    "    const name = message.name",
    "    const name = this.clientToolName(message.name)",
  );
  source = source
    .replaceAll("Loaded tool: ${block.tool_name}", "Loaded tool: ${agyToolName(block.tool_name)}")
    .replaceAll("Loaded tool: ${part.tool_name}", "Loaded tool: ${agyToolName(part.tool_name)}")
    .replaceAll("[tool call ${block.name} id=", "[tool call ${agyToolName(block.name)} id=");
  source = replacePinned(
    source,
    "function historyKey(messages) {",
    `function sameBeforePendingCall(expected, actual) {
  if (historyKey(expected) === historyKey(actual)) return true
  // 至少保留工具调用前相同的用户输入。其他分支的缩短历史不算同一个回合。
  if (!expected.length || !actual.length || historyKey(expected.slice(-1)) !== historyKey(actual.slice(-1))) return false
  let start = 0, left = expected.length, right = actual.length
  while (start < left && start < right && historyKey([expected[start]]) === historyKey([actual[start]])) start++
  while (left > start && right > start && historyKey([expected[left - 1]]) === historyKey([actual[right - 1]])) { left--; right-- }
  const prior = expected.slice(start, left), compact = actual.slice(start, right)
  if (compact.length > prior.length || historyKey(compact).length >= historyKey(prior).length) return false
  if (compact.length < prior.length) return true
  const withoutResults = run => run.map(msg => !Array.isArray(msg.content) ? msg : {...msg, content: msg.content.map(part => part?.type === "tool_result" ? {...part, content: ""} : part)})
  return historyKey(withoutResults(prior)) === historyKey(withoutResults(compact))
}
function historyKey(messages) {`,
  );
  source = replacePinned(
    source,
    "if (historyKey(this.expectedMessages.slice(0, expectedSplit)) !== historyKey(history.slice(0, split))) return false",
    "if (!sameBeforePendingCall(this.expectedMessages.slice(0, expectedSplit), history.slice(0, split))) return false",
  );
  // ACP 以嵌入资源传入 PDF 原字节，模型没有读取本机任意路径的权限。
  source = replacePinned(
    source,
    "function parseUserDocumentText(block, inToolResult = false) {",
    `function pdfSource(block) {
  const source = block?.type === "document" && block.source
  return source?.type === "base64" && source.media_type?.split(";")[0].trim().toLowerCase() === "application/pdf" ? source : null
}
function pdfResource(source) {
  const data = source.data
  if (typeof data !== "string" || !data.length || data.length > 32 * 1024 * 1024 || data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new UnsupportedContent("invalid or oversized inline PDF data")
  const bytes = Buffer.from(data, "base64")
  if (bytes.subarray(0, 5).toString("ascii") !== "%PDF-") throw new UnsupportedContent("invalid PDF signature")
  return { type: "resource", resource: { uri: "urn:sha256:" + digest(bytes), mimeType: "application/pdf", blob: data } }
}
function parseUserDocumentText(block, inToolResult = false) {
  if (!inToolResult && pdfSource(block)) return "[PDF: " + pdfResource(block.source).resource.uri + "]"`,
  );
  source = replacePinned(
    source,
    '    if (block?.type === "image") {\n      parts.push(parseUserImage(block))',
    `    if (pdfSource(block)) {
      parts.push(pdfResource(block.source))
      afterToolResult = false
    } else if (block?.type === "image") {
      parts.push(parseUserImage(block))`,
  );
  source = replacePinned(
    source,
    '    } else if (part.type === "image" && part.data) {',
    `    } else if (part.type === "resource" && part.resource?.mimeType === "application/pdf") {
      out.push(part)
    } else if (part.type === "image" && part.data) {`,
  );
  source = replacePinned(
    source,
    "    const capabilities = init?.agentCapabilities ?? {}",
    "    const capabilities = init?.agentCapabilities ?? {}\n    this.supportsPdf = capabilities.promptCapabilities?.embeddedContext === true",
  );
  source = replacePinned(
    source,
    '    if (content.some(block => block.type === "image") && !this.supportsImages) {',
    `    if (content.some(block => block.type === "resource") && (!this.supportsPdf || !/^gemini-/i.test(model))) throw new UnsupportedContent("PDF requires a Gemini model and an ACP server with embedded context support")
    if (content.some(block => block.type === "image") && !this.supportsImages) {`,
  );
  source = replacePinned(
    source,
    "      const caps = init?.agentCapabilities ?? {}",
    "      const caps = init?.agentCapabilities ?? {}\n      if (gen === state.offeredGen) state.supportsPdf = caps.promptCapabilities?.embeddedContext === true",
  );
  source = replacePinned(
    source,
    "input: { text: true, image: true }, output: { text: true }",
    "input: { text: true, image: true, ...(/^gemini-/i.test(model.id) && ms().supportsPdf ? { pdf: true } : {}) }, output: { text: true }",
  );
  return source;
}
