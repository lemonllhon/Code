import { useState } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { LCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { McpServerForm } from "@/settings/McpServerForm.js";
import { formToConfig } from "@/settings/mcpSettingsShared.js";
import { McpToolCallBlock } from "@/ToolCallBlocks/renderers/mcp.js";
import "@/styles.css";

function Fixture() {
  const [saved, setSaved] = useState("");
  return (
    <LCodeIntlProvider initialLocale="zh-CN">
      <TooltipProvider>
        <McpServerForm
          initial={{
            id: "idea",
            name: "idea",
            source: "zcodeagentmcp",
            scope: "user",
            enabled: true,
            config: { command: "idea" },
            toolNames: ["list_directory_tree", "build_project", "edit_file"],
          }}
          editorMode="form"
          scopeKey="user"
          workspaceTabs={[]}
          onScopeKeyChange={() => {}}
          onEditorModeChange={() => {}}
          onCancel={() => {}}
          onSave={(form) => setSaved(JSON.stringify(formToConfig(form)))}
        />
        <output data-testid="mcp-saved">{saved}</output>
        <McpToolCallBlock
          {...({
            toolCallNode: {
              toolCall: {
                toolId: "fixture",
                toolName: "mcp__idea__build_project",
                title: "IDEA",
                status: "failed",
                startedAt: 1000,
                endedAt: 1078,
                input: { projectPath: "/fixture" },
                error: "MCP tool returned an error.",
                output: "IDE project is not open",
              },
            },
            displayModel: {
              presentation: { kind: "mcp_tool", serverName: "idea", toolName: "build_project" },
            },
            statusLabel: "失败",
            isRunning: false,
            forceOpen: true,
          } as unknown as Parameters<typeof McpToolCallBlock>[0])}
        />
      </TooltipProvider>
    </LCodeIntlProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
