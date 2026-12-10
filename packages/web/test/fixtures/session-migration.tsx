import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor } from "@lcode/services";
import {
  appSettingsSchema,
  type SessionImportScan,
  type SessionImportRequest,
} from "@lcode/shared";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
import { MigrationSection } from "@/features/settings/prompts-memory/MigrationSection.js";
import { OnboardingSessionsStep } from "@/features/onboarding/OnboardingFlowParts.js";
import { useSessionMigration } from "@/features/settings/prompts-memory/hooks/useSessionMigration.js";
import { groupSessionMigrationCandidates } from "@/features/onboarding/sessionMigrationGroups.js";
import { useOnboardingMigration } from "@/features/onboarding/useOnboardingMigration.js";
import { Button } from "@/components/ui/button.js";
import { applyTheme } from "@/styles/useTheme.js";
import { platform } from "./git-backup-platform.js";
import "@/styles/index.css";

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
      if (params.provider === "codex")
        return [
          ...["front", "back"].map((folder) => ({
            provider: "codex",
            sessionId: `codex-${folder}`,
            workspacePath: `/fixture/${folder}`,
            sourcePath: "fixture.jsonl",
            previewTitle: `codex ${folder}`,
            updatedAt: Date.now(),
            sourceProject: {
              id: "product",
              name: "Fixture project",
              workspacePaths: ["/fixture/front", "/fixture/back"],
            },
          })),
          {
            provider: "codex",
            sessionId: "codex-other",
            workspacePath: "/fixture/front",
            sourcePath: "fixture.jsonl",
            previewTitle: "codex other",
            updatedAt: Date.now(),
            sourceProject: {
              id: "other",
              name: "Other project",
              workspacePaths: ["/fixture/front"],
            },
          },
        ];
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
  const groups = groupSessionMigrationCandidates(migration.candidates);
  const [finishing, setFinishing] = useState(false);
  const { finishExecution } = useOnboardingMigration(
    "wizard",
    finishing ? "migration" : "session",
    selected,
    [],
    migration,
    { selected: false } as Parameters<typeof useOnboardingMigration>[5],
    { selectedCount: 0, actions: {} } as Parameters<typeof useOnboardingMigration>[6],
    { includeSettingsSelections: false },
  );
  return (
    <>
      <OnboardingSessionsStep
        migration={migration}
        workspaceCandidates={groups}
        selectedGroupKeys={selected}
        onToggleWorkspace={(key) =>
          setSelected((previous) =>
            previous.includes(key) ? previous.filter((value) => value !== key) : [...previous, key],
          )
        }
        onSelectAll={() => setSelected(groups.map((group) => group.key))}
        onClearSelection={() => setSelected([])}
      />
      <Button onClick={() => setFinishing(true)}>Import onboarding selection</Button>
      {finishExecution.finished ? (
        <div data-testid="migration-finished">{finishExecution.sessionImportedCount}</div>
      ) : null}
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
