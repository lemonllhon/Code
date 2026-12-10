import { useState } from "react";
import type { IServiceAccessor } from "@lcode/services";
import {
  buildRemoteWorkspaceIdentity,
  type AppSettings,
  type LCodeTaskMeta,
  type SessionImportRequest,
  type SettingsSyncAgentsFileRequest,
  type ProjectDefinition,
} from "@lcode/shared";
import { OnboardingDialog } from "@/features/onboarding/OnboardingDialog.js";
import { OnboardingAgentsFileStep } from "@/features/onboarding/OnboardingAgentsFileStep.js";
import { useOnboardingAgentsFileMigration } from "@/features/onboarding/useOnboardingAgentsFileMigration.js";
import { useLCodeStore } from "@/shared/store/StoreProvider.js";
import { Button } from "@/components/ui/button.js";

const query = new URLSearchParams(location.search);
const pending = new Map<string, Array<() => void>>();
const facts = {
  copies: [] as unknown[],
  requests: [] as unknown[],
  hold: false,
  release: (provider: string) => {
    for (const resolve of pending.get(provider) ?? []) resolve();
    pending.delete(provider);
  },
};
Object.assign(window, { __migrationCompletion: facts });

export function installMigrationCompletion(
  services: IServiceAccessor,
  settings: Partial<AppSettings>,
  origin: string,
  setTasks: (tasks: LCodeTaskMeta[]) => void,
) {
  if (!query.has("migration")) return;
  if (!settings.projectDefinitions) {
    const remotePath = "/fixture/remote-member";
    const project: ProjectDefinition = {
      id: "project",
      name: "Existing mixed migration project",
      primaryFolderPath: origin,
      sourceFolderPaths: [origin, "/fixture/backend"],
      primaryMemberId: "first",
      members: [
        {
          id: "first",
          path: origin,
          source: { kind: "local" },
          role: "",
          label: "",
          description: "",
          enabled: true,
        },
        {
          id: "second",
          path: "/fixture/backend",
          source: { kind: "local" },
          role: "",
          label: "",
          description: "",
          enabled: true,
        },
        {
          id: "remote",
          path: remotePath,
          source: {
            kind: "remote",
            deviceId: "fixture-device",
            workspaceIdentity: buildRemoteWorkspaceIdentity(remotePath, {
              kind: "ssh",
              host: "fixture.invalid",
              username: "fixture",
            }),
          },
          role: "",
          label: "",
          description: "",
          enabled: true,
        },
      ],
    };
    settings.projectDefinitions = { version: 1, projects: query.has("existing") ? [project] : [] };
    settings.localProjects = query.has("existing") ? [project] : [];
    settings.recentProjects = [];
  }
  const paths = (provider: string) => ({
    sourcePath:
      provider === "codex" ? "/fixture/custom-codex/AGENTS.md" : "/fixture/.claude/CLAUDE.md",
    targetPath: "/fixture/.lcode/AGENTS.md",
  });
  Object.assign(services, {
    settingsSyncService: {
      getFirstRunPromptState: async () => ({ handled: true }),
      markFirstRunPromptHandled: async () => {},
      detect: async () => ({ agents: [] }),
      getAgentsFileMigrationStatus: async (request: SettingsSyncAgentsFileRequest) => {
        facts.requests.push(request);
        if (facts.hold)
          await new Promise<void>((resolve) =>
            pending.set(request.provider!, [...(pending.get(request.provider!) ?? []), resolve]),
          );
        const sourceExists = !(query.has("missing") && request.provider === "codex");
        return {
          provider: request.provider,
          ...paths(request.provider!),
          sourceExists,
          targetExists: true,
          supported: sourceExists,
        };
      },
      copyAgentsFileToLcodeAgentsFile: async (request: SettingsSyncAgentsFileRequest) => {
        const result = {
          provider: request.provider,
          ...paths(request.provider!),
          status: "copied",
          overwritten: true,
        };
        facts.copies.push({ request, result });
        return result;
      },
    },
  });
  Object.assign(services.lcodeTaskService, {
    scanImportableSessions: async ({ provider }: { provider: "codex" | "claude" }) =>
      ["front-1", "front-2", "back-1"].map((sessionId) => ({
        provider,
        sessionId,
        workspacePath: sessionId === "back-1" ? "/fixture/backend" : origin,
        sourcePath: "fixture.jsonl",
        updatedAt: Date.now(),
        previewTitle: `Migrated ${sessionId}`,
        sourceProject: {
          id: "source",
          name: "Imported multi-folder project",
          workspacePaths: [origin, "/fixture/backend"],
        },
      })),
    importSessions: async (request: SessionImportRequest) => {
      const project: ProjectDefinition = settings.projectDefinitions!.projects[0] ?? {
        id: "imported-source",
        name: "Imported multi-folder project",
        primaryFolderPath: origin,
        sourceFolderPaths: [origin, "/fixture/backend"],
      };
      settings.projectDefinitions = { version: 1, projects: [project] };
      settings.localProjects = [project];
      const tasks: LCodeTaskMeta[] = request.sessionIds.map((sessionId) => ({
        taskId: `imported-${sessionId}`,
        title: `Migrated ${sessionId}`,
        workspacePath: project.primaryFolderPath,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        mode: "build",
        migrationSource: request.provider === "claude" ? "claudeCode" : "codex",
        status: "completed",
      }));
      setTasks(tasks);
      localStorage.setItem("migration-fixture-tasks", JSON.stringify(tasks));
      localStorage.setItem("sidebar-fixture-projects", JSON.stringify(settings));
      return {
        imported: request.sessionIds.map((sessionId) => ({
          provider: request.provider,
          sessionId,
          taskId: `imported-${sessionId}`,
          workspacePath: project.primaryFolderPath,
          project,
        })),
        skipped: [],
        failed: [],
      };
    },
  });
}

export function MigrationCompletionFixture({ origin }: { origin: string }) {
  const request = useLCodeStore((state) => state.requestOnboardingDialog);
  return (
    <>
      <div className="absolute right-2 top-2 z-10">
        <Button onClick={() => request("migration")}>Open migration fixture</Button>
      </div>
      <OnboardingDialog workspacePath={origin} isDesktop />
    </>
  );
}

export function AgentsFileProbe({ origin }: { origin: string }) {
  const [provider, setProvider] = useState<"claude" | "codex">("claude");
  const migration = useOnboardingAgentsFileMigration({
    enabled: true,
    provider,
    workspacePath: origin,
  });
  return (
    <div className="min-w-0 flex-1 p-4">
      <Button onClick={() => setProvider("codex")}>Use Codex</Button>
      <Button onClick={() => setProvider("claude")}>Use Claude</Button>
      <Button
        disabled={!migration.selected || migration.loading}
        onClick={() => void migration.copy()}
      >
        Copy selected
      </Button>
      <OnboardingAgentsFileStep migration={migration} />
    </div>
  );
}
