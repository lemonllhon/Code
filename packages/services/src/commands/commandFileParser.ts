import type { CommandConfig } from "@lcode/shared";

export type CommandFileFormat = "markdown";

interface ParsedCommandFile {
  name: string;
  prompt: string;
  content: string;
  filePath: string;
  description?: string;
  argumentHint?: string;
}

interface MarkdownCommandParts {
  frontmatterLines: string[];
  contentLines: string[];
}

function getCrossPlatformBasename(filePath: string): string {
  return filePath.split(/[\\/]+/).pop() ?? "";
}

function normalizeLineEndings(content: string): string {
  return content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

function splitMarkdownCommandContent(content: string): MarkdownCommandParts {
  // 修复依据：必须先统一换行并仅在首行是 `---` 时识别 YAML frontmatter，
  // 否则无 frontmatter 且正文包含两个 `---` 分隔线的命令文件会被错误截断。
  const lines = normalizeLineEndings(content).split("\n");
  if (lines[0]?.trim() !== "---") {
    return { frontmatterLines: [], contentLines: lines };
  }
  const frontmatterEnd = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (frontmatterEnd === -1) {
    return { frontmatterLines: [], contentLines: lines };
  }

  return {
    frontmatterLines: lines.slice(1, frontmatterEnd),
    contentLines: lines.slice(frontmatterEnd + 1),
  };
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (typeof parsed === "string") return parsed;
    } catch {
      return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function formatYamlScalar(value: string): string {
  const trimmed = value.trim();
  if (
    /[\r\n]/.test(trimmed) ||
    /[:#"'`[\]{}|>*&!%@,]/.test(trimmed) ||
    /^[-?\s]/.test(trimmed) ||
    /\s$/.test(trimmed)
  ) {
    return JSON.stringify(trimmed);
  }
  return trimmed;
}

function readFrontmatterKey(line: string): string | undefined {
  if (line.startsWith(" ") || line.startsWith("\t")) {
    return undefined;
  }
  const match = /^([A-Za-z0-9_-]+)\s*:/.exec(line.trim());
  return match?.[1]?.toLowerCase();
}

function readFrontmatterMultilineValue(
  lines: readonly string[],
  targetKey: string,
): string | undefined {
  const collected: string[] = [];
  let collecting = false;

  for (const line of lines) {
    const key = readFrontmatterKey(line);
    if (key) {
      if (collecting) {
        break;
      }
      if (key === targetKey) {
        collecting = true;
        const value = line.split(":").slice(1).join(":").trim();
        if (value) {
          collected.push(value);
        }
      }
      continue;
    }

    if (collecting && (line.startsWith(" ") || line.startsWith("\t"))) {
      collected.push(line.trim());
    }
  }

  const value = unquoteYamlScalar(collected.join(" "));
  return value || undefined;
}

function preserveFrontmatterLines(
  existingContent: string | undefined,
  replacedKeys: ReadonlySet<string>,
): string[] {
  const preserved: string[] = [];
  let skipUntilNextKey = false;

  for (const line of splitMarkdownCommandContent(existingContent ?? "").frontmatterLines) {
    const key = readFrontmatterKey(line);
    if (key) {
      skipUntilNextKey = replacedKeys.has(key);
    }
    if (!skipUntilNextKey) {
      preserved.push(line);
    }
  }

  return preserved;
}

function parseMarkdownCommandFile(content: string, filePath: string): ParsedCommandFile | null {
  const { frontmatterLines, contentLines } = splitMarkdownCommandContent(content);
  const fileName = getCrossPlatformBasename(filePath);
  const name = `/${fileName.replace(/\.md$/i, "")}`;
  const prompt = contentLines.join("\n").trim();

  if (!name) {
    return null;
  }

  return {
    name,
    prompt,
    content: contentLines.join("\n"),
    filePath,
    description: readFrontmatterMultilineValue(frontmatterLines, "description"),
    argumentHint: readFrontmatterMultilineValue(frontmatterLines, "argument-hint"),
  };
}

function generateMarkdownCommandFileContent(
  config: CommandConfig,
  existingContent?: string,
): string {
  const replacedKeys = new Set<string>(["description", "argument-hint"]);
  const frontmatterLines = preserveFrontmatterLines(existingContent, replacedKeys);

  if (config.description?.trim()) {
    frontmatterLines.push(`description: ${formatYamlScalar(config.description)}`);
  }
  if (config.argumentHint?.trim()) {
    frontmatterLines.push(`argument-hint: ${formatYamlScalar(config.argumentHint)}`);
  }

  if (frontmatterLines.length === 0) {
    return config.prompt;
  }

  return `---
${frontmatterLines.join("\n")}
---

${config.prompt}`;
}

export class CommandFileParser {
  static parseCommandFile(
    content: string,
    filePath: string,
    _format: CommandFileFormat = "markdown",
  ): ParsedCommandFile | null {
    try {
      return parseMarkdownCommandFile(content, filePath);
    } catch {
      return null;
    }
  }

  static generateCommandFileContent(
    config: CommandConfig,
    _format: CommandFileFormat = "markdown",
    existingContent?: string,
  ): string {
    return generateMarkdownCommandFileContent(config, existingContent);
  }
}
