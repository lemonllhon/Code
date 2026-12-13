import type { ReactNode } from "react";
import { ChevronDown, Code2, Palette } from "lucide-react";
import { resolveTheme, THEME_OPTIONS, type Theme } from "@/styles/useTheme.js";
import { Button } from "@/components/ui/button.js";
import { Label } from "@/components/ui/label.js";
import { Switch } from "@/components/ui/switch.js";
import { ThemeSwatch } from "@/components/ui/ThemeSwatch.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import {
  getThemeOptionLabel,
  ThemePreviewCard,
  ThemeSelect,
} from "@/features/settings/shell/SettingsPageParts.js";
import { AppearanceGroup } from "./AppearanceGroup.js";
import { AppearanceFontSizeInput } from "./AppearanceFontSizeInput.js";
import { getCodePreviewTheme } from "@/features/preview/model/codePreviewPreferences.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { CodePreviewSettings } from "@/features/preview/model/codePreviewSettings.js";
import { THEME_MODES } from "@/features/settings/shell/settingsPageConfig.js";
import { MAX_UI_FONT_SIZE_PX, MIN_UI_FONT_SIZE_PX } from "@/styles/uiFontSize.js";

export function AppearanceSectionContent({
  codePreviewSettings,
  setCodePreviewSettings,
  theme,
  setTheme,
  uiFontSizePx,
  setUiFontSizePx,
  desktopSections,
}: {
  codePreviewSettings: CodePreviewSettings;
  setCodePreviewSettings: (settings: Partial<CodePreviewSettings>) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  uiFontSizePx: number;
  setUiFontSizePx: (fontSizePx: number) => void;
  desktopSections?: ReactNode;
}) {
  const { intl } = useLCodeIntl();
  const text = (key: string) => intl.formatMessage({ id: `settings.${key}` });
  const activeMode = resolveTheme(theme);
  return (
    <div className="min-w-0 space-y-5" data-testid="appearance-settings">
      <AppearanceGroup
        icon={<Palette />}
        title={text("appearance.interfaceTitle")}
        description={text("appearance.interfaceDescription")}
      >
        <div className="grid min-w-0 gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <div className="flex min-w-0 items-center gap-3">
            <span className="shrink-0 text-ui-sm text-foreground-subtle">{text("themeMode")}</span>
            <Select value={theme} onValueChange={(value) => setTheme(value as Theme)}>
              <SelectTrigger size="lg" aria-label={text("themeMode")} className="min-w-0 flex-1">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {THEME_MODES.map(({ mode }) => {
                  const option = THEME_OPTIONS.find((candidate) => candidate.id === mode);
                  return option ? (
                    <SelectItem key={mode} value={mode}>
                      <span className="flex items-center gap-2">
                        <ThemeSwatch option={option} />
                        {intl.formatMessage({ id: option.labelKey })}
                      </span>
                    </SelectItem>
                  ) : null;
                })}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-ui-sm text-foreground-subtle">{text("uiFontSize")}</span>
            <AppearanceFontSizeInput
              key={uiFontSizePx}
              min={MIN_UI_FONT_SIZE_PX}
              max={MAX_UI_FONT_SIZE_PX}
              value={uiFontSizePx}
              onChange={setUiFontSizePx}
              ariaLabel={text("uiFontSize")}
            />
          </div>
        </div>
      </AppearanceGroup>
      {desktopSections}
      <Collapsible>
        <AppearanceGroup
          icon={<Code2 />}
          title={text("appearance.codeTitle")}
          description={text("appearance.codeDescription")}
          actions={
            <CollapsibleTrigger asChild>
              <Button size="sm" variant="ghost" className="group">
                {text("previewSectionTitle")}
                <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
              </Button>
            </CollapsibleTrigger>
          }
        >
          <div className="grid min-w-0 gap-x-6 gap-y-3 sm:grid-cols-2">
            {(["light", "dark"] as const).map((mode) => (
              <div key={mode} className="flex min-w-0 items-center gap-3">
                <span className="shrink-0 text-ui-sm text-foreground-subtle">
                  {text(`${mode}Theme`)}
                </span>
                <div className="min-w-0 flex-1">
                  <ThemeSelect
                    ariaLabel={text(`${mode}Theme`)}
                    value={
                      mode === "light"
                        ? codePreviewSettings.lightTheme
                        : codePreviewSettings.darkTheme
                    }
                    onValueChange={(value) =>
                      setCodePreviewSettings(
                        mode === "light" ? { lightTheme: value } : { darkTheme: value },
                      )
                    }
                  />
                </div>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <div className="flex items-center gap-3">
              <span className="text-ui-sm text-foreground-subtle">{text("fontSize")}</span>
              <AppearanceFontSizeInput
                key={codePreviewSettings.fontSizePx}
                min={12}
                max={20}
                value={codePreviewSettings.fontSizePx}
                onChange={(fontSizePx) => setCodePreviewSettings({ fontSizePx })}
                ariaLabel={text("fontSize")}
              />
            </div>
            {(["showLineNumbers", "wrapLongLines"] as const).map((key) => (
              <Label key={key} className="flex items-center gap-2 font-normal">
                <Switch
                  checked={codePreviewSettings[key]}
                  onCheckedChange={(checked) => setCodePreviewSettings({ [key]: checked })}
                />
                {text(key)}
              </Label>
            ))}
          </div>
          <CollapsibleContent>
            <div className="grid gap-3 pt-3 sm:grid-cols-2">
              {(["light", "dark"] as const).map((mode) => (
                <ThemePreviewCard
                  key={mode}
                  mode={mode}
                  title={text(mode === "light" ? "previewLight" : "previewDark")}
                  themeName={getThemeOptionLabel(
                    mode === "light"
                      ? codePreviewSettings.lightTheme
                      : codePreviewSettings.darkTheme,
                  )}
                  theme={getCodePreviewTheme(mode, codePreviewSettings)}
                  isActive={activeMode === mode}
                  showLineNumbers={codePreviewSettings.showLineNumbers}
                  wrapLongLines={codePreviewSettings.wrapLongLines}
                  fontSizePx={codePreviewSettings.fontSizePx}
                />
              ))}
            </div>
          </CollapsibleContent>
        </AppearanceGroup>
      </Collapsible>
    </div>
  );
}
