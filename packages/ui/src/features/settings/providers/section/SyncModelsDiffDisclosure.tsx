import { useMemo, useState } from "react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { computeModelCatalogDiff } from "./syncModelOperations.js";

export function SyncModelsDiffDisclosure({
  catalogIds,
  configuredIds,
}: {
  catalogIds: readonly string[];
  configuredIds: readonly string[];
}) {
  const { intl } = useLCodeIntl();
  const [showRemoved, setShowRemoved] = useState(false);
  const diff = useMemo(
    () => computeModelCatalogDiff({ catalogIds, configuredIds }),
    [catalogIds, configuredIds],
  );
  if (catalogIds.length === 0) return null;

  return (
    <div
      data-testid="sync-models-catalog-diff"
      className="space-y-1.5 rounded-lg border border-border/70 bg-surface/50 px-3 py-2 text-ui-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md bg-success/10 px-2 py-0.5 font-medium text-success">
          {intl.formatMessage(
            { id: "settings.modelProvider.catalogDiffAdded" },
            { count: diff.added.length },
          )}
        </span>
        {diff.removed.length > 0 ? (
          <span className="rounded-md bg-warning/15 px-2 py-0.5 font-medium text-warning">
            {intl.formatMessage(
              { id: "settings.modelProvider.catalogDiffRemoved" },
              { count: diff.removed.length },
            )}
          </span>
        ) : null}
        <span className="text-foreground-subtle">
          {intl.formatMessage(
            { id: "settings.modelProvider.catalogDiffUnchanged" },
            { count: diff.unchanged.length },
          )}
        </span>
        {diff.removed.length > 0 ? (
          <button
            type="button"
            onClick={() => setShowRemoved((prev) => !prev)}
            className="ml-auto text-ui-xs text-foreground-subtle underline hover:text-foreground"
          >
            {intl.formatMessage({
              id: showRemoved
                ? "settings.modelProvider.catalogDiffHideRemoved"
                : "settings.modelProvider.catalogDiffShowRemoved",
            })}
          </button>
        ) : null}
      </div>
      {showRemoved && diff.removed.length > 0 ? (
        <ul className="max-h-24 space-y-0.5 overflow-y-auto border-t border-border/50 pt-1.5 font-mono text-ui-xs text-foreground-subtle">
          {diff.removed.map((id) => (
            <li key={id} className="truncate">
              - {id}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
