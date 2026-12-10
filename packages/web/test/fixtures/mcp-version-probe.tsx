import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { LCodeMcpServer } from "@lcode/shared";
import { McpServerForm } from "@/features/settings/plugins-mcp/McpServerForm.js";
import {
  formToConfig,
  type McpEditorMode,
} from "@/features/settings/plugins-mcp/mcpSettingsShared.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { Button } from "@/components/ui/button.js";
import "@lcode/ui/styles.css";

function Fixture() {
  const [mode, setMode] = useState<McpEditorMode>("form");
  const [revision, setRevision] = useState(0);
  const [initial, setInitial] = useState<LCodeMcpServer>({
    id: "fixture",
    name: "fixture",
    source: "zcodeagentmcp",
    scope: "user",
    enabled: true,
    config: { type: "stdio", command: "fixture" },
  });
  const [saved, setSaved] = useState("");
  return (
    <main className="min-h-dvh bg-background p-4 text-ui-base text-foreground">
      <div data-testid="fixture-ready" />
      <Button onClick={() => setMode(mode === "form" ? "json" : "form")}>切换编辑模式</Button>
      <McpServerForm
        key={revision}
        initial={initial}
        editorMode={mode}
        onEditorModeChange={setMode}
        scopeKey="user"
        workspaceTabs={[]}
        onScopeKeyChange={() => {}}
        onSave={(form) => {
          const config = formToConfig(form);
          setInitial({ ...initial, config });
          setSaved(JSON.stringify(config));
          setRevision((value) => value + 1);
        }}
        onCancel={() => {}}
      />
      <output data-testid="saved">{saved}</output>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <LCodeIntlProvider initialLocale="zh-CN">
    <TooltipProvider>
      <Fixture />
    </TooltipProvider>
  </LCodeIntlProvider>,
);
