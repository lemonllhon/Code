import {
  CoreErrorType,
  createCoreError,
  type SkillMetadata,
  type SkillPort,
} from "@lcode/contracts";

export interface ManualSkillReference {
  name: string;
  path?: string;
}

export interface ManualSkillPolicy {
  references: readonly ManualSkillReference[];
  catalog: readonly SkillMetadata[];
}

function matches(skill: SkillMetadata, name: string): boolean {
  return skill.name === name || skill.qualifiedName === name;
}

function permitted(skill: SkillMetadata, requestName: string, policy: ManualSkillPolicy): boolean {
  // 先核对编辑器绑定的目标。禁用、卸载或冲突裁决变化都不能把明确引用换成另一个同名技能。
  let pathBound = false;
  for (const ref of policy.references) {
    if (!ref.path || (!matches(skill, ref.name) && !ref.name.endsWith(":" + skill.name))) continue;
    pathBound = true;
    if (
      matches(skill, ref.name) &&
      ref.path.replaceAll("\\", "/") === skill.path.replaceAll("\\", "/")
    )
      return true;
  }
  if (pathBound) return false;
  if (skill.policy?.allowImplicitInvocation !== false || skill.policy.onDemand === true)
    return true;
  return policy.references.some((ref) => {
    if (ref.path !== undefined || !matches(skill, ref.name)) return false;
    if (requestName === ref.name || ref.name === skill.qualifiedName) return true;
    // 只有唯一匹配时才能把裸名改写成插件限定名，避免绕过同名裁决。
    return (
      policy.catalog.some((candidate) => candidate.path === skill.path) &&
      !policy.catalog.some(
        (candidate) => matches(candidate, ref.name) && candidate.path !== skill.path,
      )
    );
  });
}

function deny(): never {
  throw createCoreError(
    CoreErrorType.ToolExecutionFailed,
    "Skill unavailable. Manual-only skills and path-bound links require a matching explicit user reference in the current message.",
    { context: { toolName: "Skill" }, recoverable: true },
  );
}

export function restrictManualSkillPort(
  port: SkillPort | undefined,
  policy: ManualSkillPolicy | undefined,
): SkillPort | undefined {
  if (!port || !policy) return port;
  return {
    discoverSkills: (request, options) => port.discoverSkills(request, options),
    async loadSkill(request, options) {
      // 直接复用本轮已发现的元数据，拒绝已知不允许的请求时无需打开文件。
      let denied = false;
      for (const candidate of policy.catalog) {
        if (!matches(candidate, request.name)) continue;
        denied = !permitted(candidate, request.name, policy);
        if (!denied) break;
      }
      if (denied) deny();
      const loaded = await port.loadSkill(request, options);
      // 真实加载可能热读到不同的模式或同名路径，返回正文前按最终结果复核。
      if (!permitted(loaded.metadata, request.name, policy)) deny();
      return loaded;
    },
  };
}
