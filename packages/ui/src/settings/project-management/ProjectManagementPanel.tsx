import { useMemo, useRef, useState } from "react";
import { Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Input } from "@/components/ui/input.js";
import { OptionSelect } from "@/components/ui/option-select.js";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { useProjectNavigationActions } from "@/hooks/useProjectNavigationActions.js";
import { useOpenWorktreeSettings } from "@/hooks/useOpenWorktreeSettings.js";
import type { SidebarProjectEditorTarget } from "@/hooks/useSidebarOrganization.js";
import { useProjectManagementInventory } from "./useProjectManagementInventory.js";
import { useProjectManagementText } from "./projectManagementText.js";

import {
  ProjectManagementRow,
  type ManagedProjectRow as ProjectRow,
} from "./ProjectManagementRow.js";
type Change = "archive" | "restore";
type View = "all" | "active" | "hidden" | "archived" | "review";
type Source = "anySource" | ProjectRow["kind"];
type Ordering = "name" | "activity" | "sessions";
type PendingChange = { action: Change; rows: readonly ProjectRow[]; failed?: boolean };

const PAGE_SIZE = 50;
const views: View[] = ["all", "active", "hidden", "archived", "review"];
const sources: Source[] = ["anySource", "local", "remote", "mixed"];
const orders: Ordering[] = ["activity", "name", "sessions"];

function canApply(action: Change, row: ProjectRow) {
  return action === "archive" ? row.state !== "archived" : row.state === "archived";
}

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
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>("all");
  const [source, setSource] = useState<Source>("anySource");
  const [ordering, setOrdering] = useState<Ordering>("activity");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [pending, setPending] = useState<PendingChange>();
  const [busy, setBusy] = useState(false);
  const [visibilityError, setVisibilityError] = useState("");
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
  const archived = chosen.filter((row) => canApply("restore", row));
  const current = chosen.filter((row) => canApply("archive", row));

  const resetSelection = () => {
    setLimit(PAGE_SIZE);
    setSelected(new Set());
  };

  function request(action: Change, targets: readonly ProjectRow[], control?: HTMLElement) {
    if (!targets.length) return;
    anchor.current = control ?? search.current;
    setPending({ action, rows: targets });
  }

  async function applyChange() {
    if (!pending || switching.current) return;
    switching.current = true;
    setBusy(true);
    const blocked: ProjectRow[] = [];
    const succeeded = new Set<string>();
    try {
      // 确认后只遍历已冻结的项目标识。失败时保留同一批次的未成功项。
      for (const row of pending.rows) {
        try {
          await changeProject(row.target, pending.action, true);
          succeeded.add(row.key);
        } catch {
          blocked.push(row);
        }
      }
      setSelected((previous) => new Set([...previous].filter((key) => !succeeded.has(key))));
      setPending(blocked.length ? { ...pending, rows: blocked, failed: true } : undefined);
    } finally {
      switching.current = false;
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
      <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="relative min-w-0">
          <Search
            aria-hidden
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-foreground-subtle"
          />
          <Input
            value={query}
            ref={search}
            data-testid="project-management-search"
            aria-label={text("search")}
            placeholder={text("search")}
            className="w-full ps-9"
            onChange={(event) => {
              setQuery(event.target.value);
              resetSelection();
            }}
          />
        </div>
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
        <p role="alert" className="text-ui-sm text-destructive">
          {text("hideFailed")} · {visibilityError}
        </p>
      )}
      {loading ? (
        <p role="status" className="py-6 text-ui-sm text-foreground-subtle">
          {text("loading")}
        </p>
      ) : error && !rows.length ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 py-4 text-ui-sm text-foreground-subtle"
        >
          {text("loadFailed")}
          <Button size="sm" variant="outline" onClick={() => void refresh()}>
            {text("retry")}
          </Button>
        </div>
      ) : !visible.length ? (
        <p className="rounded-xl border border-border px-4 py-8 text-center text-ui-sm text-foreground-subtle">
          {text("empty")}
        </p>
      ) : (
        <div className="min-w-0 rounded-xl border border-border">
          <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2 rounded-t-xl bg-surface px-3 py-2">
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
          </div>
          <ul className="divide-y divide-border border-t border-border">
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
      <AlertDialog
        open={Boolean(pending)}
        onOpenChange={(open) => !open && !busy && setPending(undefined)}
      >
        {pending && (
          <AlertDialogContent
            data-testid="project-management-confirm"
            aria-busy={busy}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (anchor.current?.isConnected ? anchor.current : search.current)?.focus();
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>
                {text(pending.action)} · {pending.rows.length}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {text(pending.action === "archive" ? "archiveNote" : "restoreNote")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {pending.failed && (
              <p role="alert" className="text-ui-sm text-destructive">
                {text("failed")}
              </p>
            )}
            <ul className="max-h-40 space-y-1 overflow-auto rounded-lg bg-surface p-2 text-ui-sm">
              {pending.rows.map((row) => (
                <li key={row.key} className="wrap-anywhere">
                  {row.name} · {row.deviceLabel || row.paths[0] || text(row.kind)}
                </li>
              ))}
            </ul>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>
                {text(pending.failed ? "close" : "cancel")}
              </AlertDialogCancel>
              <Button
                disabled={busy}
                data-testid="project-management-confirm-submit"
                onClick={() => void applyChange()}
              >
                {text(busy ? "processing" : pending.failed ? "retry" : pending.action)}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </section>
  );
}
