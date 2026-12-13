import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { SquareTerminalIcon } from "lucide-react";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { Collapsible } from "@/components/ui/collapsible.js";
import { ChatLoading } from "@/features/conversation/markdown-elements/chat-loading.js";
import { SidebarRunningIndicator } from "@/features/sidebar/tasks/SidebarRunningIndicator.js";
import { ConversationExecutionCard } from "@/features/conversation/timeline/ConversationExecutionCard.js";
import { ConversationHistoryTrigger } from "@/features/conversation/timeline/ConversationHistoryTrigger.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/features/preview/model/codePreviewSettings.js";
import { ToolLayout } from "@/features/tool-calls/core/ToolLayout.js";
import { ComposerModelSparks } from "@/features/composer/editor/ComposerModelSparks.js";
import { PetTaskBubble } from "@/features/pet-market/PetTaskBubble.js";
import { useForegroundNow } from "@/shared/hooks/useForegroundNow.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import {
  getWindowVisualActivity,
  subscribeWindowVisualActivity,
  type WindowVisualActivityState,
} from "@/shared/lib/windowVisualActivity.js";
import "@/features/pet-market/desktopPet.css";
import "@/styles/index.css";

const params = new URLSearchParams(location.search);
const theme = params.get("theme") ?? "sepia-light";
document.documentElement.classList.toggle("dark", theme === "zai-dark");
document.documentElement.classList.add(`theme-${theme}`);

const LONG_BASH_COMMAND = `$env:GOTOOLCHAIN='local'; Push-Location "E:\\Biancheng\\Ai\\lemonvpn\\.lcode\\worktrees\\checkouts\\d736e90c977ed8871b77aeb4036602ee\\app"; pnpm build 2>&1 | Tee-Object -FilePath "$env:TEMP\\lemonvpn-build.log" | Select-Object -Last 50; $exit=$LASTEXITCODE; Pop-Location; "exit=$exit"`;

const LONG_ERROR_TOOLTIP = `Command failed at E:\\Biancheng\\Ai\\lemonvpn\\.lcode\\worktrees\\checkouts\\d736e90c977ed8871b77aeb4036602ee\\sidecar-stub\\target\\release\\lemonvpn-engine.exe with exit code 101`;

function ForegroundClockProbe() {
  const now = useForegroundNow(true, 100);
  const rendersRef = useRef(0);
  rendersRef.current += 1;
  return (
    <div
      data-testid="foreground-clock-probe"
      data-now={String(now)}
      data-renders={String(rendersRef.current)}
    >
      {now}
    </div>
  );
}

function Fixture() {
  useEffect(() => {
    const root = document.documentElement;
    const sync = (state: WindowVisualActivityState) => {
      root.dataset.lcodeVisibility = state.hidden ? "hidden" : "visible";
      root.dataset.lcodeWindowFocus = state.blurred ? "blurred" : "focused";
    };
    sync(getWindowVisualActivity(document));
    return subscribeWindowVisualActivity(document, window, sync);
  }, []);

  return (
    <LCodeIntlProvider locale="zh-CN">
      <TooltipProvider delayDuration={0}>
        <main className="flex min-h-screen flex-col gap-6 bg-background p-6 text-foreground text-ui-base">
          <div className="w-full max-w-2xl">
            <ToolLayout
              toolId="bash-long-command"
              icon={<SquareTerminalIcon className="size-4 shrink-0 text-foreground-subtle" />}
              canToggle={false}
              kindLabel="终端"
              summaryContentSeparator="·"
              primaryText={<span className="shrink-0 text-foreground-subtle">正在执行</span>}
              secondaryText={
                <code className="min-w-0 truncate font-sans">{LONG_BASH_COMMAND}</code>
              }
              title={LONG_BASH_COMMAND}
            />
          </div>

          <div className="flex items-center gap-4">
            <ControlHintTooltip
              title="E:\Biancheng\Ai\lemonvpn\.lcode\worktrees\checkouts\d736e90c977ed8871b77aeb4036602ee\app"
              description="E:\Biancheng\Ai\lemonvpn\.lcode\worktrees\checkouts\d736e90c977ed8871b77aeb4036602ee\sidecar-stub\Cargo.toml"
              shortcut="Ctrl+K"
            >
              <button
                type="button"
                data-testid="described-tooltip-trigger"
                className="rounded-md border border-border px-2.5 py-1 text-ui-sm"
              >
                长路径详情提示
              </button>
            </ControlHintTooltip>

            <ToolLayout
              toolId="bash-failed-tooltip"
              icon={<SquareTerminalIcon className="size-4 shrink-0 text-foreground-subtle" />}
              canToggle={false}
              kindLabel="终端"
              primaryText="构建"
              statusLabel="执行失败"
              statusTooltip={LONG_ERROR_TOOLTIP}
              showFailureStatus
            />
          </div>

          <div className="flex items-center gap-4">
            <ChatLoading loading data-testid="pause-spinner" size="sm" />
            <div data-testid="sidebar-running-indicator-probe" className="flex items-center gap-2">
              <SidebarRunningIndicator />
            </div>
            <ForegroundClockProbe />
          </div>

          <div data-testid="live-work-card-probe" className="w-full max-w-2xl">
            <Collapsible open={false}>
              <ConversationExecutionCard
                state="running"
                open={false}
                reviewing={false}
                header={
                  <ConversationHistoryTrigger
                    label="正在执行任务"
                    overview={undefined}
                    open={false}
                    running
                    variant="card"
                    durationLabel="3 分 59 秒"
                  />
                }
                context={{
                  workspacePath: "/repo",
                  theme: "dark",
                  codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
                }}
                planSteps={[{ id: "p1", title: "核对构建记录", status: "in_progress" }]}
                liveActivity={{ phase: "waitingForModel", startedAt: Date.now() - 2_000 }}
              />
            </Collapsible>
            <div className="mt-2" data-lcode-live-execution="true">
              <ToolLayout
                toolId="live-card-running-tool"
                icon={<SquareTerminalIcon className="size-4 shrink-0 text-chat-tool-kind" />}
                canToggle={false}
                isRunning
                kindLabel="命令"
                primaryText="正在执行"
              />
            </div>
          </div>

          <div
            data-testid="sparks-shell"
            className="chat-prompt-shell relative h-24 w-80 overflow-hidden rounded-2xl border border-border bg-input"
            style={{ "--composer-model-strength": 1 } as React.CSSProperties}
          >
            <ComposerModelSparks intensity={1} tier="peak" />
          </div>

          <div
            data-testid="desktop-pet-surface-probe"
            data-bubble-open="true"
            className="desktop-pet-surface flex w-64 flex-col gap-2"
          >
            <PetTaskBubble
              name="Mochi"
              shown
              activity={{
                status: "running",
                details: {
                  title: "后台构建任务",
                  provider: "demo",
                  model: "test",
                  stage: "tool",
                  visibleStepCount: 3,
                  recent: [],
                },
              }}
            />
          </div>
        </main>
      </TooltipProvider>
    </LCodeIntlProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
