import { useId } from "react";
import { ScanText } from "lucide-react";
import {
  PPOCR_MIRROR_BASE_URL,
  PPOCR_MODEL_LICENSE,
  PPOCR_MODEL_NAME,
  PPOCR_PRIMARY_BASE_URL,
  PPOCR_TOTAL_BYTES,
  type EffectiveProviderExecutionPolicy,
} from "@lcode/shared";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";

type OcrEngineMode = NonNullable<EffectiveProviderExecutionPolicy["privacy"]["ocrEngine"]>;

/**
 * 仅在全局策略页且媒体外发设为「本地 OCR 涂黑脱敏」时展示的 OCR 引擎管理卡片；
 * 供应商覆盖页复用全局 OCR 引擎，避免重复配置与复杂度扩散。
 */
export function ProviderOcrEngineCard({
  ocrEngine,
  ocrMirrorUrl,
  disabled,
  onEngineChange,
  onMirrorChange,
}: {
  ocrEngine: OcrEngineMode;
  ocrMirrorUrl: string;
  disabled: boolean;
  onEngineChange: (engine: OcrEngineMode) => void;
  onMirrorChange: (mirrorUrl: string) => void;
}) {
  const m = useProviderManagementCopy();
  const { intl } = useLCodeIntl();
  const mirrorInputId = useId();
  const sizeMb = (PPOCR_TOTAL_BYTES / (1024 * 1024)).toFixed(1);

  return (
    <div
      className="min-w-0 space-y-3 rounded-xl border border-border/85 bg-card p-4"
      data-testid="provider-ocr-engine-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <ScanText className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
          <h4 className="text-ui-sm font-medium text-foreground">{m("ocrEngineCardTitle")}</h4>
        </div>
        <SettingsStatusBadge tone="neutral" shape="pill">
          {PPOCR_MODEL_LICENSE} · {sizeMb} MB
        </SettingsStatusBadge>
      </div>
      <p className="text-ui-xs text-foreground-subtle">{m("ocrEngineCardDesc")}</p>
      <div className="divide-y divide-border/60 border-t border-border/60 pt-2">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5 first:pt-0">
          <span className="text-ui-sm font-medium text-foreground">{m("ocrEngineMode")}</span>
          <div className="min-w-0 max-w-full">
            <Select
              value={ocrEngine}
              disabled={disabled}
              onValueChange={(v) => onEngineChange(v as OcrEngineMode)}
            >
              <SelectTrigger aria-label={m("ocrEngineMode")} className="w-full sm:w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">{m("ocrEngineAuto")}</SelectItem>
                <SelectItem value="system">{m("ocrEngineSystem")}</SelectItem>
                <SelectItem value="ppocr">{m("ocrEnginePpocr")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="space-y-1.5 pt-2.5">
          <Label htmlFor={mirrorInputId} className="text-ui-sm font-medium text-foreground">
            {m("ocrMirrorLabel")}
          </Label>
          <Input
            id={mirrorInputId}
            type="url"
            value={ocrMirrorUrl}
            disabled={disabled}
            placeholder={m("ocrMirrorPlaceholder")}
            onChange={(e) => onMirrorChange(e.target.value)}
            className="font-mono text-ui-xs"
          />
          <p className="text-ui-xs text-foreground-subtle">{m("ocrMirrorHelp")}</p>
        </div>
      </div>
      <p className="border-t border-border/60 pt-2.5 text-ui-xs text-foreground-subtle">
        {intl.formatMessage(
          { id: "settings.providerManagement.ocrModelPinInfo" },
          {
            name: PPOCR_MODEL_NAME,
            license: PPOCR_MODEL_LICENSE,
            sizeMb,
            primary: new URL(PPOCR_PRIMARY_BASE_URL).host,
            mirror: new URL(PPOCR_MIRROR_BASE_URL).host,
          },
        )}
      </p>
    </div>
  );
}
