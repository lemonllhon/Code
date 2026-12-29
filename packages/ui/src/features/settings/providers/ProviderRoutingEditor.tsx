import { useEffect, useId, useState } from "react";
import { CircleHelp } from "lucide-react";
import type { ProviderRoutingPolicy, RoutingStrategy } from "@lcode/shared";
import { useOptionalServices } from "@/shared/hooks/useServices.js";
import { useProviderRouting } from "@/features/settings/providers/hooks/useProviderRouting.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Label } from "@/components/ui/label.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";

const STRATEGIES = [
  "reliable-first",
  "primary-backup",
  "share-rotation",
  "headroom-balance",
  "expiry-first",
] as const;
type Selection = (typeof STRATEGIES)[number];
type Target = { providerId?: string; channelId?: string; embedded?: boolean };

export function ProviderRoutingEditor(target: Target) {
  const services = useOptionalServices();
  return services?.providerSettingsService?.setProviderRouting ? (
    <ConnectedRoutingEditor {...target} />
  ) : null;
}

function ConnectedRoutingEditor({ providerId, channelId, embedded = false }: Target) {
  const source = useProviderRouting();
  if (source.state.status !== "ready") return null;
  const view = source.state.view;
  const provider = view.providers.find((item) =>
    providerId
      ? item.providerId === providerId
      : item.effectiveConfig.access?.type === "oauth-account" &&
        item.effectiveConfig.access.channelId === channelId,
  );
  if (!provider) return null;
  return (
    <RoutingFields
      key={`${provider.providerId}:${JSON.stringify(provider.effectiveConfig.routing ?? null)}`}
      policy={provider.effectiveConfig.routing}
      revision={view.revision}
      embedded={embedded}
      onSave={(revision, policy) => source.save(provider.providerId, revision, policy)}
    />
  );
}

function RoutingFields({
  policy,
  revision,
  embedded,
  onSave,
}: {
  policy?: ProviderRoutingPolicy | null;
  revision: number;
  embedded: boolean;
  onSave: (revision: number, policy: ProviderRoutingPolicy | null) => Promise<number>;
}) {
  const { intl } = useLCodeIntl();
  const message = (key: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `settings.routing.${key}` }, values);
  const id = useId();
  const savedStrategy: Selection = policy?.strategy ?? "reliable-first";
  const [strategy, setStrategy] = useState<Selection>(savedStrategy);
  const [baseRevision, setBaseRevision] = useState(revision);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const dirty = strategy !== savedStrategy;
  useEffect(() => {
    // 原因：同页保存供应商代理等相邻配置会推进 view.revision，但 routing 对象未变时组件不会重建，
    // 导致 baseRevision 停留在旧版本并在保存连接调度时误报冲突。
    // 修复依据：仅在调度草稿未修改且未提交时同步最新 revision；已有未保存改动时保留旧基线以维持外部冲突保护（SRS-05）。
    if (!busy && !dirty) {
      setBaseRevision(revision);
      setError(false);
    }
  }, [busy, dirty, revision]);
  const save = async () => {
    if (!dirty || busy) return;
    setBusy(true);
    setError(false);
    try {
      // 新规则只保存策略，旧隐藏参数不再从表单透传。
      const committedRevision = await onSave(baseRevision, {
        version: 1,
        strategy: strategy as RoutingStrategy,
      });
      setBaseRevision(committedRevision);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      data-testid="provider-routing-editor"
      className={cn(
        "min-w-0 space-y-2.5 text-ui-base",
        !embedded && "rounded-xl border border-border/85 bg-surface/25 px-3.5 py-3",
      )}
      aria-labelledby={`${id}-title`}
    >
      {/* 原因：此前连接调度套用独立折叠按钮且帮助图标隔开下拉与保存，与左侧代理表单风格割裂；
          未改动时保存按钮仍保持主色也容易误导。统一为标签 + 问号帮助 + 下拉 + 未改动禁用的保存按钮。 */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-2">
        <div className="flex shrink-0 items-center gap-1.5">
          <Label
            id={`${id}-title`}
            htmlFor={`${id}-strategy`}
            className="shrink-0 text-ui-sm font-medium text-foreground"
          >
            {message("title")}
          </Label>
          <RoutingHelp
            key={strategy}
            strategy={strategy}
            label={message("help", { strategy: message(strategy) })}
            description={message(`${strategy}.description`)}
          />
        </div>
        <Select
          value={strategy}
          onValueChange={(value) => setStrategy(value as Selection)}
          disabled={busy}
        >
          <SelectTrigger
            id={`${id}-strategy`}
            data-testid="routing-strategy"
            className="w-full sm:w-44"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STRATEGIES.map((value) => (
              <SelectItem key={value} value={value} data-testid={`routing-option-${value}`}>
                {message(value)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          type="button"
          data-testid="routing-save"
          size="sm"
          onClick={() => void save()}
          disabled={busy || !dirty}
        >
          {message(busy ? "saving" : "save")}
        </Button>
      </div>
      {error && (
        <SettingsNotice
          tone="destructive"
          surface="inset"
          role="alert"
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setBaseRevision(revision);
                setStrategy(policy?.strategy ?? "reliable-first");
                setError(false);
              }}
            >
              {message("reload")}
            </Button>
          }
        >
          {message("error")}
        </SettingsNotice>
      )}
    </section>
  );
}

function RoutingHelp({
  strategy,
  label,
  description,
}: {
  strategy: Selection;
  label: string;
  description: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          data-testid="routing-help"
          aria-label={label}
          className="text-foreground-subtle"
          onPointerEnter={(event) => {
            if (event.pointerType === "mouse") setOpen(true);
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse") setOpen(false);
          }}
          onFocus={() => setOpen(true)}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setOpen(true);
          }}
        >
          <CircleHelp className="size-4" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        role="tooltip"
        data-testid="routing-help-content"
        data-strategy={strategy}
        align="start"
        collisionPadding={12}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        className="w-80 max-w-[calc(100vw-1.5rem)] p-3 text-ui-sm leading-relaxed"
      >
        {description}
      </PopoverContent>
    </Popover>
  );
}
