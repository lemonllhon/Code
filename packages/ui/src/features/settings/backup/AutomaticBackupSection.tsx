import { useState } from "react";
import type { IGitBackupService } from "@lcode/services";
import { useServices } from "@/shared/hooks/useServices.js";
import {
  useGitBackupRouting,
  type GitBackupSectionTarget,
} from "@/features/settings/backup/hooks/useGitBackupRouting.js";
import { useBackupSettings } from "@/features/settings/backup/hooks/useBackupSettings.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs.js";
import { BackupBusinessPanel } from "./BackupBusinessPanel.js";
import { BackupManagement } from "./BackupManagement.js";

type Route = ReturnType<typeof useGitBackupRouting>;
type Props = { route: Route; providerService: IGitBackupService | null };

export function AutomaticBackupSection(props: GitBackupSectionTarget) {
  const route = useGitBackupRouting(props);
  const services = useServices();
  return (
    <AutomaticBackupSettingsView
      route={route}
      providerService={services.gitBackupService ?? null}
    />
  );
}

export function AutomaticBackupSettingsView(props: Props) {
  return <BackupSettingsController key={props.route.controllerKey} {...props} />;
}

function BackupSettingsController({ route, providerService }: Props) {
  const controller = useBackupSettings(route, providerService);
  const { intl } = useLCodeIntl();
  const [tab, setTab] = useState("git");
  const [managementHost, setManagementHost] = useState("local");
  const text = (id: string) => intl.formatMessage({ id: `settings.backup.${id}` });
  return (
    <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-3">
      <TabsList aria-label={text("types")} className="w-full justify-start sm:w-fit">
        <TabsTrigger value="git">{text("git")}</TabsTrigger>
        <TabsTrigger value="providers">{text("providers")}</TabsTrigger>
        <TabsTrigger value="management">{text("management")}</TabsTrigger>
      </TabsList>
      {(["git", "providers"] as const).map((kind) => (
        <TabsContent
          key={kind}
          value={kind}
          forceMount
          className="min-w-0 data-[state=inactive]:hidden"
        >
          <BackupBusinessPanel
            controller={controller}
            route={route}
            kind={kind}
            onManage={() => {
              setManagementHost(kind === "git" && controller.separateHost ? "git" : "local");
              setTab("management");
            }}
          />
        </TabsContent>
      ))}
      <TabsContent value="management" forceMount className="min-w-0 data-[state=inactive]:hidden">
        <BackupManagement
          controller={controller}
          host={managementHost}
          onHostChange={setManagementHost}
        />
      </TabsContent>
    </Tabs>
  );
}
