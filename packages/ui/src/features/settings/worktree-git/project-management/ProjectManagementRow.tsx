import { useRef } from "react";
import { Archive, Ellipsis, Folder, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { WorkspacePathDetails } from "@/features/sidebar/tree/WorkspacePathDetails.js";
import { ProjectSourceIcon } from "@/features/sidebar/ProjectSourceIcon.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import type { useProjectManagementInventory } from "./useProjectManagementInventory.js";
import { useProjectManagementText } from "./projectManagementText.js";

export type ManagedProjectRow = ReturnType<typeof useProjectManagementInventory>["rows"][number];

export function ProjectManagementRow({
  row,
  busy,
  selected,
  date,
  onSelect,
  onEdit,
  onWorktrees,
  onVisibility,
  onArchiveOrRestore,
  onDelete,
}: {
  row: ManagedProjectRow;
  busy: boolean;
  selected: boolean;
  date: Intl.DateTimeFormat;
  onSelect(selected: boolean): void;
  onEdit(): void;
  onWorktrees(): void;
  onVisibility(): void;
  onArchiveOrRestore(): void;
  onDelete(control?: HTMLElement): void;
}) {
  const text = useProjectManagementText();
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const metadata = [
    text(row.kind),
    row.deviceLabel,
    row.combination ? text("combination") : null,
    row.offline ? text("offline") : null,
    row.state !== "active" ? text(row.state) : null,
  ].filter(Boolean);
  const canManageWorktree = row.state !== "archived";
  return (
    <li
      key={row.key}
      data-testid="project-management-row"
      data-project-id={row.target.localProjectId}
      data-project-state={row.state}
      data-project-kind={row.kind}
      className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 px-3.5 py-3 transition-colors hover:bg-hover/40 sm:grid-cols-[auto_minmax(0,1fr)_minmax(5rem,auto)_auto] sm:items-center"
    >
      <Checkbox
        checked={selected}
        disabled={busy}
        data-testid="project-management-select"
        aria-label={text("select") + " · " + row.name}
        className="mt-1 sm:mt-0"
        onCheckedChange={(value) => onSelect(value === true)}
      />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <ProjectSourceIcon kind={row.kind} />
          <span className="min-w-0 wrap-anywhere text-ui-base font-medium text-foreground">
            {row.name}
          </span>
          {row.state !== "active" ? (
            <SettingsStatusBadge tone={row.state === "archived" ? "neutral" : "warning"}>
              {text(row.state)}
            </SettingsStatusBadge>
          ) : null}
          {row.offline ? (
            <SettingsStatusBadge tone="destructive">{text("offline")}</SettingsStatusBadge>
          ) : null}
        </div>
        <div className="mt-0.5 text-ui-sm text-foreground-subtle">{metadata.join(" · ")}</div>
        {row.paths.length > 0 && (
          <WorkspacePathDetails
            label={text("folders")}
            paths={row.paths}
            trigger={
              <Button
                variant="ghost"
                size="sm"
                className="h-auto min-h-6 max-w-full justify-start gap-1 px-0 text-start font-mono text-ui-sm text-foreground-subtle hover:bg-transparent hover:text-foreground"
                aria-label={text("folders") + " · " + row.name}
              >
                <Folder aria-hidden className="size-3.5 shrink-0" />
                <span className="min-w-0 truncate">{row.paths[0]}</span>
                {row.paths.length > 1 && <span className="shrink-0">+{row.paths.length - 1}</span>}
              </Button>
            }
          />
        )}
        {row.review && <p className="mt-0.5 text-ui-sm text-warning">{text(row.review)}</p>}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            ref={menuTrigger}
            className="col-start-3 row-start-1 sm:col-start-4"
            disabled={busy}
            aria-label={text("actions") + " · " + row.name}
            data-testid="project-management-row-actions"
          >
            <Ellipsis aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onEdit()}>{text("edit")}</DropdownMenuItem>
          {canManageWorktree && (
            <DropdownMenuItem onSelect={() => onWorktrees()}>{text("worktrees")}</DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {row.state !== "archived" && (
            <DropdownMenuItem onSelect={() => onVisibility()}>
              {text(row.state === "hidden" ? "show" : "hide")}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => onArchiveOrRestore()}>
            {row.state === "archived" ? <RotateCcw aria-hidden /> : <Archive aria-hidden />}
            {text(row.state === "archived" ? "restore" : "archive")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => onDelete(menuTrigger.current ?? undefined)}
          >
            <Trash2 aria-hidden />
            {text("deleteProject")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="col-start-2 row-start-2 space-y-0.5 text-ui-sm text-foreground-subtle sm:col-start-3 sm:row-start-1 sm:text-end">
        <div data-testid="project-management-sessions">
          {text("sessions")} · {row.sessions ?? "—"}
        </div>
        <div>
          {row.lastActiveAt !== null
            ? date.format(row.lastActiveAt)
            : text(row.sessions === null ? "unknownActivity" : "neverActive")}
        </div>
      </div>
    </li>
  );
}
