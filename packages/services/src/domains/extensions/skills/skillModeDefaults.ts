import { isAbsolute, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  LCODE_NODE_REPL_HOST_PLUGIN_ID,
  LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  resolveSkillModeOverride,
  skillUsageModeSchema,
  type SkillSummary,
  type SkillUsageMode,
} from "@lcode/shared";
import {
  collectWorkspaceCliConfigPaths,
  discoverEnabledPluginsForWorkspace,
  getUserCliConfigPath,
  normalizeConfigFilePathKey,
  resolveInsidePluginRoot,
} from "#src/domains/extensions/plugins/pluginConfigDiscovery.js";
import {
  readConfigDocument,
  updateConfigDocument,
} from "#src/domains/extensions/remote-sync/configDocument.js";

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type SkillModeMap = Record<string, SkillUsageMode | undefined>;

const optionalMode = skillUsageModeSchema.optional();
const storedEntry = z.object({
  mode: optionalMode,
  enable: z.boolean().optional(),
  defaultMode: optionalMode,
});

function readSkillModeMapFromConfig(
  config: Record<string, unknown>,
  selectedKeys?: ReadonlySet<string>,
): SkillModeMap {
  const result: SkillModeMap = {};
  // 与 CLI 解析顺序一致，复数 skills 覆盖旧单数 skill，避免设置页和运行态产生两份事实。
  for (const source of [config.skill, config.skills]) {
    if (!isObjectRecord(source)) {
      if (selectedKeys && source !== undefined) throw new Error("skillModes.invalidConfig");
      continue;
    }
    for (const [path, value] of Object.entries(source)) {
      if (!isAbsolute(path)) continue;
      const key = normalizeConfigFilePathKey(path);
      // 列表读取容忍单条错误，但恢复时不能用回退值覆盖损坏配置或误报成功。
      if (selectedKeys) {
        if (!selectedKeys.has(key)) continue;
        const parsed = storedEntry.safeParse(value);
        if (!parsed.success) throw new Error("skillModes.invalidConfig");
        result[key] = resolveSkillModeOverride(parsed.data);
        continue;
      }
      if (!isObjectRecord(value)) continue;
      const parsedMode = optionalMode.safeParse(value.mode);
      if (!parsedMode.success) continue;
      result[key] = resolveSkillModeOverride({
        mode: parsedMode.data,
        enable: typeof value.enable === "boolean" ? value.enable : undefined,
      });
    }
  }
  return result;
}

async function projectModes(workspacePath: string, selectedKeys?: ReadonlySet<string>) {
  const map: SkillModeMap = {};
  for (const path of await collectWorkspaceCliConfigPaths(workspacePath)) {
    Object.assign(map, readSkillModeMapFromConfig(await readConfigDocument(path), selectedKeys));
  }
  return map;
}

export async function readSkillModeMap(workspacePath: string): Promise<SkillModeMap> {
  const user = readSkillModeMapFromConfig(await readConfigDocument(getUserCliConfigPath()));
  return workspacePath ? { ...user, ...(await projectModes(workspacePath)) } : user;
}

type Config = Record<string, unknown>;

function modeTable(value: unknown): Config {
  if (value === undefined) return {};
  if (!isObjectRecord(value)) throw new Error("skillModes.invalidConfig");
  return { ...value };
}

// 修复依据：旧版替换整条路径记录会丢失审核基准。统一合并旧键、盘符及斜杠别名，只改模式字段。
function editModes(
  current: Config,
  paths: string[],
  edit: (
    path: string,
    storedDefault?: SkillUsageMode,
  ) => { mode?: SkillUsageMode; defaultMode?: SkillUsageMode },
) {
  const legacy = modeTable(current.skill);
  const skills = modeTable(current.skills);
  const existing = new Map<string, Config>(
    paths.map((path) => [normalizeConfigFilePathKey(path), {}]),
  );
  const preserveEmptyLegacy = Object.keys(legacy).length === 0;
  const preserveEmptySkills = Object.keys(skills).length === 0;
  for (const table of [legacy, skills]) {
    for (const [path, value] of Object.entries(table)) {
      const key = normalizeConfigFilePathKey(path);
      const record = existing.get(key);
      if (!record) continue;
      if (!isObjectRecord(value)) throw new Error("skillModes.invalidConfig");
      existing.set(key, { ...record, ...value });
      delete table[path];
    }
  }
  for (const path of paths) {
    const previous = existing.get(normalizeConfigFilePathKey(path))!;
    const { mode, defaultMode } = edit(path, optionalMode.parse(previous.defaultMode));
    delete previous.enable;
    delete previous.mode;
    delete previous.defaultMode;
    if (mode !== undefined) previous.mode = mode;
    if (defaultMode !== undefined) previous.defaultMode = defaultMode;
    if (Object.keys(previous).length) skills[path.replaceAll("\\", "/")] = previous;
  }
  const next = { ...current };
  if (Object.keys(legacy).length) next.skill = legacy;
  else if (!preserveEmptyLegacy) delete next.skill;
  if (Object.keys(skills).length) next.skills = skills;
  else if (!preserveEmptySkills) delete next.skills;
  return isDeepStrictEqual(current, next) ? undefined : next;
}

export async function writeSkillMode(path: string, mode: SkillUsageMode | undefined) {
  // 显式 auto 也要保留，删除安装项时才连同基准清理。
  await updateConfigDocument(getUserCliConfigPath(), (current) =>
    editModes(current, [path], (_, defaultMode) =>
      mode === undefined ? {} : { mode, defaultMode },
    ),
  );
}

const expectedSkill = z.strictObject({ skillId: z.string().min(1), mode: skillUsageModeSchema });
export const resetRequest = z.strictObject({
  workspacePath: z.string().refine(isAbsolute),
  workspaceIdentity: z.string().optional(),
  scope: z.enum(["user", "workspace"]),
  skills: z.array(expectedSkill).min(1),
});
export const reviewRequest = resetRequest.omit({ scope: true }).extend({
  skills: z.array(expectedSkill.extend({ defaultMode: skillUsageModeSchema })).min(1),
});
export type ReviewedSkillModes = z.infer<typeof reviewRequest>;

export async function restoreSkillDefaults(
  request: z.infer<typeof resetRequest> | ReviewedSkillModes,
  skills: SkillSummary[],
) {
  const scope = "scope" in request ? request.scope : undefined;
  const byId = new Map(skills.map((skill) => [skill.id, skill]));
  const userPlugins = scope === "user" ? await discoverEnabledPluginsForWorkspace() : [];
  const selected = new Map<
    string,
    { skill: SkillSummary; mode: SkillUsageMode; reviewed?: SkillUsageMode }
  >();
  for (const entry of request.skills) {
    const skill = byId.get(entry.skillId);
    if (!skill || selected.has(skill.path)) throw new Error("skillModes.stale");
    if (skill.scope === "plugin") {
      if (skill.pluginId === LCODE_NODE_REPL_HOST_PLUGIN_ID) throw new Error("skillModes.scope");
      if (
        scope === "user" &&
        !userPlugins.some(
          (plugin) =>
            plugin.pluginId === skill.pluginId &&
            resolveInsidePluginRoot(
              plugin.rootPath,
              relative(plugin.rootPath, skill.sourcePath ?? skill.path),
            ) !== null,
        )
      )
        throw new Error("skillModes.scope");
    } else if (scope && skill.scope !== scope) throw new Error("skillModes.scope");
    selected.set(skill.path, {
      skill,
      mode: entry.mode,
      reviewed: "defaultMode" in entry ? entry.defaultMode : undefined,
    });
  }

  let changed = 0;
  await updateConfigDocument(getUserCliConfigPath(), async (current) => {
    const paths = [...selected.keys()];
    const keys = new Set(paths.map(normalizeConfigFilePathKey));
    const project = await projectModes(request.workspacePath, keys);
    const effective = { ...readSkillModeMapFromConfig(current, keys), ...project };
    return editModes(current, paths, (path, stored) => {
      const { skill, mode, reviewed } = selected.get(path)!;
      const key = normalizeConfigFilePathKey(path);
      const declared = skill.mode ?? "auto";
      if ((effective[key] ?? declared) !== mode) throw new Error("skillModes.stale");
      const official =
        skill.scope === "plugin" &&
        skill.pluginId?.endsWith("@" + LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID);
      if (official && reviewed !== undefined && reviewed !== declared)
        throw new Error("skillModes.declaration");
      const target = official ? declared : (reviewed ?? stored ?? declared);
      // 读取时项目中的空路径记录也会覆盖个人设置，须按文件声明判断实际恢复结果。
      if (Object.hasOwn(project, key) && (project[key] ?? declared) !== target)
        throw new Error("skillModes.projectOverride");
      if (mode !== target) changed++;
      return target === declared ? {} : { mode: target, defaultMode: target };
    });
  });
  return { changed };
}
