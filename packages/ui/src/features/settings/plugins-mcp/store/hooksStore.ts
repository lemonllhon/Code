import { create } from "zustand";
import type { Hook, HookConfig } from "@lcode/shared";
import type { IHooksService } from "@lcode/services";
import { getWorkspaceKey } from "@/shared/lib/workspaceKey.js";

interface HooksStoreState {
  workspacePath: string | null;
  workspaceIdentity: string | null;
  loadedWorkspaceKey: string | null;
  hooks: Hook[];
  loading: boolean;
  saving: boolean;
  trustStoreCorrupt: boolean;
  error: string | null;
  operatingHookId: string | null;
  initialize: (
    workspacePath: string | undefined,
    workspaceIdentity: string | undefined,
    hooksService: IHooksService,
  ) => Promise<void>;
  /**
   * refresh 必须显式传入发起时的 target（path/identity/service 三元组）。
   * 旧签名只传 service，load 时才从 store 读 workspace——Trust 等待期间用户从
   * workspace A 切到 B 会形成「A 的 service + B 的 path/identity」，把 B 的列表
   * 污染成 A 的数据。现在三元组在调用点原子捕获，store 状态只用于漂移守卫。
   */
  refresh: (
    hooksService: IHooksService,
    target: { workspacePath?: string | null; workspaceIdentity?: string | null },
  ) => Promise<void>;
  addHook: (config: HookConfig, hooksService: IHooksService) => Promise<void>;
  updateHook: (id: string, config: HookConfig, hooksService: IHooksService) => Promise<void>;
  deleteHook: (id: string, hooksService: IHooksService) => Promise<void>;
  toggleHook: (id: string, enabled: boolean, hooksService: IHooksService) => Promise<void>;
  importHook: (id: string, hooksService: IHooksService) => Promise<void>;
}

type StoreSet = (state: Partial<HooksStoreState>) => void;
type StoreGet = () => HooksStoreState;

const HOOKS_USER_ONLY_WORKSPACE_KEY = "__user_only__";
const inflightLoads = new Map<string, Promise<void>>();
let hookMutationQueue: Promise<unknown> = Promise.resolve();

function enqueueHookMutation<T>(operation: () => Promise<T>): Promise<T> {
  // 修复依据：串行化所有 hooks 写操作，防止快速连续开关/编辑/导入彼此覆盖配置。
  const run = hookMutationQueue.then(operation, operation);
  hookMutationQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function resolveHooksTargetKey(
  workspacePath: string | null | undefined,
  workspaceIdentity?: string | null,
): string {
  const normalizedPath = workspacePath?.trim();
  const normalizedIdentity = workspaceIdentity?.trim();
  if (normalizedPath) {
    return getWorkspaceKey(normalizedPath, normalizedIdentity || null);
  }
  return normalizedIdentity || HOOKS_USER_ONLY_WORKSPACE_KEY;
}

// store 是单例，切换 workspace 后先发起的加载可能后到。任何异步结果写回 store 之前
// 都要比对发起时的 target key，否则旧 workspace 的 hooks 会覆盖当前投影，并被后续写操作落盘
// 到当前 workspace。
function currentWorkspaceKey(get: StoreGet): string {
  const { workspacePath, workspaceIdentity } = get();
  return resolveHooksTargetKey(workspacePath, workspaceIdentity);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function buildLCodeHookLocation(
  workspacePath: string | null,
  storageLevel: "user" | "project" = "user",
): Hook["location"] {
  return storageLevel === "project" && workspacePath
    ? {
        source: "zcode",
        scope: "project",
        directoryPath: "",
        projectPath: workspacePath,
      }
    : {
        source: "zcode",
        scope: "user",
        directoryPath: "",
      };
}

function isEditableHook(hook: Hook): boolean {
  return hook.editable ?? (!hook.location || hook.location.source === "zcode");
}

function hookFromConfig(config: HookConfig, workspacePath: string | null): Hook {
  return {
    id: `hook-${crypto.randomUUID()}`,
    event: config.event,
    matcher: config.matcher,
    type: config.type,
    command: config.command,
    ...(config.type === "process" ? { args: config.args ?? [] } : {}),
    ...(config.type === "command" && config.async !== undefined ? { async: config.async } : {}),
    ...(config.type === "command" && config.shell !== undefined ? { shell: config.shell } : {}),
    ...(config.statusMessage ? { statusMessage: config.statusMessage } : {}),
    timeout: config.timeout ?? 60,
    enabled: config.enabled ?? true,
    editable: true,
    custom: config.custom,
    location: buildLCodeHookLocation(workspacePath, config.storageLevel),
  };
}

function updateHookFromConfig(hook: Hook, config: HookConfig): Hook {
  return {
    ...hook,
    event: config.event,
    matcher: config.matcher,
    type: config.type,
    command: config.command,
    args: config.type === "process" ? (config.args ?? []) : undefined,
    async: config.type === "command" ? config.async : undefined,
    shell: config.type === "command" ? config.shell : undefined,
    statusMessage: config.statusMessage,
    timeout: config.timeout ?? 60,
    enabled: config.enabled ?? hook.enabled,
    custom: config.custom,
  };
}

async function loadCurrentHooks(get: StoreGet, set: StoreSet, hooksService: IHooksService) {
  const { workspacePath, workspaceIdentity } = get();
  const key = resolveHooksTargetKey(workspacePath, workspaceIdentity);
  const result = await hooksService.loadHooks({
    ...(workspacePath ? { workspacePath } : {}),
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  });
  if (currentWorkspaceKey(get) !== key) return;
  set({
    hooks: result.hooks,
    loadedWorkspaceKey: key,
    trustStoreCorrupt: Boolean(result.trustStoreCorrupt),
  });
}

async function persistHooks(
  hooks: Hook[],
  get: StoreGet,
  set: StoreSet,
  hooksService: IHooksService,
): Promise<void> {
  const { workspacePath, workspaceIdentity } = get();
  await hooksService.saveHooks({
    ...(workspacePath ? { workspacePath } : {}),
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    hooks,
  });
  await loadCurrentHooks(get, set, hooksService);
}

// 五个写操作共享同一条串行队列 → 乐观更新 → 持久化 → 回滚流程。
async function applyHookMutation(
  get: StoreGet,
  set: StoreSet,
  hooksService: IHooksService,
  buildUpdatedHooks: (currentHooks: Hook[]) => Hook[],
  operatingHookId?: string,
): Promise<void> {
  const capturedKey = currentWorkspaceKey(get);
  return enqueueHookMutation(async () => {
    if (currentWorkspaceKey(get) !== capturedKey) {
      throw new Error("Target workspace changed before hook mutation started");
    }
    const previousHooks = get().hooks;
    const updatedHooks = buildUpdatedHooks(previousHooks);
    set({
      hooks: updatedHooks,
      saving: true,
      error: null,
      ...(operatingHookId ? { operatingHookId } : {}),
    });
    try {
      await persistHooks(updatedHooks, get, set, hooksService);
      set({ operatingHookId: null, saving: false });
    } catch (error) {
      // 保存失败时若已切换 workspace，把捕获的旧 hooks 回滚进 store 会污染当前 workspace。
      set(
        currentWorkspaceKey(get) === capturedKey
          ? {
              hooks: previousHooks,
              operatingHookId: null,
              saving: false,
              error: errorMessage(error),
            }
          : { operatingHookId: null, saving: false },
      );
      throw error;
    }
  });
}

export const useHooksStore = create<HooksStoreState>((set, get) => ({
  workspacePath: null,
  workspaceIdentity: null,
  loadedWorkspaceKey: null,
  hooks: [],
  loading: false,
  saving: false,
  trustStoreCorrupt: false,
  error: null,
  operatingHookId: null,

  initialize: async (workspacePath, workspaceIdentity, hooksService) => {
    const normalizedPath = workspacePath?.trim() || null;
    const normalizedIdentity = workspaceIdentity?.trim() || null;
    set({ workspacePath: normalizedPath, workspaceIdentity: normalizedIdentity });
    const key = resolveHooksTargetKey(normalizedPath, normalizedIdentity);
    // 切到另一个 workspace/用户态时立即丢弃上一份投影，避免新数据到达前展示并操作别人的 hooks。
    if (get().loadedWorkspaceKey !== key) {
      set({ hooks: [], loadedWorkspaceKey: null, trustStoreCorrupt: false });
    }
    const existing = inflightLoads.get(key);
    if (existing) {
      await existing;
      return;
    }
    const promise = (async () => {
      set({ loading: true, error: null });
      try {
        const result = await hooksService.loadHooks({
          ...(normalizedPath ? { workspacePath: normalizedPath } : {}),
          ...(normalizedIdentity ? { workspaceIdentity: normalizedIdentity } : {}),
        });
        if (currentWorkspaceKey(get) !== key) return;
        set({
          hooks: result.hooks,
          loadedWorkspaceKey: key,
          trustStoreCorrupt: Boolean(result.trustStoreCorrupt),
          loading: false,
        });
      } catch (error) {
        if (currentWorkspaceKey(get) !== key) return;
        set({ error: errorMessage(error), loading: false });
      } finally {
        inflightLoads.delete(key);
      }
    })();
    inflightLoads.set(key, promise);
    await promise;
  },

  refresh: async (hooksService, target) => {
    // 三元组在调用点原子捕获：service 与 path/identity 必须来自同一时刻的同一 target。
    const targetPath = target.workspacePath?.trim() || null;
    const targetIdentity = target.workspaceIdentity?.trim() || null;
    const key = resolveHooksTargetKey(targetPath, targetIdentity);
    // 发起前 target 已不是当前 workspace（Trust 等待期间用户已切走）时必须直接
    // 放弃——loading/error 是全局单一字段，若仍 set({loading:true}) 会在结果因 key 不匹配
    // 被丢弃后，把当前 workspace 永久留在 loading=true。
    if (currentWorkspaceKey(get) !== key) return;
    set({ loading: true, error: null });
    try {
      const result = await hooksService.loadHooks({
        ...(targetPath ? { workspacePath: targetPath } : {}),
        ...(targetIdentity ? { workspaceIdentity: targetIdentity } : {}),
      });
      // 等待期间 store 已切到别的 workspace → 本次结果对当前投影无效，静默丢弃；
      // loading 生命周期归新 workspace 自己的 initialize 所有，这里不得触碰。
      if (currentWorkspaceKey(get) !== key) return;
      set({
        hooks: result.hooks,
        loadedWorkspaceKey: key,
        trustStoreCorrupt: Boolean(result.trustStoreCorrupt),
        loading: false,
      });
    } catch (error) {
      if (currentWorkspaceKey(get) !== key) return;
      set({ error: errorMessage(error), loading: false });
    }
  },

  addHook: async (config, hooksService) => {
    const { workspacePath } = get();
    if (config.storageLevel === "project" && !workspacePath) {
      throw new Error("No workspace path set");
    }
    await applyHookMutation(get, set, hooksService, (currentHooks) => [
      ...currentHooks,
      hookFromConfig(config, workspacePath),
    ]);
  },

  updateHook: async (id, config, hooksService) => {
    await applyHookMutation(
      get,
      set,
      hooksService,
      (currentHooks) => {
        const target = currentHooks.find((hook) => hook.id === id);
        if (!target || !isEditableHook(target)) throw new Error("Hook is not editable");
        return currentHooks.map((hook) =>
          hook.id === id ? updateHookFromConfig(hook, config) : hook,
        );
      },
      id,
    );
  },

  deleteHook: async (id, hooksService) => {
    await applyHookMutation(
      get,
      set,
      hooksService,
      (currentHooks) => {
        const target = currentHooks.find((hook) => hook.id === id);
        if (!target || !isEditableHook(target)) throw new Error("Hook is not editable");
        return currentHooks.filter((hook) => hook.id !== id);
      },
      id,
    );
  },

  toggleHook: async (id, enabled, hooksService) => {
    await applyHookMutation(
      get,
      set,
      hooksService,
      (currentHooks) => {
        const target = currentHooks.find((hook) => hook.id === id);
        if (!target || !isEditableHook(target)) throw new Error("Hook is not editable");
        return currentHooks.map((hook) => (hook.id === id ? { ...hook, enabled } : hook));
      },
      id,
    );
  },

  importHook: async (id, hooksService) => {
    const { workspacePath } = get();
    await applyHookMutation(
      get,
      set,
      hooksService,
      (currentHooks) => {
        const source = currentHooks.find((hook) => hook.id === id);
        if (!source || source.location?.source === "zcode") {
          throw new Error("Hook is not importable");
        }
        const targetScope = source.location?.scope ?? "user";
        if (targetScope === "project" && !workspacePath) {
          throw new Error("No workspace path set");
        }
        // 修复依据：legacy hook 的 source.editable === false；展开复制到新 Hook 时若不显式置为
        // editable: true，saveHooksImpl 会将其过滤丢弃导致导入静默丢失。
        const {
          configuredState: _configuredState,
          workspaceHook: _workspaceHook,
          ...rest
        } = source;
        const imported: Hook = {
          ...rest,
          id: `hook-${crypto.randomUUID()}`,
          enabled: true,
          editable: true,
          location: buildLCodeHookLocation(workspacePath, targetScope),
        };
        return [...currentHooks, imported];
      },
      id,
    );
  },
}));
