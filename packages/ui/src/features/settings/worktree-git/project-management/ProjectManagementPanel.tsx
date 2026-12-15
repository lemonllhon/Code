import { useMemo, useRef, useState } from "react";
import { FolderKanban, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { OptionSelect } from "@/components/ui/option-select.js";
import { SettingsSearchInput } from "@/features/settings/shell/SettingsSearchInput.js";
import {
  SettingsEmptyState,
  SettingsNotice,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  useProjectDeletionCommand,
  type RemoteDeletionStage,
} from "@/features/sidebar/hooks/useProjectDeletion.js";
import { useProjectNavigationActions } from "@/features/sidebar/hooks/useProjectNavigationActions.js";
import { useRemoteProjectDevices } from "@/features/remote-connection/hooks/useRemoteProjectDevices.js";
import { useOpenWorktreeSettings } from "@/features/settings/worktree-git/hooks/useOpenWorktreeSettings.js";
import type { SidebarProjectEditorTarget } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { useProjectManagementInventory } from "./useProjectManagementInventory.js";
import { useProjectManagementText } from "./projectManagementText.js";
import {
  ProjectManagementConfirmation,
  type ProjectManagementChange as Change,
  type PendingProjectManagementChange as PendingChange,
} from "./ProjectManagementConfirmation.js";

import {
  ProjectManagementRow,
  type ManagedProjectRow as ProjectRow,
} from "./ProjectManagementRow.js";
type View = "all" | "active" | "hidden" | "archived" | "review";
type Source = "anySource" | ProjectRow["kind"];
type Ordering = "name" | "activity" | "sessions";

const PAGE_SIZE = 50;
const views: View[] = ["all", "active", "hidden", "archived", "review"];
const sources: Source[] = ["anySource", "local", "remote", "mixed"];
const orders: Ordering[] = ["activity", "name", "sessions"];

export function ProjectManagementPanel({
  onCreate,
  onEdit,
}: {
  onCreate?: () => void;
  onEdit: (target: SidebarProjectEditorTarget) => void;
}) {
  const { locale } = useLCodeIntl();
  const text = useProjectManagementText();
  const { rows, loading, error, refresh } = useProjectManagementInventory();
  const navigate = useOpenWorktreeSettings();
  const changeProject = useProjectNavigationActions();
  const devices = useRemoteProjectDevices();
  const deleteProject = useProjectDeletionCommand({
    onReconnectRemoteWorkspace: devices?.reconnectWorkspace,
    forgetCommittedWorkspaceHistory: devices?.forgetCommittedWorkspaceHistory,
  });
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>("all");
  const [source, setSource] = useState<Source>("anySource");
  const [ordering, setOrdering] = useState<Ordering>("activity");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [pending, setPending] = useState<PendingChange>();
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<RemoteDeletionStage>();
  const [recordsOnly, setRecordsOnly] = useState(false);
  const [visibilityError, setVisibilityError] = useState("");
  const [offlineRemovals, setOfflineRemovals] = useState(0);
  const switching = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const collator = useMemo(() => new Intl.Collator(locale, { numeric: true }), [locale]);
  const date = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }), [locale]);

  const matched = useMemo(() => {
    const term = query.trim().toLocaleLowerCase(locale);
    return rows
      .filter((row) => view === "all" || (view === "review" ? row.review : row.state === view))
      .filter((row) => source === "anySource" || row.kind === source)
      .filter(
        (row) =>
          !term ||
          [row.name, row.deviceLabel, ...row.paths].some((value) =>
            value?.toLocaleLowerCase(locale).includes(term),
          ),
      )
      .sort((left, right) => {
        const name = collator.compare(left.name, right.name) || left.key.localeCompare(right.key);
        if (ordering === "sessions") return (right.sessions ?? -1) - (left.sessions ?? -1) || name;
        if (ordering === "activity")
          return (right.lastActiveAt ?? -1) - (left.lastActiveAt ?? -1) || name;
        return name;
      });
  }, [rows, view, source, query, ordering, locale, collator]);
  const visible = matched.slice(0, limit);
  const chosen = visible.filter((row) => selected.has(row.key));
  const reviewCount = rows.filter((row) => row.review).length;
  const archived = chosen.filter((row) => row.state === "archived");
  const current = chosen.filter((row) => row.state !== "archived");

  const resetSelection = () => {
    setLimit(PAGE_SIZE);
    setSelected(new Set());
  };

  function request(action: Change, targets: readonly ProjectRow[], control?: HTMLElement) {
    if (!targets.length) return;
    anchor.current = control ?? search.current;
    setOfflineRemovals(0);
    setRecordsOnly(false);
    // 基础项目与项目组合一同选中时，先处理组合，否则同目录依赖会阻止基础项目删除。
    const ordered =
      action === "delete"
        ? [...targets].sort((a, b) => Number(b.combination) - Number(a.combination))
        : targets;
    setPending({ action, rows: ordered });
  }

  async function applyChange() {
    if (!pending || switching.current) return;
    switching.current = true;
    setBusy(true);
    const blocked: ProjectRow[] = [];
    const failures = new Map<string, string>();
    const succeeded = new Set<string>();
    let offlineCount = 0;
    try {
      // 确认后只遍历已冻结的项目标识。失败时保留同一批次的未成功项。
      for (const row of pending.rows) {
        setStage(undefined);
        try {
          if (pending.action === "delete") {
            const outcome = await deleteProject(row.target, {
              archived: row.state === "archived",
              fromManagement: true,
              recordsOnly,
              onStage: setStage,
            });
            if (outcome === "cancelled") break;
            if (outcome || recordsOnly) offlineCount++;
          } else {
            await changeProject(row.target, pending.action, true);
          }
          succeeded.add(row.key);
        } catch (error) {
          blocked.push(row);
          failures.set(row.key, error instanceof Error ? error.message : String(error));
        }
      }
      setSelected((previous) => new Set([...previous].filter((key) => !succeeded.has(key))));
      setPending(blocked.length ? { ...pending, rows: blocked, failures } : undefined);
      setOfflineRemovals((previous) => previous + offlineCount);
    } finally {
      switching.current = false;
      setStage(undefined);
      setBusy(false);
    }
  }

  async function changeVisibility(row: ProjectRow) {
    if (switching.current) return;
    switching.current = true;
    setBusy(true);
    setVisibilityError("");
    try {
      await changeProject(row.target, row.state === "hidden" ? "show" : "hide", true);
    } catch {
      setVisibilityError(row.name);
    } finally {
      switching.current = false;
      setBusy(false);
    }
  }

  return (
    <section data-testid="project-management" className="w-full min-w-0 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="text-ui-sm text-foreground-subtle">{text("introduction")}</p>
        {onCreate && (
          <Button size="sm" onClick={onCreate} data-testid="project-management-create">
            <Plus aria-hidden />
            {text("create")}
          </Button>
        )}
      </div>
      {reviewCount > 0 && view !== "review" && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setQuery("");
            setSource("anySource");
            setView("review");
            resetSelection();
          }}
        >
          {text("review")} · {reviewCount}
        </Button>
      )}
      <div className="grid min-w-0 gap-2 md:grid-cols-[minmax(0,1fr)_auto]">
        <SettingsSearchInput
          type="text"
          value={query}
          ref={search}
          data-testid="project-management-search"
          aria-label={text("search")}
          placeholder={text("search")}
          onClear={() => {
            setQuery("");
            resetSelection();
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            resetSelection();
          }}
        />
        <div className="flex min-w-0 flex-wrap gap-2">
          <OptionSelect
            label={text("filter")}
            value={view}
            options={views.map((value) => ({
              value,
              label:
                value === "review" && reviewCount ? text(value) + " · " + reviewCount : text(value),
            }))}
            onChange={(value) => {
              setView(value as View);
              resetSelection();
            }}
            testId="project-management-filter"
          />
          <OptionSelect
            label={text("source")}
            value={source}
            options={sources.map((value) => ({ value, label: text(value) }))}
            onChange={(value) => {
              setSource(value as Source);
              resetSelection();
            }}
            testId="project-management-source"
          />
          <OptionSelect
            label={text("sort")}
            value={ordering}
            options={orders.map((value) => ({ value, label: text(value) }))}
            onChange={(value) => {
              setOrdering(value as Ordering);
              resetSelection();
            }}
            testId="project-management-sort"
          />
        </div>
      </div>
      {visibilityError && (
        <SettingsNotice tone="destructive" role="alert">
          {text("hideFailed")} · {visibilityError}
        </SettingsNotice>
      )}
      {offlineRemovals > 0 && (
        <SettingsNotice tone="neutral" role="status">
          {text(recordsOnly ? "recordsRemoved" : "offlineRemoved")} · {offlineRemovals}
        </SettingsNotice>
      )}
      {loading ? (
        <SettingsEmptyState role="status" description={text("loading")} />
      ) : error && !rows.length ? (
        <SettingsNotice
          tone="destructive"
          role="alert"
          action={
            <Button size="sm" variant="outline" onClick={() => void refresh()}>
              {text("retry")}
            </Button>
          }
        >
          {text("loadFailed")}
        </SettingsNotice>
      ) : !visible.length ? (
        <SettingsEmptyState icon={<FolderKanban />} description={text("empty")} />
      ) : (
        <div className="min-w-0 overflow-hidden rounded-xl border border-card-border bg-card">
          <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/70 bg-surface/60 px-3.5 py-2">
            <Checkbox
              checked={
                chosen.length === visible.length ? true : chosen.length ? "indeterminate" : false
              }
              disabled={busy}
              data-testid="project-management-select-all"
              aria-label={text("selectAll")}
              onCheckedChange={(value) =>
                setSelected(value === true ? new Set(visible.map((row) => row.key)) : new Set())
              }
            />
            <span className="me-auto text-ui-sm text-foreground-subtle">
              {chosen.length
                ? text("selected") + " · " + chosen.length
                : text("projectCount") + " · " + matched.length}
            </span>
            {current.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                data-testid="project-management-archive-selected"
                onClick={(event) => request("archive", current, event.currentTarget)}
              >
                {text("archive")} · {current.length}
              </Button>
            )}
            {archived.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                data-testid="project-management-restore-selected"
                onClick={(event) => request("restore", archived, event.currentTarget)}
              >
                {text("restore")} · {archived.length}
              </Button>
            )}
            {chosen.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                className="text-destructive hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
                disabled={busy}
                data-testid="project-management-delete-selected"
                onClick={(event) => request("delete", chosen, event.currentTarget)}
              >
                <Trash2 aria-hidden />
                {text("delete")} · {chosen.length}
              </Button>
            )}
          </div>
          <ul className="divide-y divide-border/70">
            {visible.map((row) => (
              <ProjectManagementRow
                key={row.key}
                row={row}
                busy={busy}
                selected={selected.has(row.key)}
                date={date}
                onSelect={(checked) =>
                  setSelected((previous) => {
                    const next = new Set(previous);
                    if (checked) next.add(row.key);
                    else next.delete(row.key);
                    return next;
                  })
                }
                onEdit={() => onEdit(row.target)}
                onWorktrees={() => navigate(row.target)}
                onVisibility={() => void changeVisibility(row)}
                onArchiveOrRestore={() =>
                  request(row.state === "archived" ? "restore" : "archive", [row])
                }
                onDelete={(control) => request("delete", [row], control)}
              />
            ))}
          </ul>
          {visible.length < matched.length && (
            <div className="flex justify-center border-t border-border p-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setLimit((value) => value + PAGE_SIZE)}
              >
                {text("more")}
              </Button>
            </div>
          )}
        </div>
      )}
      <ProjectManagementConfirmation
        pending={pending}
        busy={busy}
        stage={stage}
        recordsOnly={recordsOnly}
        onRecordsOnlyChange={setRecordsOnly}
        anchor={anchor}
        fallback={search}
        onClose={() => setPending(undefined)}
        onConfirm={() => void applyChange()}
      />
    </section>
  );
}
