import { replacePinned } from "./vendor-source-patch.mjs";
import { patchMiniMaxCheckin } from "./vendor-minimax-checkin-patch.mjs";
import { patchCurrentProvider } from "./vendor-current-provider-patch.mjs";
import { patchMiMoQuotaBillingPath } from "./vendor-quota-semantics-patch.mjs";
import { patchOctoberProvider } from "./vendor-oauth-20261030-patch.mjs";
import { patchNovemberProvider } from "./vendor-november-patch.mjs";
import { patchZenWorkspace } from "./vendor-zen-workspace-patch.mjs";

/** 固定源码先验证哈希；新版已吸收的 schema/images/prompt 修复不再注入旧分支。 */
export function applyProviderCompatibility(path, source) {
  source = source.replaceAll("\r\n", "\n");
  source = patchNovemberProvider(path, source);
  source = patchZenWorkspace(path, source);
  if (path === "minimax/index.mjs") return patchMiniMaxCheckin(source);
  if (path === "mimo/index.mjs") return patchMiMoQuotaBillingPath(source);
  const october = patchOctoberProvider(path, source);
  if (october !== undefined) return october;
  const current = patchCurrentProvider(path, source);
  if (current !== undefined) return current;
  if (path !== "zen-free/tool-response.mjs") return source;
  // Zen Free 的工具重命名已升级；空 function 分片和 ID 占位仍需保留已有修复。
  source = replacePinned(
    source,
    'if (key === "name" || key === "arguments") {',
    'if (key === "name" || key === "arguments") {\n      if (value == null) continue;',
  );
  return replacePinned(
    source,
    "          if (fragment.function != null) appendFunction(value.function, fragment.function);",
    '          if (fragment.id == null || fragment.id === "") {\n            if (previous.id !== undefined) value.id = previous.id;\n            else delete value.id;\n          } else if (typeof fragment.id !== "string") throw new GuardError("Invalid upstream tool ID");\n          if (fragment.function != null) appendFunction(value.function, fragment.function);',
  );
}
