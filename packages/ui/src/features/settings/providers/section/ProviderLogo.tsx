import type { ProviderConfigObject } from "@lcode/provider";
import { PlugIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "@/shared/lib/utils.js";
import { useLCodeStoreWithDefault } from "@/shared/store/StoreProvider.js";
import { resolveTheme } from "@/styles/useTheme.js";
import alibabaModelStudioLogo from "@/shared/assets/provider-icons/model-provider-alibaba-cloud.png";
import anthropicLogo from "@/shared/assets/provider-icons/model-provider-anthropic.png";
import bigModelLogo from "@/shared/assets/provider-icons/logo-bigmodel.svg";
import deepSeekLogo from "@/shared/assets/provider-icons/model-provider-deepseek.png";
import miniMaxLogo from "@/shared/assets/provider-icons/model-provider-minimax.png";
import moonshotKimiLogo from "@/shared/assets/provider-icons/model-provider-moonshot-kimi.png";
import openAiLogo from "@/shared/assets/provider-icons/model-provider-openai.png";
import xAiLogo from "@/shared/assets/provider-icons/model-provider-xai.png";
import xiaomiMimoLogo from "@/shared/assets/provider-icons/model-provider-xiaomi-mimo.png";
import startPlanLogo from "@/shared/assets/provider-icons/model-provider-start-plan.png";
import zaiLogo from "@/shared/assets/provider-icons/model-provider-zai-app.png";
import openrouterLight from "@/shared/assets/provider-icons/model-provider-openrouter-light.svg";
import openrouterDark from "@/shared/assets/provider-icons/model-provider-openrouter-dark.svg";
import opencodeLight from "@/shared/assets/provider-icons/model-provider-opencode-light.svg";
import opencodeDark from "@/shared/assets/provider-icons/model-provider-opencode-dark.svg";
import copilotLogo from "@/shared/assets/provider-icons/model-provider-copilot.svg";
import geminiCliLogo from "@/shared/assets/provider-icons/model-provider-gemini-cli.svg";
import antigravityLogo from "@/shared/assets/provider-icons/model-provider-antigravity.svg";
import clineLogo from "@/shared/assets/provider-icons/model-provider-cline.svg";
import commandCodeLogo from "@/shared/assets/provider-icons/model-provider-commandcode.svg";
import cursorLogo from "@/shared/assets/provider-icons/model-provider-cursor.svg";
import devinLogo from "@/shared/assets/provider-icons/model-provider-devin.svg";
import factoryLogo from "@/shared/assets/provider-icons/model-provider-factory.svg";
import kiroLogo from "@/shared/assets/provider-icons/model-provider-kiro.svg";
import qoderLogo from "@/shared/assets/provider-icons/model-provider-qoder.svg";
import traeLogo from "@/shared/assets/provider-icons/model-provider-trae.svg";
import workBuddyLogo from "@/shared/assets/provider-icons/model-provider-workbuddy.svg";
import zedLogo from "@/shared/assets/provider-icons/model-provider-zed.svg";
import baiduLogo from "@/shared/assets/provider-icons/model-provider-baidu.svg";
import awsLogo from "@/shared/assets/provider-icons/model-provider-aws.svg";

type ProviderLogoRef = NonNullable<ProviderConfigObject["logo"]>;

interface BuiltinProviderLogoAsset {
  readonly light: string;
  readonly dark?: string;
  readonly monochrome?: boolean;
}

// 这里只负责把 Config 中的资源 key 解析为打包素材；禁止加入 Provider ID、名称或排序逻辑。
const BUILTIN_PROVIDER_LOGO_ASSETS: Readonly<Record<string, BuiltinProviderLogoAsset>> = {
  // 用户指定 Dock 应用图标；同名旧 SVG 带灰色描边，不能当作同一素材复用。
  zai: { light: zaiLogo },
  bigmodel: { light: bigModelLogo },
  "start-plan": { light: startPlanLogo },
  "moonshot-kimi": { light: moonshotKimiLogo },
  minimax: { light: miniMaxLogo },
  deepseek: { light: deepSeekLogo },
  "alibaba-model-studio": { light: alibabaModelStudioLogo },
  "xiaomi-mimo": { light: xiaomiMimoLogo },
  openai: { light: openAiLogo },
  anthropic: { light: anthropicLogo },
  xai: { light: xAiLogo },
  openrouter: { light: openrouterLight, dark: openrouterDark },
  opencode: { light: opencodeLight, dark: opencodeDark },
  copilot: { light: copilotLogo, monochrome: true },
  "gemini-cli": { light: geminiCliLogo },
  antigravity: { light: antigravityLogo },
  cline: { light: clineLogo, monochrome: true },
  commandcode: { light: commandCodeLogo, monochrome: true },
  cursor: { light: cursorLogo, monochrome: true },
  devin: { light: devinLogo, monochrome: true },
  factory: { light: factoryLogo, monochrome: true },
  kiro: { light: kiroLogo },
  qoder: { light: qoderLogo, monochrome: true },
  trae: { light: traeLogo, monochrome: true },
  workbuddy: { light: workBuddyLogo },
  zed: { light: zedLogo, monochrome: true },
  baidu: { light: baiduLogo },
  aws: { light: awsLogo, monochrome: true },
};

// OAuth 账号创建的供应商可能没有配置 logo。添加页和已配置供应商共同使用渠道标识。
const oauthLogoKeys: Readonly<Record<string, string>> = {
  bigmodel: "bigmodel",
  zai: "zai",
  codex: "openai",
  "plugin-lemon-codex": "openai",
  "chatgpt-api": "openai",
  claude: "anthropic",
  grok: "xai",
  "minimax-code": "minimax",
  "minimax-code-global": "minimax",
  "mimo-app": "xiaomi-mimo",
  copilot: "copilot",
  gemini: "gemini-cli",
  "antigravity-cli": "antigravity",
  cline: "cline",
  "commandcode-plan": "commandcode",
  cursor: "cursor",
  devin: "devin",
  dumate: "baidu",
  "aws-quick": "aws",
  factory: "factory",
  kiro: "kiro",
  qoder: "qoder",
  "qoder-cn": "qoder",
  "qoder-team": "qoder",
  "trae-cn": "trae",
  "trae-global": "trae",
  workbuddy: "workbuddy",
  "workbuddy-ai": "workbuddy",
  zed: "zed",
};

export function ProviderLogo({
  logo,
  channelId,
  fallbackName,
  className,
}: {
  logo?: ProviderLogoRef | null;
  channelId?: string;
  fallbackName?: string;
  className?: string;
}) {
  const theme = useLCodeStoreWithDefault((state) => state.theme, "zai-dark");
  const key =
    logo?.type === "builtin" && Object.hasOwn(BUILTIN_PROVIDER_LOGO_ASSETS, logo.key)
      ? logo.key
      : channelId && Object.hasOwn(oauthLogoKeys, channelId)
        ? oauthLogoKeys[channelId]
        : undefined;
  const asset = key ? BUILTIN_PROVIDER_LOGO_ASSETS[key] : undefined;
  const src = resolveTheme(theme) === "dark" ? (asset?.dark ?? asset?.light) : asset?.light;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!src || failedSrc === src) {
    return channelId && fallbackName ? (
      <span
        className={cn(
          "flex shrink-0 items-center justify-center rounded-md bg-hover text-ui-sm font-semibold text-foreground-subtle",
          className,
        )}
        aria-hidden="true"
      >
        {fallbackName.slice(0, 2).toUpperCase()}
      </span>
    ) : (
      <PlugIcon className={cn("shrink-0", className)} aria-hidden="true" />
    );
  }
  // SVG作为img不会继承页面的currentColor；用原始素材的alpha作mask，深浅主题都沿用前景色。
  if (asset?.monochrome) {
    const maskImage = `url(${JSON.stringify(src)})`;
    return (
      <span
        data-provider-logo={key}
        aria-hidden="true"
        className={cn("shrink-0 bg-current", className)}
        style={{
          maskImage,
          WebkitMaskImage: maskImage,
          maskSize: "contain",
          WebkitMaskSize: "contain",
          maskRepeat: "no-repeat",
          WebkitMaskRepeat: "no-repeat",
          maskPosition: "center",
          WebkitMaskPosition: "center",
        }}
      />
    );
  }
  return (
    <img
      data-provider-logo={key}
      src={src}
      alt=""
      aria-hidden="true"
      className={cn("shrink-0 object-contain", className)}
      onError={() => setFailedSrc(src)}
    />
  );
}
