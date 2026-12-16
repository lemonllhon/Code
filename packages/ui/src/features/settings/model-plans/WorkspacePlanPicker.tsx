import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogTrigger,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { usePlanLabels, type PlanProps } from "./PlanControls.js";

export function WorkspacePlanPicker({
  workspacePath,
  workspaceIdentity,
  state,
  onChange,
  testId,
}: PlanProps & { workspacePath: string; workspaceIdentity?: string; testId: string }) {
  const t = usePlanLabels();
  const current = state.projects[workspaceIdentity?.trim() || workspacePath] ?? "";
  const [open, setOpen] = useState(false);
  const [original, setOriginal] = useState(current);
  const [selected, setSelected] = useState(current);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const options = [{ id: "", name: t("none") }, ...state.plans];
  async function apply() {
    setBusy(true);
    setFailed(false);
    try {
      await onChange({
        type: "project",
        workspacePath,
        workspaceIdentity,
        expectedId: original || null,
        id: selected || undefined,
      });
      setOpen(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (next) {
          setOriginal(current);
          setSelected(current);
          setFailed(false);
        }
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          size="lg"
          variant="outline"
          data-testid={testId}
          className="w-full min-w-0 justify-between sm:w-auto sm:min-w-60 sm:max-w-96"
        >
          <span className="truncate">
            {state.plans.find((plan) => plan.id === current)?.name ?? t("none")}
          </span>
          <ChevronDown aria-hidden="true" className="shrink-0" />
        </Button>
      </DialogTrigger>
      <DialogContent className="flex flex-col overflow-hidden sm:max-w-lg" showCloseButton={!busy}>
        <DialogHeader className="pr-8">
          <DialogTitle>{t("project")}</DialogTitle>
          <DialogDescription>{t("projectDescription")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <fieldset disabled={busy} className="min-w-0 space-y-1">
            {options.map((option) => (
              <label
                key={option.id}
                className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-ui-base hover:bg-hover has-checked:bg-selected"
              >
                <input
                  type="radio"
                  name="workspace-plan"
                  value={option.id}
                  checked={selected === option.id}
                  onChange={() => setSelected(option.id)}
                  className="size-4 shrink-0 accent-brand"
                />
                <span className="min-w-0 wrap-anywhere">{option.name}</span>
              </label>
            ))}
          </fieldset>
        </DialogBody>
        {failed && (
          <SettingsNotice tone="destructive" role="alert">
            {t("error")}
          </SettingsNotice>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
            {t("cancel")}
          </Button>
          <Button
            type="button"
            disabled={busy || selected === current}
            onClick={() => void apply()}
          >
            {t("apply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
