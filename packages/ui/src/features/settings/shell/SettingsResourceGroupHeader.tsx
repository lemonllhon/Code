import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { SettingsResourceGroupHeader as CanonicalSettingsResourceGroupHeader } from "./SettingsResourceGroup.js";

interface SettingsResourceGroupHeaderProps {
  count: number;
  hint?: string;
  title: string;
}

/** 兼容入口：统一委托至规范的 SettingsResourceGroupHeader 视觉语言，避免分组标题分裂。 */
export function SettingsResourceGroupHeader({
  count,
  hint,
  title,
}: SettingsResourceGroupHeaderProps) {
  const { intl } = useLCodeIntl();
  const itemCountLabel = intl.formatMessage(
    {
      id: count === 1 ? "settings.resourceGroup.item.one" : "settings.resourceGroup.item.other",
    },
    { count: String(count) },
  );

  return (
    <CanonicalSettingsResourceGroupHeader
      title={title}
      count={count}
      hint={hint ? `${itemCountLabel} · ${hint}` : undefined}
    />
  );
}
