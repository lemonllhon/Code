import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor } from "@lcode/services";
import {
  appSettingsSchema,
  type SessionImportScan,
  type SessionImportRequest,
} from "@lcode/shared";
import { ServiceProvider } from "@/hooks/useServices.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { LCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { TabStoreProvider } from "@/store/TabStoreProvider.js";
import { MigrationSection } from "@/settings/MigrationSection.js";
import { OnboardingSessionsStep } from "@/onboarding/OnboardingFlowParts.js";
import { useSessionMigration } from "@/hooks/useSessionMigration.js";
import { Button } from "@/components/ui/button.js";
import { applyTheme } from "@/useTheme.js";
import { platform } from "./git-backup-platform.js";
import "@/styles.css";

const query = new URLSearchParams(location.search);
const fixture = {
  calls: [] as Array<SessionImportScan | SessionImportRequest>,
  hold: false,
  release: () => {},
};
Object.assign(window, { __sessionMigration: fixture });
const services = {
  lcodeTaskService: {
    scanImportableSessions: async (params: SessionImportScan) => {
      fixture.calls.push(params);
      if (fixture.hold)
        await new Promise<void>((resolve) => {
          fixture.release = resolve;
        });
      if (params.provider === "chatgpt") JSON.parse(params.chatgptJson!);
      return [
        {
          provider: params.provider,
          sessionId: `${params.provider}-history`,
          workspacePath: params.workspacePath || "/fixture/repo",
          sourcePath: "fixture.jsonl",
          previewTitle: `${params.provider} conversation`,
          updatedAt: Date.now(),
        },
      ];
    },
    importSessions: async (params: SessionImportRequest) => {
      fixture.calls.push(params);
      return {
        imported: params.sessionIds.map((sessionId) => ({
          provider: params.provider,
          sessionId,
          taskId: `imported-${sessionId}`,
          workspacePath: params.workspacePath || "/fixture/repo",
        })),
        skipped: [],
        failed: [],
      };
    },
  },
  settingService: { get: async () => appSettingsSchema.parse({}), update: async () => {} },
  broadcastService: { send: async () => {}, on: () => () => {} },
} as unknown as IServiceAccessor;

function Onboarding({ workspacePath }: { workspacePath: string }) {
  const migration = useSessionMigration({ workspacePath, isDesktop: true });
  const [selected, setSelected] = useState<string[]>([]);
  return (
    <>
      <OnboardingSessionsStep
        migration={migration}
        workspaceCandidates={migration.candidates.map((c) => ({
          workspacePath: c.workspacePath,
          label: "Fixture project",
          sessionCount: 1,
        }))}
        selectedWorkspacePaths={selected}
        onToggleWorkspace={(path) => setSelected(selected.includes(path) ? [] : [path])}
        onSelectAll={() => setSelected(migration.candidates.map((c) => c.workspacePath))}
        onClearSelection={() => setSelected([])}
      />
      <Button
        onClick={() => {
          void migration.importSessions(
            migration.candidates
              .filter((c) => selected.includes(c.workspacePath))
              .map((c) => c.sessionId),
          );
        }}
      >
        Import onboarding selection
      </Button>
    </>
  );
}
function App() {
  const [workspacePath, setWorkspacePath] = useState("/fixture/repo");
  return (
    <ServiceProvider services={services}>
      <PlatformProvider platform={{ ...platform, selectDirectory: async () => "/fixture/chosen" }}>
        <LCodeIntlProvider initialLocale={query.has("english") ? "en-US" : "zh-CN"}>
          <TabStoreProvider>
            <main className="mx-auto min-h-dvh min-w-0 max-w-3xl space-y-4 bg-background p-4 text-ui-base text-foreground">
              <Button onClick={() => setWorkspacePath("/fixture/changed")}>Change workspace</Button>
              {query.has("onboarding") ? (
                <Onboarding workspacePath={workspacePath} />
              ) : (
                <MigrationSection workspacePath={workspacePath} isDesktop={!query.has("web")} />
              )}
            </main>
          </TabStoreProvider>
        </LCodeIntlProvider>
      </PlatformProvider>
    </ServiceProvider>
  );
}
applyTheme(query.has("dark") ? "zai-dark" : "zai-light");
createRoot(document.getElementById("root")!).render(<App />);
