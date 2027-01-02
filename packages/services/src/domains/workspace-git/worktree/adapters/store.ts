import { createHash } from "node:crypto";
import { z } from "zod";
import {
  worktreePrepareExecutionParamsSchema,
  bindingOwnerRefSchema,
  worktreeCreateRequestSchema,
} from "@lcode/shared";
import { lstat, mkdir, readFile, readdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { atomicWritePrivateTextFile, withFileLock } from "@lcode/shared/node";
import type { WorktreeBinding, WorktreeIntegration } from "../contract.js";
import type { WorktreeStore } from "../app/ports.js";
import { bindingRecord, operationRecord } from "./records.js";
import { createWorktreeAliases } from "./aliases.js";
import { isOwnedCheckoutScope } from "./checkoutScope.js";
import { createWorktreeManagementSettings } from "./managementSettings.js";
import { ignoreNestedCheckoutRoot } from "./checkoutIgnore.js";
import { canonicalMissingPath } from "./missingPath.js";

export function createWorktreeStore(
  dataDir: string,
  removeDirectory: (path: string) => Promise<void> = (path) =>
    rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
): WorktreeStore {
  const root = resolve(dataDir);
  const checkouts = join(root, "checkouts");
  const settings = createWorktreeManagementSettings(root);
  async function assertNotSymlinkIfExists(target: string, message: string) {
    try {
      if ((await lstat(target)).isSymbolicLink()) throw new Error(message);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  async function canonicalDefaultCheckouts() {
    // 根因：远端 Linux/macOS 的 $HOME 或 /var 常经祖先软链接挂载（如 /home -> /data/home），
    // 直接比较 realpath(checkouts) === checkouts 会误判为重定向并阻断所有工作树创建。
    // 修复依据：禁止 dataDir 与 checkouts 自身为软链接，同时沿真实祖先规范化默认根目录，
    // 保持受管根和 checkout 目录本身的防重定向不变量。
    await assertNotSymlinkIfExists(root, "Managed checkout root has been redirected");
    await assertNotSymlinkIfExists(checkouts, "Managed checkout root has been redirected");
    return resolve(join(await canonicalMissingPath(root), "checkouts"));
  }
  function recordPath(kind: string, id: string) {
    if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid worktree record id");
    return join(root, kind, `${id}.json`);
  }
  async function read(kind: string, id: string): Promise<unknown | null> {
    try {
      return JSON.parse(await readFile(recordPath(kind, id), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  async function write(kind: string, id: string, value: unknown) {
    await atomicWritePrivateTextFile(recordPath(kind, id), `${JSON.stringify(value)}\n`);
  }
  async function assertManagedPath(path: string, options?: { allowMissing?: true }) {
    const normalized = resolve(path);
    const isHexId = /^[a-f0-9]{32}$/.test(basename(normalized));
    let expectedCanonicalDefaultCheckouts: string | undefined;
    let isDefaultRoot = isHexId && dirname(normalized) === checkouts;
    if (!isDefaultRoot && isHexId) {
      // 根因：祖先含软链接（如 /home -> /data/home）时，集成候选和临时目标目录使用规范化默认根，
      // 且不在 bindings 表中；仅比对词法 checkouts 会误判在受管根之外。
      // 修复依据：先校验默认根自身非软链接并取真实默认目录，同时保持自定义根必须由 binding 授权。
      const canonicalCheckouts = await canonicalDefaultCheckouts();
      if (dirname(normalized) === canonicalCheckouts) {
        isDefaultRoot = true;
        expectedCanonicalDefaultCheckouts = canonicalCheckouts;
      }
    }
    let managedRoot = isDefaultRoot ? dirname(normalized) : checkouts;
    if (!isDefaultRoot) {
      const id = basename(normalized);
      const value = isHexId ? await read("bindings", id) : null;
      const binding =
        value === null
          ? (await listBindings()).find((item) => item.checkoutPath === normalized)
          : bindingRecord.parse(value);
      // 自定义根目录只能由已落盘的 owner 记录授权，不能按传入路径放宽删除范围。
      if (
        !binding?.checkoutRoot ||
        binding.external ||
        binding.checkoutPath !== normalized ||
        join(resolve(binding.checkoutRoot), binding.checkoutName ?? binding.id) !== normalized
      )
        throw new Error("Worktree path is outside the managed checkout root");
      managedRoot = resolve(binding.checkoutRoot);
    }
    const child = relative(managedRoot, normalized);
    if (
      !child ||
      child.startsWith(`..${sep}`) ||
      child === ".." ||
      isAbsolute(child) ||
      child.includes(sep)
    ) {
      throw new Error("Worktree path is outside the managed checkout root");
    }
    const expectedCanonicalRoot = isDefaultRoot
      ? (expectedCanonicalDefaultCheckouts ?? (await canonicalDefaultCheckouts()))
      : managedRoot;
    if (options?.allowMissing) {
      // 删除对账只验证冻结位置；mkdir 会复活用户已移除的原仓库父目录。
      await assertNotSymlinkIfExists(managedRoot, "Managed checkout root has been redirected");
      if (resolve(await canonicalMissingPath(managedRoot)) !== expectedCanonicalRoot)
        throw new Error("Managed checkout root has been redirected");
      try {
        await lstat(managedRoot);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
    } else {
      await assertNotSymlinkIfExists(managedRoot, "Managed checkout root has been redirected");
      await mkdir(managedRoot, { recursive: true });
    }
    if (
      (await lstat(managedRoot)).isSymbolicLink() ||
      resolve(await realpath(managedRoot)) !== expectedCanonicalRoot
    ) {
      throw new Error("Managed checkout root has been redirected");
    }
    const expectedCanonicalCheckout = resolve(join(expectedCanonicalRoot, basename(normalized)));
    try {
      if (
        (await lstat(normalized)).isSymbolicLink() ||
        resolve(await realpath(normalized)) !== expectedCanonicalCheckout
      ) {
        throw new Error("Managed checkout has been redirected");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  async function listBindings() {
    let files: string[];
    try {
      files = await readdir(join(root, "bindings"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return Promise.all(
      files
        .filter((file) => /^[a-f0-9]{32}\.json$/.test(file))
        .map(async (file) => {
          const binding = bindingRecord.parse(await read("bindings", file.slice(0, -5)));
          if (`${binding.id}.json` !== file)
            throw new Error("Worktree record ID does not match its filename");
          return binding;
        }),
    );
  }
  return {
    async readPreparationPlan(id) {
      const value = await read("preparation-plans", id);
      if (value === null) return null;
      return worktreePrepareExecutionParamsSchema
        .extend({
          taskId: z.string().optional(),
          ownerRef: bindingOwnerRefSchema.optional(),
          creationRequest: worktreeCreateRequestSchema.optional(),
        })
        .parse(value);
    },
    savePreparationPlan: (id, plan) => write("preparation-plans", id, plan),
    ...settings,
    ...createWorktreeAliases(root),
    key: (value) => createHash("sha256").update(value).digest("hex").slice(0, 32),
    checkout: (id, checkoutRoot, checkoutName) => {
      recordPath("bindings", id);
      return join(checkoutRoot ? resolve(checkoutRoot) : checkouts, checkoutName ?? id);
    },
    async defaultCheckout(id) {
      recordPath("bindings", id);
      return join(await canonicalDefaultCheckouts(), id);
    },
    async allocateCheckout(id, repositoryRoot, commonDirectory, options) {
      recordPath("bindings", id);
      const config = await settings.getManagementSettings(
        options?.workspacePath
          ? { workspacePath: options.workspacePath, workspaceIdentity: options.workspaceIdentity }
          : undefined,
      );
      if (options?.rootDirectory && !isAbsolute(options.rootDirectory))
        throw new Error("Worktree root must be absolute");
      const checkoutRoot = options?.rootDirectory
        ? resolve(options.rootDirectory)
        : config.rootLocation === "project"
          ? join(repositoryRoot, ".lcode", "worktrees", "checkouts")
          : config.rootLocation === "custom" && config.rootDirectory
            ? resolve(config.rootDirectory)
            : undefined;
      const lexicalRoot = checkoutRoot ?? checkouts;
      await assertNotSymlinkIfExists(lexicalRoot, "Managed checkout root has been redirected");
      // 修复依据：分配工作树时沿真实祖先规范化根目录并冻结保存，
      // 保证健康检查 info.root === binding.checkoutPath 与防重定向校验一致。
      const selectedRoot =
        checkoutRoot === undefined
          ? await canonicalDefaultCheckouts()
          : resolve(await canonicalMissingPath(lexicalRoot));
      const name = options?.directoryName ?? id;
      if (
        !name ||
        name === "." ||
        name === ".." ||
        /[\\/]/.test(name) ||
        [...name].some((c) => c.charCodeAt(0) < 32) ||
        /[. ]$/.test(name) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
      )
        throw new Error("Invalid worktree directory name");
      if (!options?.previewOnly)
        await ignoreNestedCheckoutRoot(
          repositoryRoot,
          commonDirectory,
          resolve(selectedRoot) === resolve(repositoryRoot)
            ? join(selectedRoot, name)
            : selectedRoot,
        );
      return {
        checkoutPath: join(selectedRoot, name),
        ...(checkoutRoot || selectedRoot !== checkouts || options?.directoryName
          ? { checkoutRoot: selectedRoot }
          : {}),
        ...(options?.directoryName ? { checkoutName: name } : {}),
      };
    },
    lock: (key, action) =>
      withFileLock(recordPath("locks", key), action, { lockMaxWaitMs: 30_000 }),
    async readBinding(id) {
      const value = await read("bindings", id);
      if (value === null) return null;
      const binding = bindingRecord.parse(value);
      if (binding.id !== id) throw new Error("Worktree record ID does not match its filename");
      return binding;
    },
    async saveBinding(binding: WorktreeBinding) {
      await write("bindings", binding.id, bindingRecord.parse(binding));
    },
    async readPreparationRequest(scope, requestId) {
      const id = createHash("sha256")
        .update(JSON.stringify([scope, requestId]))
        .digest("hex")
        .slice(0, 32);
      const value = await read("requests", id);
      if (value === null) return null;
      if (typeof value !== "string" || !/^[a-f0-9]{32}$/.test(value))
        throw new Error("Invalid preparation request record");
      return value;
    },
    async savePreparationRequest(scope, requestId, bindingId) {
      const id = createHash("sha256")
        .update(JSON.stringify([scope, requestId]))
        .digest("hex")
        .slice(0, 32);
      await write("requests", id, bindingId);
    },
    async isPreparationCancelled(id) {
      const raw = await read("cancellations", id);
      if (raw === true) return true;
      return Boolean(
        raw && typeof raw === "object" && "cancelled" in raw && raw.cancelled === true,
      );
    },
    async getPreparationCancellationGeneration(id) {
      const raw = await read("cancellations", id);
      if (
        raw &&
        typeof raw === "object" &&
        "generation" in raw &&
        typeof raw.generation === "number"
      )
        return raw.generation;
      return 0;
    },
    async cancelPreparation(id) {
      const raw = await read("cancellations", id);
      const generation =
        raw && typeof raw === "object" && "generation" in raw && typeof raw.generation === "number"
          ? raw.generation
          : 0;
      await write("cancellations", id, generation > 0 ? { cancelled: true, generation } : true);
    },
    async resumePreparation(id) {
      const raw = await read("cancellations", id);
      const generation =
        raw && typeof raw === "object" && "generation" in raw && typeof raw.generation === "number"
          ? raw.generation
          : 0;
      const next = generation + 1;
      await write("cancellations", id, { cancelled: false, generation: next });
      return next;
    },
    listBindings,
    async findExecutionBinding(scope, resource) {
      // 文件监听只有物理路径；只在可信 Host 的资源检查中使用绑定身份，执行查询仍严格匹配传入身份。
      const matches = (binding: WorktreeBinding) =>
        // 已解除的外部登记只供原会话按 ID 查询，不能继续占用该路径或遮住新接入。受管树仍保留删除保护。
        !(binding.external && binding.status === "deleted") &&
        isOwnedCheckoutScope(
          binding,
          resource === "file-watch"
            ? { workspacePath: scope.workspacePath, workspaceIdentity: binding.workspaceIdentity }
            : scope,
        );
      // 默认不透明 id 直接定位；可读目录名和外部接入按私有绑定核验，不能因此绕过删除 fence。
      const target = resolve(scope.workspacePath);
      // macOS 卷可能忽略大小写；文本候选只放宽大小写，随后仍由 realpath 核对实际归属。
      const path =
        process.platform === "darwin"
          ? relative(checkouts.toLowerCase(), target.toLowerCase())
          : relative(checkouts, target);
      // 新根目录不在默认根下；从不透明目录 id 读取私有记录后仍核对 canonical scope，
      // 保留删除 fence，不能因位置设置改变而把已有树当普通本地目录放行。
      if (isAbsolute(path) || path.startsWith(`..${sep}`)) {
        for (const component of target.split(sep).reverse()) {
          if (!/^[a-f0-9]{32}$/i.test(component)) continue;
          const binding = await this.readBinding(component.toLowerCase());
          if (binding && (await matches(binding))) return binding;
        }
        for (const binding of await listBindings())
          if ((binding.external || binding.checkoutName) && (await matches(binding)))
            return binding;
        return null;
      }
      const component = path.split(sep)[0] ?? "";
      const id =
        process.platform === "win32" || process.platform === "darwin"
          ? component.toLowerCase()
          : component;
      if (!/^[a-f0-9]{32}$/.test(id)) {
        for (const binding of await listBindings())
          if (binding.checkoutName && (await matches(binding))) return binding;
        return null;
      }
      const binding = await this.readBinding(id);
      if (binding && (await matches(binding))) return binding;
      for (const named of await listBindings())
        if ((named.checkoutName || named.external) && (await matches(named))) return named;
      return null;
    },
    async readOperation(id) {
      const value = await read("operations", id);
      if (value === null) return null;
      const operation = operationRecord.parse(value);
      if (operation.id !== id) throw new Error("Integration record ID does not match its filename");
      return operation;
    },
    async saveOperation(operation: WorktreeIntegration) {
      await write("operations", operation.id, operationRecord.parse(operation));
    },
    assertManagedPath,
    async removeCheckout(path) {
      // Git 可能已经解除登记但留下依赖目录；仅清理未重定向、没有新仓库标记的受管残留。
      await assertManagedPath(path);
      try {
        await lstat(join(path, ".git"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        // Electron 的 fs 将 .asar 当虚拟目录，递归删除可能永不返回；由宿主注入物理 fs。
        await removeDirectory(path);
        return;
      }
      throw new Error("Residual worktree contains a Git marker; preserve the existing directory");
    },
    async exists(path) {
      try {
        // 断开的链接仍是实际资源，不能把 access 的 ENOENT 当作用户已移除文件。
        await lstat(path);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
    },
  };
}
