import { useState } from "react";
import type { WorktreeBinding } from "@lcode/services";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useProjectExecutionPolicy } from "@/features/settings/worktree-git/hooks/useProjectExecutionPolicy.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from "@/components/ui/select.js";
import { SettingsGroupCard, SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
export function WorktreeNameEditor({
  binding,
  pending,
  onSave,
}: {
  binding: WorktreeBinding;
  pending: boolean;
  onSave(id: string, name: string): Promise<boolean>;
}) {
  const { intl } = useLCodeIntl();
  const [name, setName] = useState(binding.displayName ?? binding.branch);
  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      <Input
        className="min-w-0 flex-1 basis-28"
        aria-label={intl.formatMessage({ id: "settings.worktrees.name" })}
        value={name}
        maxLength={120}
        disabled={pending}
        onChange={(event) => setName(event.target.value)}
      />
      <Button
        variant="outline"
        disabled={
          pending || !name.trim() || name.trim() === (binding.displayName ?? binding.branch)
        }
        onClick={() => void onSave(binding.id, name.trim())}
      >
        {intl.formatMessage({ id: "common.save" })}
      </Button>
    </div>
  );
}

export function EnvironmentPolicySettings({ project }: { project: WorkspaceTabState }) {
  const { intl } = useLCodeIntl();
  const { policy, loading, update } = useProjectExecutionPolicy(
    project.workspacePath,
    project.workspaceIdentity,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <section className="space-y-3" data-testid="environment-policy-settings">
      <SettingsGroupCard>
        <SettingsRow
          label={intl.formatMessage({ id: "runtimeEnvironment.policy" })}
          description={intl.formatMessage({ id: "runtimeEnvironment.policyHint" })}
          controlLayout="wide"
          control={
            <Select
              value={policy.environmentPreference}
              disabled={loading || pending}
              onValueChange={(value) => {
                setPending(true);
                setError(undefined);
                void update({
                  projectExecutionPreferences: {
                    [project.workspaceIdentity?.trim() || project.workspacePath]: {
                      environmentPolicy: value as "inherit" | "managed" | "local",
                    },
                  },
                })
                  .catch((reason) => setError(String(reason)))
                  .finally(() => setPending(false));
              }}
            >
              <SelectTrigger
                size="lg"
                className="w-full"
                aria-label={intl.formatMessage({ id: "runtimeEnvironment.policy" })}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(["inherit", "local", "managed"] as const).map((value) => (
                  <SelectItem key={value} value={value}>
                    {intl.formatMessage({ id: `runtimeEnvironment.policy.${value}` })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </SettingsGroupCard>
      {error ? (
        <SettingsNotice tone="destructive" role="alert">
          {error}
        </SettingsNotice>
      ) : null}
    </section>
  );
}
