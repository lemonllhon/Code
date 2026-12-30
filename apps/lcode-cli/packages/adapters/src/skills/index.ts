// ============================================================
// Node Skill Adapter
// ============================================================

import { open, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type {
  SkillContent,
  SkillDiagnostic,
  SkillDiscoverRequest,
  SkillLoadOutcome,
  SkillMetadata,
  SkillOperationOptions,
  SkillPort,
  SkillRoot,
} from "@lcode/contracts";
import {
  DEFAULT_SKILL_CONFLICT_POLICY,
  declaredSkillUsageMode,
  resolvePreferredSkillCandidate,
  type SkillConflictPolicy,
  type SkillUsageMode,
} from "@lcode/shared";
import { resolveDefaultSkillRoots, type SkillRootResolutionOptions } from "./roots.js";
import { attachSearchCategories } from "./search-categories.js";
import { walkSkillMarkdownPaths } from "@lcode/shared/node";
import { scanSkillFilesUnderRoot } from "./scan.js";
import { extractFrontmatter, parseFlatYaml, parseScalar, stripFrontmatter } from "./frontmatter.js";

const MAX_DESCRIPTION_LENGTH = 1024;
const SAFE_FRONTMATTER_KEYS = new Set([
  "name",
  "description",
  "when_to_use",
  "license",
  "metadata",
  "lcode-usage-mode",
]);
const DEFAULT_MAX_SKILL_BYTES = 100_000;
const MAX_PLUGIN_MANIFEST_SEARCH_DEPTH = 5;
const PLUGIN_MANIFEST_RELATIVE_PATHS = [
  ".lcode-plugin/plugin.json",
  ".claude-plugin/plugin.json",
  ".codex-plugin/plugin.json",
  ".cursor-plugin/plugin.json",
] as const;

export interface NodeSkillAdapterOptions extends SkillRootResolutionOptions {
  // 被禁用的 SKILL.md 绝对路径集合（来自 config.json 的 skill.<path>.enable=false）。
  // 命中的 skill 在发现阶段直接剔除，使 discover/load/inspect 全链路保持一致。
  disabledPaths?: Iterable<string>;
  manualPaths?: Iterable<string>;
  onDemandPaths?: Iterable<string>;
  workspaceIdentity?: string;
  skipUserConfig?: boolean;
  /** 显式自动覆盖，未配置的路径仍使用文件声明。 */
  autoPaths?: Iterable<string>;
  /** 同名技能冲突持久策略；缺省按 workspace-first 裁决。 */
  conflictPolicy?: SkillConflictPolicy;
}

export class NodeSkillAdapter implements SkillPort {
  private readonly modeByPath: Promise<ReadonlyMap<string, SkillUsageMode>>;
  private readonly conflictPolicy: SkillConflictPolicy;
  private readonly pluginNameBySkillRoot = new Map<string, Promise<string | undefined>>();

  constructor(private readonly options: NodeSkillAdapterOptions = {}) {
    this.conflictPolicy = options.conflictPolicy ?? DEFAULT_SKILL_CONFLICT_POLICY;
    this.modeByPath = resolveModePaths(options);
  }

  async discoverSkills(
    request: SkillDiscoverRequest,
    options?: SkillOperationOptions,
  ): Promise<SkillLoadOutcome> {
    throwIfAborted(options);

    const workingDirectory = resolve(request.workingDirectory);
    const roots = request.roots ?? (await resolveDefaultSkillRoots(workingDirectory, this.options));
    const modes = await this.modeByPath;
    const diagnostics: SkillDiagnostic[] = [];
    const selected = new Map<string, SkillMetadata>();
    let totalDiscovered = 0;

    for (const root of roots.toSorted((a, b) => a.priority - b.priority)) {
      throwIfAborted(options);
      const skillPaths = await this.skillFilesUnderRoot(root, diagnostics);
      for (const path of skillPaths) {
        throwIfAborted(options);
        const mode = modes.size ? await lookupMode(modes, path) : undefined;
        if (mode === "disabled") continue;
        const parsed = await this.parseSkill(path, root, diagnostics, mode);
        if (!parsed) continue;
        totalDiscovered++;
        // 同名技能可能来自不同技能生态或版本，不能只按 name 去重；路径才是安装项身份。
        if (selected.has(parsed.path)) {
          continue;
        }
        selected.set(parsed.path, parsed);
      }
    }

    const skills = Array.from(selected.values()).toSorted((a, b) => a.name.localeCompare(b.name));
    if (request.includeSearchCategories === true) {
      // 工作目录可能已切到项目子目录，不能用变化后的 cwd 计算项目分类归属。
      await attachSearchCategories(
        skills,
        request.categoryWorkspacePath || workingDirectory,
        this.options,
      );
      throwIfAborted(options);
    }
    return {
      skills,
      diagnostics,
      totalDiscovered,
    };
  }

  async loadSkill(
    request: { name: string; workingDirectory: string; roots?: SkillRoot[]; maxBytes?: number },
    options?: SkillOperationOptions,
  ): Promise<SkillContent> {
    throwIfAborted(options);

    const outcome = await this.discoverSkills(
      {
        workingDirectory: request.workingDirectory,
        roots: request.roots,
      },
      options,
    );
    const matched = outcome.skills.filter((skill) => matchesSkillRequest(skill, request.name));
    const preferred = resolvePreferredSkillCandidate(
      matched.map((skill) => ({
        skill,
        name: skill.name,
        path: skill.path,
        scope:
          skill.source === "plugin" ? "plugin" : skill.scope === "project" ? "workspace" : "user",
      })),
      this.conflictPolicy,
    );
    const metadata = preferred?.winner.skill;
    if (!metadata) {
      throw new Error(`Skill not found: ${request.name}`);
    }

    const maxBytes = request.maxBytes ?? DEFAULT_MAX_SKILL_BYTES;
    const info = await stat(metadata.path);
    const truncated = info.size > maxBytes;
    const buffer = truncated
      ? await readFirstBytes(metadata.path, maxBytes)
      : await readFile(metadata.path);
    const rawContent = buffer.toString("utf8");
    const content = stripFrontmatter(rawContent).trim();

    return {
      metadata,
      content,
      baseDirectory: metadata.directory,
      bytesRead: buffer.byteLength,
      sizeBytes: info.size,
      truncated,
    };
  }

  private async skillFilesUnderRoot(
    skillRoot: SkillRoot,
    diagnostics: SkillDiagnostic[],
  ): Promise<string[]> {
    const onError = (path: string, error: unknown) => {
      if (!isNotFoundError(error))
        diagnostics.push({
          code: "skill_scan_failed",
          severity: "warning",
          message: error instanceof Error ? error.message : "Failed to scan skill directory",
          path,
        });
    };
    // 个人和项目根若只查一层，设置中已分类的嵌套技能在检索和调用时都会消失。
    if (skillRoot.source !== "plugin") {
      const files: string[] = [];
      for await (const path of walkSkillMarkdownPaths(skillRoot.path, { onError }))
        files.push(path);
      return files;
    }
    // 插件仍只扫描 manifest 指定的根和直接子目录，拒绝任何层级的链接。
    return scanSkillFilesUnderRoot(skillRoot.path, { followSymbolicLinks: false }).catch(
      (error) => {
        onError(skillRoot.path, error);
        return [];
      },
    );
  }

  private async parseSkill(
    path: string,
    root: SkillRoot,
    diagnostics: SkillDiagnostic[],
    override: Exclude<SkillUsageMode, "disabled"> | undefined,
  ): Promise<SkillMetadata | null> {
    let rawContent: string;
    try {
      rawContent = await readFile(path, "utf8");
    } catch (error) {
      if (isNotFoundError(error)) return null;
      diagnostics.push({
        code: "skill_read_failed",
        severity: "warning",
        message: error instanceof Error ? error.message : `Failed to read skill: ${path}`,
        path,
      });
      return null;
    }

    const frontmatter = extractFrontmatter(rawContent);
    // 无 frontmatter 的手写 skill 仍可按目录名加载，避免设置页/CLI 出现无修复价值的错误。
    const parsed = frontmatter
      ? parseFlatYaml(frontmatter, path, diagnostics)
      : { values: {}, keys: [] };
    const name =
      parseScalar(parsed.values.name) ?? (frontmatter ? undefined : basename(dirname(path)));
    if (!name) {
      diagnostics.push({
        code: "skill_missing_name",
        severity: "error",
        message: `Skill frontmatter must include a name: ${path}`,
        path,
      });
      return null;
    }
    const rawDescription = parsed.values.description;
    if (!rawDescription && frontmatter) {
      diagnostics.push({
        code: "skill_missing_description",
        severity: "error",
        message: `Skill frontmatter must include a description: ${path}`,
        path,
        skillName: name,
      });
      return null;
    }
    const description = rawDescription ?? "";
    if (description.length > MAX_DESCRIPTION_LENGTH) {
      diagnostics.push({
        code: "skill_description_too_long",
        severity: "error",
        message: `Skill description is too long: ${name}`,
        path,
        skillName: name,
      });
      return null;
    }

    // 第三方/旧版 skill 常带 version、homepage 等扩展字段。
    // 这些字段不影响加载，不再作为 warning 暴露，只保留 safeToAutoLoad 的保守判断。
    const pluginAlias = await this.resolvePluginSkillAlias(name, root);
    const mode = override ?? declaredSkillUsageMode(frontmatter);

    return {
      name,
      description,
      whenToUse: parseScalar(parsed.values.when_to_use),
      ...pluginAlias,
      path,
      directory: dirname(path),
      rootPath: root.path,
      scope: root.scope,
      source: root.source,
      safeToAutoLoad: parsed.keys.every((key) => SAFE_FRONTMATTER_KEYS.has(key)),
      frontmatterKeys: parsed.keys,
      policy: {
        allowImplicitInvocation: mode === "auto",
        ...(mode === "on-demand" ? { onDemand: true } : {}),
      },
    };
  }

  private async resolvePluginSkillAlias(
    skillName: string,
    root: SkillRoot,
  ): Promise<Pick<SkillMetadata, "pluginId" | "pluginName" | "qualifiedName"> | undefined> {
    if (root.source !== "plugin") return undefined;
    const pluginName = await this.resolvePluginName(root.path);
    if (!pluginName) return undefined;

    return {
      ...(root.pluginId ? { pluginId: root.pluginId } : {}),
      pluginName,
      qualifiedName: `${pluginName}:${skillName}`,
    };
  }

  private async resolvePluginName(skillRootPath: string): Promise<string | undefined> {
    const resolvedRoot = resolve(skillRootPath);
    let cached = this.pluginNameBySkillRoot.get(resolvedRoot);
    if (!cached) {
      cached = readPluginNameForSkillRoot(resolvedRoot);
      this.pluginNameBySkillRoot.set(resolvedRoot, cached);
    }
    return cached;
  }
}

export { resolveSkillConflictPolicyFromConfig } from "./conflict-policy.js";
export function createNodeSkillAdapter(options: NodeSkillAdapterOptions = {}): NodeSkillAdapter {
  return new NodeSkillAdapter(options);
}

function matchesSkillRequest(skill: SkillMetadata, requestName: string): boolean {
  return skill.name === requestName || skill.qualifiedName === requestName;
}

async function readPluginNameForSkillRoot(skillRootPath: string): Promise<string | undefined> {
  let current = resolve(skillRootPath);
  for (let depth = 0; depth <= MAX_PLUGIN_MANIFEST_SEARCH_DEPTH; depth++) {
    for (const relativePath of PLUGIN_MANIFEST_RELATIVE_PATHS) {
      const pluginName = await readPluginNameFromManifest(join(current, relativePath));
      if (pluginName) return pluginName;
    }

    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

async function readPluginNameFromManifest(manifestPath: string): Promise<string | undefined> {
  try {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { name?: unknown };
    return typeof manifest.name === "string" && manifest.name.trim().length > 0
      ? manifest.name.trim()
      : undefined;
  } catch (error) {
    if (isNotFoundError(error)) return undefined;
    return undefined;
  }
}

async function resolveModePaths(
  options: NodeSkillAdapterOptions,
): Promise<ReadonlyMap<string, SkillUsageMode>> {
  const modes = new Map<string, SkillUsageMode>();
  // 设置使用真实路径，扫描入口可能是链接。按固定顺序合并，工作流额外停用始终优先。
  for (const [mode, paths] of [
    ["auto", options.autoPaths],
    ["on-demand", options.onDemandPaths],
    ["manual", options.manualPaths],
    ["disabled", options.disabledPaths],
  ] as const) {
    if (!paths) continue;
    await Promise.all(
      Array.from(paths, async (path) => {
        const resolved = resolve(path);
        modes.set(resolved, mode);
        modes.set(await realpath(resolved).catch(() => resolved), mode);
      }),
    );
  }
  return modes;
}

async function lookupMode(modes: ReadonlyMap<string, SkillUsageMode>, path: string) {
  const resolved = resolve(path);
  const direct = modes.get(resolved);
  const canonical = modes.get(await realpath(resolved).catch(() => resolved));
  if (direct === "disabled" || canonical === "disabled") return "disabled";
  return canonical ?? direct;
}

async function readFirstBytes(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(Math.max(0, maxBytes));
    const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function throwIfAborted(options: SkillOperationOptions | undefined): void {
  if (options?.signal?.aborted) {
    throw new Error("Skill operation cancelled");
  }
}
