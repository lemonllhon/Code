import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import {
  sidebarEntryKey,
  sidebarEntryRefSchema,
  sidebarOrganizationSchema,
  type SidebarEntryRef,
  type SidebarMutation,
  type SidebarOrganization,
  type SidebarOrganizationRequest,
  type SidebarOrganizationResult,
} from "@lcode/shared";
import { useBaseWorkspaceServices } from "./useWorkspaceServices.js";
import {
  createSidebarOrganizationStore,
  type SidebarOrganizationDialog,
  type SidebarUnconfirmedSubmission,
} from "@/store/sidebarOrganizationStore.js";
import {
  invertSidebarMutations,
  normalizeSidebarMoveSelection,
} from "@/lib/sidebarOrganization.js";
import { toast } from "@/components/ui/toast.js";
import {
  SidebarOrganizationReceiptMissingError,
  submitSidebarOrganization,
} from "./sidebarOrganizationCommands.js";
import { useSidebarText } from "@/WorkspaceSidebar/sidebarText.js";

export interface SidebarCatalogItem {
  ref: SidebarEntryRef;
  label: string;
  detail: string;
  naturalParent?: SidebarEntryRef;
  available?: boolean;
}
export interface SidebarProjectEditorTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  remoteTarget?: import("@lcode/shared").RemoteTarget;
  localProjectId?: string;
  executionSetId?: string;
  label: string;
}
type SubmissionOutcome = "applied" | "conflict" | "failed" | "unconfirmed" | "blocked";
interface RunOptions {
  reconcile?: boolean;
  onApplied?: () => void;
}
interface SubmissionOptions extends RunOptions {
  dialog?: SidebarOrganizationDialog;
  defaultTargetEdited?: boolean;
}
interface OrganizationContext {
  isDesktop: boolean;
  snapshot: SidebarOrganization;
  writable: boolean;
  pending: boolean;
  error: string | null;
  run(mutations: SidebarMutation[], options?: RunOptions): Promise<boolean>;
  submit(
    request: SidebarOrganizationRequest,
    options?: SubmissionOptions,
  ): Promise<SubmissionOutcome>;
  undo(): void;
  canUndo: boolean;
  dialog: SidebarOrganizationDialog | null;
  unconfirmed: SidebarUnconfirmedSubmission | null;
  showDialog(value: SidebarOrganizationDialog | null, expected?: SidebarOrganizationDialog): void;
  catalog: SidebarCatalogItem[];
  setCatalog(items: SidebarCatalogItem[]): void;
  sectionFor(entry: SidebarEntryRef): string | null;
  batch: boolean;
  setBatch(value: boolean): void;
  selected: SidebarEntryRef[];
  retainVisibleSelection(root: HTMLElement): void;
  select(entry: SidebarEntryRef, extend?: boolean): void;
  target(entry: SidebarEntryRef): void;
  projectEditor: SidebarProjectEditorTarget | null;
  editProject(
    target: SidebarProjectEditorTarget | null,
    expected?: SidebarProjectEditorTarget,
  ): void;
  scopeTarget: Extract<SidebarEntryRef, { kind: "task" }> | null;
  inspectScope(target: Extract<SidebarEntryRef, { kind: "task" }> | null): void;
}
const Context = createContext<OrganizationContext | null>(null);
export const useSidebarOrganization = () => useContext(Context);

function visibleSidebarEntries(root: ParentNode) {
  return [...root.querySelectorAll<HTMLElement>("[data-sidebar-ref]")]
    .filter((node) => node.getClientRects().length)
    .flatMap((node) => {
      try {
        return [sidebarEntryRefSchema.parse(JSON.parse(node.dataset.sidebarRef!))];
      } catch {
        return [];
      }
    });
}

export function SidebarOrganizationProvider({
  children,
  isDesktop = false,
}: {
  children: ReactNode;
  isDesktop?: boolean;
}) {
  const service = useBaseWorkspaceServices().sidebarOrganizationService;
  const store = useMemo(createSidebarOrganizationStore, [service]);
  const state = useStore(store);
  const text = useSidebarText();
  const textRef = useRef(text);
  textRef.current = text;
  const [dialog, setDialog] = useState<SidebarOrganizationDialog | null>(null);
  const [projectEditor, setProjectEditor] = useState<SidebarProjectEditorTarget | null>(null);
  // 中文依据：已提交命令可以在关闭后完成；旧回调只能关闭它原先的视图，不能关闭用户后来打开的编辑器。
  const showDialog = useCallback(
    (value: SidebarOrganizationDialog | null, expected?: SidebarOrganizationDialog) => {
      const { unconfirmed } = store.getState();
      // 关闭视图不丢弃仍可能落盘的请求。再次进入分区写入入口时优先恢复这份草稿。
      const next = value && unconfirmed && value.type !== "target" ? unconfirmed.dialog : value;
      setDialog((current) => (expected === undefined || current === expected ? next : current));
    },
    [store],
  );
  const editProject = useCallback(
    (value: SidebarProjectEditorTarget | null, expected?: SidebarProjectEditorTarget) =>
      setProjectEditor((current) =>
        expected === undefined || current === expected ? value : current,
      ),
    [],
  );
  const [scopeTarget, inspectScope] = useState<Extract<SidebarEntryRef, { kind: "task" }> | null>(
    null,
  );
  const [catalog, setCatalog] = useState<SidebarCatalogItem[]>([]);
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  const [batch, setBatch] = useState(false);
  const [selected, setSelected] = useState<SidebarEntryRef[]>([]);
  const selectionAnchor = useRef<SidebarEntryRef | null>(null);
  const retainVisibleSelection = useCallback((root: HTMLElement) => {
    const visibleKeys = new Set(visibleSidebarEntries(root).map(sidebarEntryKey));
    if (selectionAnchor.current && !visibleKeys.has(sidebarEntryKey(selectionAnchor.current)))
      selectionAnchor.current = null;
    setSelected((current) => {
      const visible = current.filter((entry) => visibleKeys.has(sidebarEntryKey(entry)));
      return visible.length === current.length ? current : visible;
    });
  }, []);
  const [inverse, setInverse] = useState<{ revision: number; mutations: SidebarMutation[] } | null>(
    null,
  );
  useEffect(() => {
    let active = true;
    if (!service) {
      store.setState({ error: textRef.current("unavailable") });
      return;
    }
    const accept = (input: SidebarOrganization) => {
      if (!active) return;
      const parsed = sidebarOrganizationSchema.safeParse(input);
      if (parsed.success) store.getState().accept(parsed.data);
      else store.setState({ error: textRef.current("unavailable"), ready: false });
    };
    const subscription = service.onDidChange(accept);
    void service
      .getSnapshot()
      .then(accept)
      .catch(() => {
        if (active) store.setState({ error: textRef.current("unavailable"), ready: false });
      });
    return () => {
      active = false;
      subscription.dispose();
    };
  }, [service, store]);
  const submit = useCallback(
    async (
      request: SidebarOrganizationRequest,
      { reconcile = false, dialog, defaultTargetEdited, onApplied }: SubmissionOptions = {},
    ): Promise<SubmissionOutcome> => {
      const current = store.getState();
      if (!service || !current.ready || current.pending || current.error) return "blocked";
      const previous = current.unconfirmed;
      const resuming = previous?.request.operationId === request.operationId;
      if (dialog && previous && !resuming) return "blocked";
      if (dialog && !resuming && request.expectedRevision !== current.snapshot.revision)
        return "conflict";
      const base = resuming ? previous.base : current.snapshot;
      // 直接操作可能还要更新本端偏好。确认时延续原请求的完成动作，避免要求用户重新选择。
      const complete = resuming ? previous.onApplied : onApplied;
      store.setState({ pending: true });
      const { expectedRevision: baseRevision, mutations } = request;
      try {
        let result: SidebarOrganizationResult;
        try {
          result = await submitSidebarOrganization(service, request);
          if (
            result.status === "conflict" &&
            reconcile &&
            mutations.every((mutation) => mutation.type === "import" || mutation.type === "forget")
          ) {
            // 只允许已确认删除的引用清理、一次性导入重放；用户移动和撤销仍严格拒绝冲突。
            result = await submitSidebarOrganization(service, {
              operationId: crypto.randomUUID(),
              expectedRevision: result.snapshot.revision,
              mutations,
            });
          }
          store.getState().accept(sidebarOrganizationSchema.parse(result.snapshot));
        } catch (error) {
          let snapshotRead = false;
          try {
            store.getState().accept(sidebarOrganizationSchema.parse(await service.getSnapshot()));
            snapshotRead = true;
          } catch {
            /* 保留最后一次确认的快照。 */
          }
          const { snapshot } = store.getState();
          const freshSectionId =
            dialog && (dialog.type === "create" || dialog.type === "split")
              ? mutations.find((mutation) => mutation.type === "create")?.section.id
              : undefined;
          // 创建使用本草稿独有的 ID，且成员与分区原子保存。回执丢失时，权威快照里的该 ID 可确认整个批次。
          if (
            !freshSectionId ||
            snapshot.revision <= baseRevision ||
            !snapshot.sections.some((section) => section.id === freshSectionId)
          ) {
            if (
              dialog &&
              (!(error instanceof SidebarOrganizationReceiptMissingError) ||
                !snapshotRead ||
                snapshot.revision !== baseRevision)
            ) {
              store.setState({
                unconfirmed: { dialog, request, base, defaultTargetEdited, onApplied: complete },
              });
              if (dialog.type === "undo") toast(textRef.current("undoUnconfirmed"));
              if (dialog.type === "confirmPreviousSubmission")
                toast(textRef.current("actionUnconfirmed"));
              return "unconfirmed";
            }
            if (resuming) store.setState({ unconfirmed: null });
            toast(textRef.current("failed"), { variant: "warning" });
            if (dialog) return "failed";
            return "unconfirmed";
          }
          result = { status: "applied", appliedRevision: baseRevision + 1, snapshot };
        }
        if (resuming) store.setState({ unconfirmed: null });
        if (result.status === "rejected") {
          toast(textRef.current("sectionLimitReached"), { variant: "warning" });
          return "failed";
        }
        if (result.status === "conflict") {
          toast(textRef.current("conflict"));
          setInverse(null);
          return "conflict";
        }
        const appliedRevision = result.appliedRevision ?? result.snapshot.revision;
        // 原地移动保持版本和现有撤销。回执若带回更晚的快照，本操作的反向草稿不能覆盖并发修改。
        if (dialog?.type === "undo") setInverse(null);
        else if (
          !reconcile &&
          base.revision === baseRevision &&
          appliedRevision === baseRevision + 1 &&
          appliedRevision === store.getState().snapshot.revision
        )
          setInverse({
            revision: appliedRevision,
            mutations: invertSidebarMutations(base, mutations),
          });
        complete?.();
        return "applied";
      } finally {
        store.setState({ pending: false });
      }
    },
    [service, store],
  );
  const run = useCallback(
    async (mutations: SidebarMutation[], { reconcile = false, onApplied }: RunOptions = {}) => {
      const { snapshot, unconfirmed } = store.getState();
      if (!reconcile && unconfirmed) {
        showDialog(unconfirmed.dialog);
        return false;
      }
      const result = await submit(
        {
          operationId: crypto.randomUUID(),
          expectedRevision: snapshot.revision,
          mutations: mutations.map((mutation) =>
            mutation.type === "move"
              ? {
                  ...mutation,
                  entries: normalizeSidebarMoveSelection(
                    mutation.entries,
                    snapshot,
                    catalogRef.current,
                  ),
                }
              : mutation,
          ),
        },
        {
          reconcile,
          onApplied,
          dialog: reconcile ? undefined : { type: "confirmPreviousSubmission" },
        },
      );
      return result === "applied";
    },
    [showDialog, store, submit],
  );
  const value: OrganizationContext = {
    isDesktop,
    snapshot: state.snapshot,
    writable: state.ready && !state.pending && !state.error,
    pending: state.pending,
    error: state.error,
    run,
    submit,
    dialog,
    unconfirmed: state.unconfirmed,
    projectEditor,
    editProject,
    scopeTarget,
    inspectScope,
    showDialog,
    catalog,
    setCatalog,
    batch,
    setBatch: (next) => {
      setBatch(next);
      if (!next) {
        setSelected([]);
        selectionAnchor.current = null;
      }
    },
    selected,
    retainVisibleSelection,
    select: (entry, extend) => {
      const root = document.querySelector('[data-testid="unified-sidebar-tree"]');
      const visible = root ? visibleSidebarEntries(root) : [];
      const anchorIndex = visible.findIndex(
        (item) =>
          selectionAnchor.current &&
          sidebarEntryKey(item) === sidebarEntryKey(selectionAnchor.current),
      );
      const index = visible.findIndex((item) => sidebarEntryKey(item) === sidebarEntryKey(entry));
      if (extend && anchorIndex >= 0 && index >= 0)
        setSelected((items) => [
          ...new Map(
            [
              ...items,
              ...visible.slice(Math.min(anchorIndex, index), Math.max(anchorIndex, index) + 1),
            ].map((item) => [sidebarEntryKey(item), item]),
          ).values(),
        ]);
      else {
        selectionAnchor.current = entry;
        setSelected((items) =>
          items.some((item) => sidebarEntryKey(item) === sidebarEntryKey(entry))
            ? items.filter((item) => sidebarEntryKey(item) !== sidebarEntryKey(entry))
            : [...items, entry],
        );
      }
    },
    target: (entry) => {
      if (batch)
        setSelected((items) =>
          items.some((item) => sidebarEntryKey(item) === sidebarEntryKey(entry)) ? items : [entry],
        );
    },
    sectionFor: (entry) =>
      state.snapshot.sections.find((section) =>
        section.entries.some((item) => sidebarEntryKey(item) === sidebarEntryKey(entry)),
      )?.id ?? null,
    canUndo: Boolean(!state.unconfirmed && inverse?.revision === state.snapshot.revision),
    undo: () => {
      if (!inverse || inverse.revision !== store.getState().snapshot.revision) return;
      // 直接撤销也保留原请求给整理菜单恢复，确认成功后由提交路径消费撤销记录。
      void submit(
        {
          operationId: crypto.randomUUID(),
          expectedRevision: inverse.revision,
          mutations: inverse.mutations,
        },
        { dialog: { type: "undo" } },
      );
    },
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
