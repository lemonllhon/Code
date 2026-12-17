import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { LocationResults, LspError, readSource } from "./documents.js";
import { scanScriptImports } from "./link-imports.js";

const domains = {
  vue: /\.(vue|[cm]?[jt]sx?)$/i,
  react: /\.[cm]?[jt]sx?$/i,
  style: /\.(css|scss|less|vue|html|[jt]sx?)$/i,
  mapper: /\.(java|xml)$/i,
  spring: /\.(java|kt|properties|ya?ml)$/i,
  go: /\.(go|ya?ml|toml|json)$/i,
  cargo: /(?:^Cargo\.toml|\.rs)$/i,
  http: /\.(java|kt|go|py|rs|vue|[jt]sx?)$/i,
};
type Domain = keyof typeof domains;
const skip = new Set(["node_modules", "vendor", "target", "dist", "build", "coverage", "out"]);

// 所有模式只捕获键，避免把查询文本拼接成正则。每行只给出首个匹配位置。
function matchLine(domain: Domain, key: string, file: string, line: string) {
  if (/^\s*(?:\/\/|<!--|#|\/\*|\*)/.test(line)) return;
  function find(...patterns: RegExp[]) {
    for (const pattern of patterns) {
      for (const m of line.matchAll(pattern)) {
        if (m[1] === key) return m.index + m[0].length - key.length;
      }
    }
  }
  const config = /^\s*["']?([\w.-]+)(?=["']?\s*[:=])/g;
  switch (domain) {
    case "vue":
    case "react":
      for (const m of line.matchAll(/\bimport\s+(?:type\s+)?\{([^}]*)\}/g)) {
        for (const part of m[1]!.matchAll(/(?:^|,)\s*(?:type\s+)?([\w$]+)(?=\s*(?:,|as\b|$))/g)) {
          if (part[1] === key)
            return m.index + m[0].indexOf("{") + 1 + part.index + part[0].length - key.length;
        }
      }
      return find(
        /(?:^|<script\b[^>]*>|;)\s*import\s+(?:type\s+)?([\w$]+)(?=\s*(?:[,}]|from\b|as\b))/g,
        /\bimport\s+(?:[^;]*?\bfrom\s+)?["'](?:[^"']*\/)?([\w.-]+?)(?=(?:\.(?:vue|[jt]sx?))?["'])/g,
        /\bimport\([^)]*?\/([\w.-]+?)(?=\.(?:vue|[jt]sx?)["'])/g,
      );
    case "style": {
      if (/\.(css|scss|less|vue)$/i.test(file)) {
        const at = find(/(?:^|[\s.#},>+~])\.([\w-]+)(?=[\s.#:{,>+~[]|$)/g);
        if (at !== undefined) return at;
      }
      for (const m of line.matchAll(/\bclass(?:Name)?\s*=\s*["']([^"']*)/g)) {
        for (const token of m[1]!.matchAll(/\S+/g))
          if (token[0] === key) return m.index + m[0].length - m[1]!.length + token.index;
      }
      return find(/(?:\bstyles|\$style)\.([\w-]+)/g);
    }
    case "mapper":
      if (/\.xml$/i.test(file))
        return find(
          /<(?:select|insert|update|delete|sql|resultMap)\b[^>]*?\bid\s*=\s*["']([\w.-]+)/g,
          /<mapper\b[^>]*?\bnamespace\s*=\s*["'](?:[\w.]+\.)?(\w+)/g,
        );
      return find(
        /\b(?:\w*Mapper|mapper)\.(\w+)(?=\s*\()/g,
        ...(/Mapper\.java$/i.test(file)
          ? [/\binterface\s+(\w+)/g, /\b[\w<>?,.[\]]+\s+(\w+)(?=\s*\()/g]
          : []),
      );
    case "spring":
      return /\.(java|kt)$/i.test(file)
        ? find(
            /@Value\s*\(\s*["']\\?\$\{([\w.-]+)(?=[:}])/g,
            /(?:@ConfigurationProperties|\.getProperty)\s*\(\s*(?:(?:prefix|value)\s*=\s*)?["']([\w.-]+)(?=["'])/g,
          )
        : find(config);
    case "go":
      if (/\.json$/i.test(file)) return find(/(?:^|[{,])\s*"([\w.-]+)(?="\s*:)/g);
      return /\.go$/i.test(file)
        ? find(
            /\b(?:os\.(?:Getenv|LookupEnv)|viper\.Get\w*)\s*\(\s*"([\w.-]+)(?=")/g,
            /\b(?:mapstructure|yaml|json|env):"([\w.-]+)(?=[,"])/g,
          )
        : find(config);
    case "cargo":
      if (/\.rs$/i.test(file)) {
        key = key.replaceAll("-", "_");
        return find(/\b(?:use|extern\s+crate)\s+(\w+)(?=::|;|\s+as\b)/g);
      }
      return find(
        /^\s*(?:name|package)\s*=\s*["']([\w-]+)/g,
        /^\s*([\w-]+)(?=\s*=)/g,
        /^\[(?:\w+-)?dependencies\.([\w-]+)(?=\])/g,
      );
    case "http":
      return find(
        /@(?:Request|Get|Put|Patch|Delete|Post)Mapping\s*\(\s*(?:(?:value|path)\s*=\s*)?["']([^"']+)(?=["'])/g,
        /(?:\bfetch|\b(?:app|router|server|axios|api|http|mux|r|e|engine|gin)\.(?:get|post|put|delete|patch|HandleFunc|Handle|route))\s*\(\s*["']([^"']+)(?=["'])/gi,
      );
  }
}

// 只跟踪普通 YAML 映射的缩进，序列、模板和别名交由调用方复核。
function yamlKey(key: string) {
  const stack: { indent: number; name: string }[] = [];
  return (line: string) => {
    if (/^\s*(?:#|$)/.test(line)) return;
    const indent = line.length - line.trimStart().length;
    while (stack.length && stack.at(-1)!.indent >= indent) stack.pop();
    const m = /^ *["']?([\w.-]+)["']?\s*:\s*(.*)$/.exec(line);
    if (!m) return;
    const name = m[1]!;
    if (stack.length > 64) return;
    const qualified = [...stack.map((item) => item.name), name].join(".");
    if (!m[2] || m[2].startsWith("#")) stack.push({ indent, name });
    if (qualified === key) return { character: line.indexOf(name), length: name.length };
  };
}

export async function queryLinks(query: string, root: string, signal: AbortSignal, offset = 0) {
  const parsed = /^link:([a-z]+):([^\s"'\p{Cc}]{1,128})$/u.exec(query);
  if (!parsed || !Object.hasOwn(domains, parsed[1]!))
    throw new LspError("invalid_position", "Expected link:domain:key.");
  const domain = parsed[1] as Domain;
  const key = parsed[2]!;
  const results = new LocationResults(root, signal);
  results.reasons.add("workspace_incomplete");
  const dirs = [root];
  const budget = { remainingBytes: 32 * 1024 * 1024 };
  let files = 0;
  let entries = 0;
  outer: for (const dir of dirs) {
    signal.throwIfAborted();
    const items = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of items.sort((a, b) => a.name.localeCompare(b.name))) {
      if (++entries > 65536) break outer;
      if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
      const filePath = join(dir, entry.name);
      if (entry.isDirectory() && !skip.has(entry.name) && dirs.length < 2048) dirs.push(filePath);
      if (!entry.isFile() || !domains[domain].test(entry.name)) continue;
      if (++files > 8192 || budget.remainingBytes <= 0) break outer;
      const source = await readSource(
        { workspaceRoot: root, filePath, position: { line: 0, character: 0 } },
        signal,
        root,
        budget,
      ).catch(() => undefined);
      signal.throwIfAborted();
      if (!source) continue;
      if (domain === "mapper" && /\.xml$/i.test(filePath) && !/<mapper\b/.test(source.text))
        continue;
      const needle =
        domain === "cargo" && filePath.endsWith(".rs") ? key.replaceAll("-", "_") : key;
      const nested =
        (domain === "spring" || domain === "go") && key.includes(".") && /\.ya?ml$/i.test(filePath)
          ? yamlKey(key)
          : undefined;
      if (!nested && !source.text.includes(needle)) continue;
      if (domain === "vue" || domain === "react") {
        // 根因：逐行正则无法识别 Prettier 格式化后的跨行导入，导致 link:vue / link:react 遗漏大量本地组件导入。
        // 修复依据：改为文件级 AST 导入索引扫描，保留文本预过滤与扫描预算，并精确映射回原文件 UTF-16 坐标。
        const astMatches = scanScriptImports(filePath, source.text, key);
        if (astMatches) {
          for (const match of astMatches) {
            if (!results.canRequest()) break outer;
            results.scan([match.character]);
            const location = await results.resolve(source.uri, {
              start: { line: match.line, character: match.character },
              end: { line: match.line, character: match.character + match.length },
            });
            if (location) results.add({ ...location, kind: "link." + domain, name: key });
          }
          continue;
        }
      }
      for (const [line, row] of source.text.split(/\r\n?|\n/).entries()) {
        if ((line & 1023) === 0) signal.throwIfAborted();
        if (row.length > 4096) continue;
        const mapping = nested?.(row);
        const character =
          mapping?.character ??
          (row.includes(needle) ? matchLine(domain, key, filePath, row) : undefined);
        if (character === undefined) continue;
        if (!results.canRequest()) break outer;
        results.scan([character]);
        const location = await results.resolve(source.uri, {
          start: { line, character },
          end: { line, character: character + (mapping?.length ?? key.length) },
        });
        if (location) results.add({ ...location, kind: "link." + domain, name: key });
      }
    }
  }
  return results.finish("workspaceSymbol", offset);
}
