import { useState } from "react";
import { createRoot } from "react-dom/client";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { applyTheme } from "@/styles/useTheme.js";
import { GoalCommandNotice } from "@/features/composer/core/GoalCommandNotice.js";
import {
  parseV4VisibleSlashCommand,
  strictGoalSubmission,
} from "@/features/conversation/timeline/slashCommands.js";
import "@/styles/index.css";
const english = location.search.includes("english");
applyTheme(english ? "zai-dark" : "zai-light");
function App() {
  const [sent, setSent] = useState("");
  const [reject, setReject] = useState(true);
  const text = "/goal check workspace";
  return (
    <LCodeIntlProvider initialLocale={english ? "en-US" : "zh-CN"}>
      <main className="min-h-dvh bg-background text-foreground p-3">
        <GoalCommandNotice
          text={text}
          onStrictSubmit={async (acceptance) => {
            const parsed = strictGoalSubmission(
              parseV4VisibleSlashCommand(text),
              acceptance,
              "startNow",
            );
            if (!parsed || reject) {
              setReject(false);
              return false;
            }
            setSent(JSON.stringify(parsed));
            return true;
          }}
        />
        <output data-testid="sent" className="break-all">
          {sent}
        </output>
      </main>
    </LCodeIntlProvider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
