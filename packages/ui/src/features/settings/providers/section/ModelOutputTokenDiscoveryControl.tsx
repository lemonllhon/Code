import { useEffect, useRef, useState } from "react";
import type { ModelConnectivityResult, ModelOutputTokenDiscovery } from "@lcode/shared";
import type { ModelConnectivityOptions } from "@/features/settings/providers/hooks/useModelProviders.js";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export type ModelOutputTokenLookup = (
  modelId: string,
  options?: ModelConnectivityOptions,
) => Promise<ModelConnectivityResult>;

const UNKNOWN: ModelOutputTokenDiscovery = { source: "unknown" };

export function ModelOutputTokenDiscoveryControl({
  modelId,
  value,
  autoApply,
  lookup,
  apply,
}: {
  modelId: string;
  value: string;
  autoApply: boolean;
  lookup: ModelOutputTokenLookup;
  apply: (value: string) => void;
}) {
  const { intl, locale } = useLCodeIntl();
  const formatTokens = (tokens: number) => tokens.toLocaleString(locale);
  const [result, setResult] = useState<ModelOutputTokenDiscovery | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [measured, setMeasured] = useState(false);
  const generation = useRef(0);
  const operation = useRef<{ id: string; lookup: ModelOutputTokenLookup } | null>(null);
  // 上层回调可能因失焦而变化，探测生命周期由当前模型及设置版本决定。
  const latestLookup = useRef(lookup);
  latestLookup.current = lookup;
  const current = useRef({ autoApply, value, apply });
  current.current = { autoApply, value, apply };
  useEffect(() => {
    const request = ++generation.current;
    const initial = current.current.value;
    const timer = setTimeout(async () => {
      try {
        const response = await latestLookup.current(modelId, {
          mode: "temporary",
          outputTokens: "catalog",
        });
        if (request !== generation.current) return;
        const observed = response.success ? (response.outputTokens ?? UNKNOWN) : UNKNOWN;
        setResult(observed);
        // 目录等待期间用户可能已输入预算，选择了手动模式或切到其他模型。
        if (
          observed.source === "catalog" &&
          current.current.autoApply &&
          current.current.value === initial
        )
          current.current.apply(String(observed.maxOutputTokens));
      } catch {
        if (request === generation.current) setResult(UNKNOWN);
      }
    }, 250);
    return () => {
      generation.current++;
      clearTimeout(timer);
      const activeOperation = operation.current;
      if (activeOperation) {
        operation.current = null;
        void activeOperation
          .lookup(modelId, {
            outputTokens: "cancel",
            outputTokenOperationId: activeOperation.id,
          })
          .catch(() => undefined);
      }
    };
  }, [modelId]);

  const measure = async () => {
    if (operation.current) return;
    const operationId = crypto.randomUUID();
    operation.current = { id: operationId, lookup };
    const request = ++generation.current;
    setMeasuring(true);
    setFailure(undefined);
    let observed: ModelOutputTokenDiscovery | undefined;
    try {
      const response = await lookup(modelId, {
        mode: "temporary",
        outputTokens: "measure",
        outputTokenOperationId: operationId,
      });
      if (generation.current !== request) return;
      if (response.success) observed = response.outputTokens;
      else setFailure(response.error.message);
    } catch {
      // 传输失败也属于无实测证据，保留已读的目录来源。
    } finally {
      if (generation.current === request) {
        operation.current = null;
        setResult((previous) => {
          if (observed?.source === "measured") return observed;
          return previous?.source === "catalog" ? previous : UNKNOWN;
        });
        setMeasuring(false);
        setMeasured(true);
      }
    }
  };
  const usable =
    result?.source === "catalog"
      ? result.maxOutputTokens
      : result?.source === "measured"
        ? result.acceptedThrough
        : undefined;
  let status: string;
  if (measuring)
    status = intl.formatMessage({ id: "settings.modelProvider.outputTokens.measuring" });
  else if (failure) status = failure;
  else if (!result)
    status = intl.formatMessage({ id: "settings.modelProvider.outputTokens.reading" });
  else if (result.source === "catalog")
    status = intl.formatMessage(
      {
        id: measured
          ? "settings.modelProvider.outputTokens.catalogUnverified"
          : "settings.modelProvider.outputTokens.catalog",
      },
      { max: formatTokens(result.maxOutputTokens) },
    );
  else if (result.source === "measured")
    status = intl.formatMessage(
      {
        id:
          result.rejectedAt === undefined
            ? "settings.modelProvider.outputTokens.accepted"
            : result.rejectedAt - result.acceptedThrough === 1
              ? "settings.modelProvider.outputTokens.maximum"
              : "settings.modelProvider.outputTokens.bracket",
      },
      {
        accepted: formatTokens(result.acceptedThrough),
        ...(result.rejectedAt === undefined ? {} : { rejected: formatTokens(result.rejectedAt) }),
      },
    );
  else
    status = intl.formatMessage({
      id: measured
        ? "settings.modelProvider.outputTokens.unverified"
        : "settings.modelProvider.outputTokens.unknown",
    });

  return (
    <div className="mt-2 flex min-w-0 flex-wrap items-center justify-between gap-2">
      <span role="status" className="text-ui-sm text-foreground-subtle">
        {status}
      </span>
      <div className="flex flex-wrap gap-1">
        {usable !== undefined && String(usable) !== value && !measuring && (
          <Button type="button" variant="outline" size="sm" onClick={() => apply(String(usable))}>
            {intl.formatMessage({ id: "settings.modelProvider.outputTokens.apply" })}
          </Button>
        )}
        {result && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={measuring}
            onClick={() => void measure()}
          >
            {intl.formatMessage({ id: "settings.modelProvider.outputTokens.measure" })}
          </Button>
        )}
      </div>
    </div>
  );
}
