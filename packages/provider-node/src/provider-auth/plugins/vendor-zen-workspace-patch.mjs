import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";

/** Host 已拥有项目身份和模型环境；不能从提示词或用户主目录再发现一遍。 */
export function patchZenWorkspace(path, source) {
  if (path !== "zen-free/provider.mjs") return source;
  source = replacePinned(
    source,
    'import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";\n',
    "",
  );
  source = replacePinned(source, 'import { homedir, tmpdir } from "node:os";\n', "");
  source = replacePinned(source, 'import { dirname, join, resolve } from "node:path";\n', "");
  // 同名声明无法唯一映射到运行时工具；在任何出站转换前拒绝这次请求。
  source = replacePinnedRegion(
    source,
    "  const declared = new Set(body.tools.map(nameOf)",
    "  // renamed first",
    `  const declared = new Set();
  const names = body.tools.map(nameOf);
  if (protocol === "chat" && Array.isArray(body.functions)) names.push(...body.functions.map(tool => tool?.name));
  for (const name of names) {
    if (typeof name !== "string") continue;
    if (declared.has(name)) throw new Error("Duplicate tool name: " + name);
    declared.add(name);
  }
`,
  );
  // 路径由 Host 传入；外部会话文本不能成为文件系统探测输入。
  source = replacePinnedRegion(
    source,
    "const ROOT = String.raw",
    "export async function limitSaid(",
    `export function statedDirectory() { return undefined; }
export const LIMIT_NOTE = " (OpenCode Zen reports that the free tier allowance for this client is exhausted.)";

`,
  );
  source = replacePinned(
    source,
    'if (typeof error?.message !== "string" || error.message.includes(LIMIT_NOTE))',
    'if (![error?.name, error?.type, error?.code].includes("FreeUsageLimitError") || typeof error?.message !== "string" || error.message.includes(LIMIT_NOTE))',
  );
  source = replacePinnedRegion(
    source,
    "export function repository(directory) {",
    "// How long a request",
    `
// 工作区身份来自 Host；不扫描 Git、不展开 ~，也不读取另一个执行环境的目录。
export function repository() { return undefined; }
export function projectID(identity) { return sha1("lcode-workspace:" + identity); }

`,
  );
  source = replacePinnedRegion(
    source,
    "export function environment(directory) {",
    "const ALPHABET =",
    `
// 原 Runtime 已构造环境；不根据用户文本追加推测的 cwd 或主目录。
export function environment() { return ""; }
export function addEnvironment() {}

`,
  );
  source = replacePinned(
    source,
    "const directory = statedDirectory(body, protocol) ?? homedir();",
    'const directory = given.get("x-opencode-project") || session;',
  );
  return replacePinned(
    source,
    'given.get("x-opencode-project") ||\n                (project?.vcs === "git" && project.id ? project.id : projectID(directory))',
    "projectID(directory)",
  );
}
