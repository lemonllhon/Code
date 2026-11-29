import {
  promptInstructionMatchesModel,
  type PromptRequestRecord,
  type PromptRunInstruction,
} from "@lcode/shared";
import { FileTextIcon } from "lucide-react";
import { Disclosure } from "@/components/ui/disclosure.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

function matchesSubmittedPrompt(submitted: PromptRunInstruction, request: PromptRequestRecord) {
  return (
    request.instruction?.promptId === submitted.promptId &&
    request.instruction.version === submitted.version &&
    request.instruction.content === submitted.content &&
    promptInstructionMatchesModel(submitted, request)
  );
}

export function SubmittedPromptDetails({
  submitted,
  latestRequest,
}: {
  submitted: PromptRunInstruction;
  latestRequest?: PromptRequestRecord;
}) {
  const { intl } = useLCodeIntl();
  const { providerId, modelId } = submitted.selection;
  // 运行中可能更换模型或版本，只用最新请求确认提交时的提示词。
  const matchLabel =
    latestRequest && matchesSubmittedPrompt(submitted, latestRequest)
      ? intl.formatMessage({ id: "settings.prompts.requestMatches" })
      : undefined;

  return (
    <Disclosure
      className="mt-1 max-w-full rounded-lg border border-border text-ui-sm"
      icon={<FileTextIcon aria-hidden />}
      label={
        <>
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
          {intl.formatMessage(
            { id: "settings.prompts.history" },
            {
              title: submitted.promptTitle,
              version: submitted.version,
              provider: providerId,
              model: modelId,
            },
          )}
        </>
      }
    >
      <pre className="max-h-56 overflow-auto overscroll-contain border-t border-border bg-surface px-3 py-2 font-mono whitespace-pre-wrap wrap-anywhere text-foreground-subtle">
        {submitted.content}
      </pre>
    </Disclosure>
  );
}
