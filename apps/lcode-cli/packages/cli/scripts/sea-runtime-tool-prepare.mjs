import { join } from "node:path";
import { buildLCodeExecd } from "../../../../../scripts/build-lcode-execd.mjs";
import { buildLCodeLemonSeal } from "../../../../../scripts/build-lcode-lemon-seal.mjs";
import { prepareNativeSearchTools } from "../../../../../scripts/prepare-native-search-tools.mjs";
import { resolveNativeSearchReleasePlan } from "../../../../../scripts/native-search-tools-config.mjs";
import { targetParts } from "./sea-targets.mjs";

const resolveSeaRuntimeToolPreparationPlan = ({ root, target }) => {
  const { arch, releasePlatform } = targetParts(target);
  const platform = releasePlatform === "win" ? "win32" : releasePlatform;
  const platformKey = `${platform}-${arch}`;
  const outputDir = join(root, "packages/desktop/bundled-tools", platformKey);
  const releasePlan = resolveNativeSearchReleasePlan({ platform, arch });

  return {
    arch,
    enabled: releasePlan.enabled,
    outputDir,
    platform,
    platformKey,
  };
};

export const prepareSeaRuntimeToolAssets = async ({ root, target, prebuiltPlan }) => {
  const plan = resolveSeaRuntimeToolPreparationPlan({ root, target });

  if (plan.enabled) {
    await prepareNativeSearchTools({
      platform: plan.platform,
      arch: plan.arch,
      outputDir: plan.outputDir,
      dependenciesDir: join(root, "apps/lcode-cli/dependencies/native-search"),
      prebuiltPlan,
    });
  }

  await buildLCodeExecd({
    repoRoot: root,
    platform: plan.platform,
    arch: plan.arch,
    outputDir: plan.outputDir,
    optional: true,
  });

  await buildLCodeLemonSeal({
    repoRoot: root,
    platform: plan.platform,
    arch: plan.arch,
    outputDir: plan.outputDir,
    optional: true,
  });
};
