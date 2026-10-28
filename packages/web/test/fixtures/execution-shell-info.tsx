import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { ExecutionShellState } from "@lcode/shared/lcode-protocol-v4";
import { LCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { ExecutionShellInfo } from "@/v4/composer/ExecutionShellInfo.js";
import "@/styles.css";

function Fixture() {
  const [shell, setShell] = useState<ExecutionShellState>();
  return (
    <main className="flex min-h-screen justify-end p-4">
      <div>
        <button
          onClick={() =>
            setShell({
              name: "PowerShell 7",
              path: "C:/Shell Apps/中文/pwsh.exe",
              dialect: "powershell",
              source: "user-config",
            })
          }
        >
          Windows
        </button>
        <button
          onClick={() =>
            setShell({
              name: "zsh",
              path: "/remote/Host Shell/bin/zsh",
              dialect: "posix",
              source: "auto-detected",
            })
          }
        >
          Remote
        </button>
        <ExecutionShellInfo shell={shell} />
      </div>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <LCodeIntlProvider
    initialLocale={new URLSearchParams(location.search).has("zh") ? "zh-CN" : "en-US"}
  >
    <Fixture />
  </LCodeIntlProvider>,
);
