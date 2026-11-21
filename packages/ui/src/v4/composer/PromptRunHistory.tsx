import type { PromptRequestRecord } from "@lcode/shared";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

export function PromptRunHistory({ requests }: { requests: PromptRequestRecord[] }) {
  const { intl } = useLCodeIntl();
  return (
    <details className="min-w-0 text-ui-sm text-foreground-subtle">
      <summary>{intl.formatMessage({ id: "settings.prompts.requestHistory" })}</summary>
      <ul className="space-y-1 ps-4">
        {requests.map(({ instruction, providerId, modelId }, index) => (
          <li key={`${providerId}:${modelId}:${index}`} className="break-words">
            {instruction ? (
              <details>
                <summary>
                  {intl.formatMessage(
                    { id: "settings.prompts.history" },
                    {
                      title: instruction.promptTitle,
                      version: instruction.version,
                      provider: providerId,
                      model: modelId,
                    },
                  )}
                </summary>
                <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono">
                  {instruction.content}
                </pre>
              </details>
            ) : (
              <>
                {intl.formatMessage({ id: "settings.prompts.historyCleared" })} · {providerId} /{" "}
                {modelId}
              </>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
