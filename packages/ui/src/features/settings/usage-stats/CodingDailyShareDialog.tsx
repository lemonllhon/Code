import { Download, ShieldCheck } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AppUsageSnapshot } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  buildSafeCodingDailyCardData,
  renderCodingDailyCardToContext,
  type CodingDailyShareTheme,
} from "./codingDailyShareCard.js";

export function CodingDailyShareDialog({
  open,
  onOpenChange,
  snapshot,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snapshot: AppUsageSnapshot | null;
}) {
  const { intl } = useLCodeIntl();
  const [theme, setTheme] = useState<CodingDailyShareTheme>("daily");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const safeData = useMemo(
    () => (snapshot ? buildSafeCodingDailyCardData(snapshot) : null),
    [snapshot],
  );

  useEffect(() => {
    if (!open || !safeData || !canvasRef.current) return;
    const ctx = canvasRef.current.getContext("2d");
    if (!ctx) return;
    renderCodingDailyCardToContext(ctx, safeData, theme, 640, 820);
  }, [open, safeData, theme]);

  const handleDownload = () => {
    if (!canvasRef.current || !safeData) return;
    const dataUrl = canvasRef.current.toDataURL("image/png");
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = `lcode-coding-${theme}-${safeData.generatedDate}.png`;
    link.click();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{intl.formatMessage({ id: "settings.usage.shareCardTitle" })}</DialogTitle>
          <DialogDescription>
            {intl.formatMessage({ id: "settings.usage.shareCardDescription" })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {(["daily", "receipt"] as const).map((style) => (
              <Button
                key={style}
                type="button"
                size="sm"
                variant={theme === style ? "secondary" : "outline"}
                onClick={() => setTheme(style)}
              >
                {intl.formatMessage({
                  id:
                    style === "daily"
                      ? "settings.usage.shareCardStyleDaily"
                      : "settings.usage.shareCardStyleReceipt",
                })}
              </Button>
            ))}
          </div>
          <span className="inline-flex items-center gap-1 text-ui-xs text-success">
            <ShieldCheck className="size-3.5" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.usage.shareCardPrivacyBadge" })}
          </span>
        </div>

        <div className="flex justify-center rounded-xl border border-border bg-surface/40 p-3">
          <canvas
            ref={canvasRef}
            width={640}
            height={820}
            data-testid="coding-daily-share-canvas"
            className="max-h-[420px] w-auto rounded-lg shadow-sm"
          />
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {intl.formatMessage({ id: "common.close" })}
          </Button>
          <Button type="button" disabled={!safeData} onClick={handleDownload}>
            <Download className="size-3.5" aria-hidden="true" />
            {intl.formatMessage({ id: "settings.usage.shareCardDownload" })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
