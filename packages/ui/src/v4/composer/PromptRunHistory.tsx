import {
  promptInstructionMatchesModel,
  type PromptRequestRecord,
  type PromptRunInstruction,
} from "@lcode/shared";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

function matchesSubmittedPrompt(submitted: PromptRunInstruction, request: PromptRequestRecord) {
  return (
    request.instruction?.promptId === submitted.promptId &&
    request.instruction.version === submitted.version &&
    request.instruction.content === submitted.content &&
    promptInstructionMatchesModel(submitted, request)
  );
}

export function PromptRunHistory({
  requests,
  submitted,
}: {
  requests?: readonly PromptRequestRecord[];
  submitted?: PromptRunInstruction;
}) {
  const { intl } = useLCodeIntl();
  const historyLabel = intl.formatMessage({ id: "settings.prompts.requestHistory" });
  const versionLabel = (
    instruction: PromptRunInstruction,
    { providerId, modelId } = instruction.selection,
  ) =>
    intl.formatMessage(
      { id: "settings.prompts.history" },
      {
        title: instruction.promptTitle,
        version: instruction.version,
        provider: providerId,
        model: modelId,
      },
    );
  const latest = requests?.at(-1);
  // 运行中可更换模型或版本。只用最新记录给当前状态着色，差异记录留在展开区。
  const matchLabel =
    submitted && latest && matchesSubmittedPrompt(submitted, latest)
      ? intl.formatMessage({ id: "settings.prompts.requestMatches" })
      : undefined;
  const differences = submitted
    ? requests?.filter((request) => !matchesSubmittedPrompt(submitted, request))
    : requests;
  const differenceList = differences?.length ? (
    <ul className="space-y-1 ps-4">
      {differences.map(({ instruction, providerId, modelId }, index) => (
        <li key={`${providerId}:${modelId}:${index}`} className="break-words">
          {instruction ? (
            <details>
              <summary>{versionLabel(instruction, { providerId, modelId })}</summary>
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
  ) : null;

  if (!submitted) {
    return (
      <details className="min-w-0 text-ui-sm text-foreground-subtle">
        <summary>{historyLabel}</summary>
        {differenceList}
      </details>
    );
  }

  return (
    <details className="mt-1 max-w-full text-ui-sm text-foreground-subtle">
      <summary className="wrap-anywhere" title={matchLabel}>
        {matchLabel ? (
          <>
            <span
              aria-hidden="true"
              data-prompt-run-match
              className="me-1.5 inline-block size-1.5 rounded-full bg-success align-middle"
            />
            <span className="sr-only">{matchLabel} </span>
          </>
        ) : null}
        {versionLabel(submitted)}
      </summary>
      <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono">
        {submitted.content}
      </pre>
      {differenceList ? (
        <div className="mt-2 space-y-1">
          <p>{historyLabel}</p>
          {differenceList}
        </div>
      ) : null}
    </details>
  );
}
