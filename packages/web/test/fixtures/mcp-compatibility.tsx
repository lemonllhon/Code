import { useState } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { McpServerForm } from "@/features/settings/plugins-mcp/McpServerForm.js";
import { McpServerList } from "@/features/settings/plugins-mcp/McpServerList.js";
import { McpServerGearButton } from "@/features/settings/plugins-mcp/McpServerGearButton.js";
import { PluginMcpEditor } from "@/features/settings/plugins-mcp/PluginMcpEditor.js";
import { formToConfig } from "@/features/settings/plugins-mcp/mcpSettingsShared.js";
import { McpToolCallBlock } from "@/features/tool-calls/renderers/McpToolRenderer.js";
import { NodeReplToolCallBlock } from "@/features/tool-calls/renderers/NodeReplToolRenderer.js";
import { useBrowserScreenshotSurfaceRequest } from "@/features/browser-use/useBrowserScreenshotSurfaceRequest.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import type {
  BrowserViewScreenshotSurfacePreparePayload,
  IPlatformService,
  LCodeMcpServer,
  LCodePluginInfo,
} from "@lcode/shared";
import "@/styles/index.css";

const server: LCodeMcpServer = {
  id: "idea",
  name: "idea",
  source: "zcodeagentmcp",
  scope: "user",
  enabled: true,
  config: { command: "idea", args: ["C:/Program Files/IDE"], env: { EMPTY: "" } },
  toolNames: ["list_directory_tree", "build_project", "edit_file"],
};
const plugin = {
  id: "fixture@local",
  userConfig: {
    mode: { type: "string", title: "Mode", default: "default" },
    preserved: { type: "string", title: "Preserved", default: "inherited" },
  },
} as LCodePluginInfo;

const screenshotPrepare = {
  requestId: "prepare-fixture",
  webContentsId: 42,
  tabId: "tab-1",
  workspaceKey: "workspace-1",
  sessionId: "session-1",
  viewport: { width: 640, height: 480 },
} satisfies BrowserViewScreenshotSurfacePreparePayload;
let sendPrepare: ((payload: BrowserViewScreenshotSurfacePreparePayload) => void) | undefined;
let sendRelease: ((payload: BrowserViewScreenshotSurfacePreparePayload) => void) | undefined;
const platform = {
  onBrowserViewScreenshotSurfacePrepare(callback: typeof sendPrepare) {
    sendPrepare = callback;
    return () => {
      sendPrepare = undefined;
    };
  },
  onBrowserViewScreenshotSurfaceRelease(callback: typeof sendRelease) {
    sendRelease = callback;
    return () => {
      sendRelease = undefined;
    };
  },
} as unknown as IPlatformService;

function ScreenshotPreparationFixture() {
  const [tabWorkspace, setTabWorkspace] = useState<string>();
  const request = useBrowserScreenshotSurfaceRequest(
    tabWorkspace
      ? [
          {
            id: "tab",
            type: "browser-use",
            workspaceKey: tabWorkspace,
            sessionId: screenshotPrepare.sessionId,
            tabId: screenshotPrepare.tabId,
          },
        ]
      : [],
  );
  return (
    <section>
      <button type="button" onClick={() => sendPrepare?.(screenshotPrepare)}>
        Prepare screenshot
      </button>
      <button type="button" onClick={() => sendRelease?.(screenshotPrepare)}>
        Release screenshot
      </button>
      <button type="button" onClick={() => setTabWorkspace("other")}>
        Show foreign tab
      </button>
      <button type="button" onClick={() => setTabWorkspace(screenshotPrepare.workspaceKey)}>
        Show owner tab
      </button>
      <output data-testid="screenshot-prepare-request">{request?.requestId ?? "none"}</output>
    </section>
  );
}

function Fixture() {
  const [saved, setSaved] = useState("");
  const [pluginSaved, setPluginSaved] = useState("");
  const [serverEditing, setServerEditing] = useState(false);
  const [pluginEditing, setPluginEditing] = useState<"fixture" | "node_repl">();
  const [editorMode, setEditorMode] = useState<"form" | "json">("form");
  return (
    <LCodeIntlProvider initialLocale="zh-CN">
      <TooltipProvider>
        <PlatformProvider platform={platform}>
          <ScreenshotPreparationFixture />
        </PlatformProvider>
        {serverEditing ? (
          <>
            <button
              type="button"
              onClick={() => setEditorMode(editorMode === "form" ? "json" : "form")}
            >
              Switch editor
            </button>
            <McpServerForm
              initial={server}
              editorMode={editorMode}
              scopeKey="user"
              workspaceTabs={[]}
              onScopeKeyChange={() => {}}
              onEditorModeChange={setEditorMode}
              onCancel={() => {}}
              onSave={(form) => setSaved(JSON.stringify(formToConfig(form)))}
            />
          </>
        ) : (
          <McpServerList
            servers={[server]}
            onCreate={() => {}}
            onEdit={() => setServerEditing(true)}
            onToggle={() => {}}
            emptyTitle=""
            emptyDescription=""
          />
        )}
        <output data-testid="mcp-saved">{saved}</output>
        <McpServerGearButton name="fixture" onClick={() => setPluginEditing("fixture")} />
        <McpServerGearButton name="node_repl" onClick={() => setPluginEditing("node_repl")} />
        {pluginEditing ? (
          <PluginMcpEditor
            key={pluginEditing}
            item={{
              id: pluginEditing,
              name: pluginEditing,
              runtimeServerName: pluginEditing,
              pluginId: plugin.id,
              pluginName: "Fixture",
              pluginMarketplace: "local",
              active: true,
              pluginEnabled: true,
              hostProvided: pluginEditing === "node_repl",
            }}
            plugin={plugin}
            scope="user"
            operationId={null}
            onSave={async (patch) => {
              setPluginSaved(JSON.stringify(patch));
              return true;
            }}
            onBack={() => setPluginEditing(undefined)}
          />
        ) : null}
        <output data-testid="plugin-mcp-saved">{pluginSaved}</output>
        <NodeReplToolCallBlock
          {...({
            toolCallNode: {
              toolCall: {
                toolId: "node-repl-fixture",
                toolName: "mcp__node_repl__js",
                title: "Node REPL",
                status: "failed",
                input: { code: "test" },
                error: "MCP tool returned an error.",
                output: [
                  {
                    type: "text",
                    text: "browser screenshot surface preparation timed out after 3000ms",
                  },
                ],
              },
            },
            statusLabel: "失败",
            isRunning: false,
            forceOpen: true,
          } as unknown as Parameters<typeof NodeReplToolCallBlock>[0])}
        />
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
