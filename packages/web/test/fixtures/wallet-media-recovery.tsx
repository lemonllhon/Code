import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { LCodeElicitationRequest } from "@lcode/shared";
import { ElicitationDialog } from "@/features/conversation/interactions/ElicitationDialog.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { applyTheme } from "@/styles/useTheme.js";
import { createWalletMediaRecoveryQuestion } from "../../../../apps/lcode-cli/packages/core/src/runtime/helpers/wallet-media-recovery-question.js";
import "@/styles/index.css";
const locale = new URLSearchParams(location.search).get("locale") ?? "zh-CN";
localStorage.setItem("lcode-locale-preference", locale);
applyTheme(locale === "en-US" ? "zai-light" : "zai-dark");
const spec = createWalletMediaRecoveryQuestion(locale);
const item = spec.requestInput.questions[0]!;
const options = item.options.map((option) => ({ ...option, value: option.label }));
const request: LCodeElicitationRequest = {
  type: "elicitation_request",
  taskId: "fixture",
  traceId: "fixture-trace" as LCodeElicitationRequest["traceId"],
  requestId: "media-recovery-fixture",
  message: spec.question,
  header: item.header,
  options,
  questions: [{ ...item, options }],
  schema: { toolName: "AskUserQuestion" },
};
function Fixture() {
  const [answer, setAnswer] = useState<unknown>(null);
  return (
    <LCodeIntlProvider>
      <main className="p-4 text-ui-base">
        <ElicitationDialog
          request={request}
          onRespond={(_id, action, content) => setAnswer({ action, content })}
        />
        <output data-testid="answer">{JSON.stringify(answer)}</output>
      </main>
    </LCodeIntlProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
