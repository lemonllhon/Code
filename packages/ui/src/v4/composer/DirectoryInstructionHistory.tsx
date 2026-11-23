import type { AppliedDirectoryInstruction } from "@lcode/shared";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

export function DirectoryInstructionHistory({
  sources,
}: {
  sources: AppliedDirectoryInstruction[];
}) {
  const { intl } = useLCodeIntl();
  return (
    <details className="min-w-0 text-ui-sm text-foreground-subtle">
      <summary className="cursor-pointer">
        {intl.formatMessage({ id: "settings.prompts.appliedDirectoryRules" })}
      </summary>
      <ul className="mt-2 space-y-2">
        {sources.map((source, index) => (
          <li key={index} className="wrap-anywhere">
            {source.label && <span className="me-2 text-foreground">{source.label}</span>}
            <span className="font-mono">{source.path ?? source.directory}</span>
            <span className="ms-2">
              {intl.formatMessage({ id: `settings.prompts.ruleStatus.${source.status}` })}
            </span>
            {source.revision && (
              <code className="ms-2" title={source.revision}>
                {source.revision.slice(0, 12)}
              </code>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
