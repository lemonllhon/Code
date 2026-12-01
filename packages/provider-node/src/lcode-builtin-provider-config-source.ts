import { watch, type FSWatcher } from "node:fs";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import type { ProviderConfigLayerSnapshot, ProviderSource } from "@lcode/provider";
import {
  describeProviderProvisioningFailure,
  type ProviderBuiltinAvailability,
  type ProviderProvisioningFailure,
} from "@lcode/shared";
import { atomicWritePrivateTextFile, withFileLock } from "@lcode/shared/node";
import {
  encodeLCodeBuiltinRelease,
  serializeLCodeBuiltinRelease,
  type LCodeBuiltinRelease,
} from "./lcode-builtin-release.js";
import {
  readReleaseCandidate,
  LCodeBuiltinUnavailableError,
  type ReleaseCandidate,
} from "./lcode-builtin-availability.js";
import { ProviderConfigSnapshotCache } from "./providerConfigSnapshotCache.js";

export interface LCodeBuiltinRecoveryEvent {
  readonly sourceState: ProviderBuiltinAvailability["bundled"];
  readonly recovered: "disk" | "memory";
  readonly systemCode?: ProviderProvisioningFailure["systemCode"];
}

export interface NodeLCodeBuiltinProviderConfigSourceOptions {
  readonly bundledFilePath: string;
  readonly activeFilePath?: string;
  readonly watch?: boolean;
  readonly onRecovery?: (event: LCodeBuiltinRecoveryEvent) => void;
  readonly bundledBaseline?: LCodeBuiltinRelease;
}

export type ApplyLCodeBuiltinReleaseResult = "updated" | "unchanged" | "stale";

/** Bundled、Active/LKG 与 Remote 共用同一 Release，并最终发布为现有 Config Snapshot。 */
export class NodeLCodeBuiltinProviderConfigSource implements ProviderSource<ProviderConfigLayerSnapshot> {
  readonly #bundledFilePath: string;
  readonly #activeFilePath: string;
  readonly #sourceKey: string;
  readonly #watchEnabled: boolean;
  readonly #listeners = new Set<(reason: string) => void>();
  readonly #onRecovery?: (event: LCodeBuiltinRecoveryEvent) => void;
  readonly #snapshotCache: ProviderConfigSnapshotCache;
  #bundledBaseline: LCodeBuiltinRelease | null;
  #lastRecovery: string | null = null;
  #watcher: FSWatcher | null = null;
  #dirEnsured = false;
  #observedSignature: string | null = null;
  #watchRefresh = Promise.resolve();
  #disposed = false;

  constructor(options: NodeLCodeBuiltinProviderConfigSourceOptions) {
    const bundledFilePath = options.bundledFilePath.trim();
    if (!bundledFilePath) throw new Error("LCode Built-in bundledFilePath 不能为空");
    this.#bundledFilePath = bundledFilePath;
    this.#activeFilePath = options.activeFilePath?.trim() || bundledFilePath;
    // 旧标识只有发布序号，不同 Endpoint 同序号会让 Registry 误复用上一来源。
    // Active 路径已含规范化 Endpoint 隔离范围；Worker 收到同一路径，不另拼账号事实。
    this.#sourceKey = createHash("sha256").update(resolve(this.#activeFilePath)).digest("hex");
    this.#watchEnabled = options.watch !== false;
    this.#onRecovery = options.onRecovery;
    this.#bundledBaseline = options.bundledBaseline ?? null;
    this.#snapshotCache = new ProviderConfigSnapshotCache(
      this.#activeFilePath === this.#bundledFilePath
        ? [this.#activeFilePath]
        : [this.#bundledFilePath, this.#activeFilePath],
    );
  }

  get activeFilePath(): string {
    return this.#activeFilePath;
  }

  /** 只允许同一个随包路径的 Endpoint Source 接棒，不包含上一 Endpoint 的 Active。 */
  get bundledBaseline(): LCodeBuiltinRelease | undefined {
    return this.#bundledBaseline ?? undefined;
  }

  async read(): Promise<ProviderConfigLayerSnapshot> {
    this.#assertNotDisposed();
    try {
      await this.#ensureWatcher();
      // 复用已校验的 stat 签名快照缓存，避免冷启动及首轮 provider/updateAccountConfig
      // 反复获取 OS 文件锁并对未变更的 lcode-builtin.json 重做全量 JSON/Zod 解析。
      const snapshot = await this.#snapshotCache.read(async () => {
        const release = await withFileLock(this.#activeFilePath, () =>
          this.#readAndMaterializeLocked(),
        );
        this.#assertNotDisposed();
        this.#observedSignature ??= signatureOf(release);
        return snapshotFromRelease(release, this.#sourceKey);
      });
      this.#assertNotDisposed();
      return snapshot;
    } catch {
      this.#assertNotDisposed();
      this.#snapshotCache.clear();
      // 修复：普通用户的 watch/缓存写入失败不代表 Active 失效；
      // 原子文件可直接校验读取，不能在回退时丢掉仍然有效的 Active。
      const [bundled, active] = await Promise.all([
        this.#readBundledCandidate(),
        readReleaseCandidate(this.#activeFilePath),
      ]);
      const release = selectReleaseCandidate(bundled, active);
      this.#assertNotDisposed();
      this.#observedSignature ??= signatureOf(release);
      return snapshotFromRelease(release, this.#sourceKey);
    }
  }

  async applyRemoteRelease(release: LCodeBuiltinRelease): Promise<ApplyLCodeBuiltinReleaseResult> {
    this.#assertNotDisposed();
    await this.#ensureWatcher();
    const result = await withFileLock(this.#activeFilePath, async () => {
      this.#assertNotDisposed();
      const current = await this.#readAndMaterializeLocked();
      this.#assertNotDisposed();
      if (release.revision < current.revision) return "stale" as const;
      if (release.revision === current.revision) {
        if (serializeLCodeBuiltinRelease(release) === serializeLCodeBuiltinRelease(current)) {
          return "unchanged" as const;
        }
        throw new Error(`LCode Built-in 相同 revision ${release.revision} 对应不同内容`);
      }
      await this.#writeActiveLocked(release);
      this.#snapshotCache.clear();
      this.#observedSignature = signatureOf(release);
      return "updated" as const;
    });
    if (result === "updated" && !this.#disposed) this.#emit("remote-updated");
    return result;
  }

  onDidChange(listener: (reason: string) => void): () => void {
    this.#assertNotDisposed();
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#snapshotCache.clear();
    this.#watcher?.close();
    this.#watcher = null;
    this.#listeners.clear();
  }

  async #readAndMaterializeLocked(): Promise<LCodeBuiltinRelease> {
    const [bundled, active] = await Promise.all([
      this.#readBundledCandidate(this.#activeFilePath === this.#bundledFilePath),
      this.#activeFilePath === this.#bundledFilePath
        ? Promise.resolve(null)
        : readReleaseCandidate(this.#activeFilePath),
    ]);
    const selected = selectReleaseCandidate(bundled, active);
    if (this.#activeFilePath !== this.#bundledFilePath) {
      const activeSignature = active?.release ? signatureOf(active.release) : null;
      if (activeSignature !== signatureOf(selected)) await this.#writeActiveLocked(selected);
    }
    return selected;
  }

  async #readBundledCandidate(lockHeld = false): Promise<ReleaseCandidate> {
    const candidate = await readReleaseCandidate(this.#bundledFilePath);
    if (candidate.release) {
      this.#bundledBaseline = candidate.release;
      this.#lastRecovery = null;
      return candidate;
    }
    const baseline = this.#bundledBaseline;
    if (!baseline) return candidate;
    // 修复：远端 runtime 资源副本被清理后，原 Source 丢失已验证基线，
    // 导致 Bundled/Active 同时缺失且后台刷新无法启动。恢复只作用于随包资源副本。
    const restore = async () => {
      this.#assertNotDisposed();
      const latest = await readReleaseCandidate(this.#bundledFilePath);
      if (latest.release) {
        this.#bundledBaseline = latest.release;
        return latest;
      }
      this.#assertNotDisposed();
      await atomicWritePrivateTextFile(
        this.#bundledFilePath,
        `${JSON.stringify(encodeLCodeBuiltinRelease(baseline), null, 2)}\n`,
      );
      return { state: "available" as const, release: baseline };
    };
    try {
      const restored = await (lockHeld ? restore() : withFileLock(this.#bundledFilePath, restore));
      this.#reportRecovery({ sourceState: candidate.state, recovered: "disk" });
      return restored;
    } catch (error) {
      this.#assertNotDisposed();
      this.#reportRecovery({
        sourceState: candidate.state,
        recovered: "memory",
        systemCode: describeProviderProvisioningFailure("provider-runtime", error).systemCode,
      });
      return { state: "available", release: baseline };
    }
  }

  #reportRecovery(event: LCodeBuiltinRecoveryEvent): void {
    const signature = JSON.stringify(event);
    if (this.#disposed || this.#lastRecovery === signature) return;
    this.#lastRecovery = signature;
    try {
      this.#onRecovery?.(event);
    } catch {
      /* 诊断不能把恢复成功变成初始化失败。 */
    }
  }

  async #writeActiveLocked(release: LCodeBuiltinRelease): Promise<void> {
    this.#assertNotDisposed();
    await atomicWritePrivateTextFile(
      this.#activeFilePath,
      JSON.stringify(encodeLCodeBuiltinRelease(release), null, 2),
    );
  }

  async #ensureWatcher(): Promise<void> {
    if (!this.#dirEnsured) {
      await mkdir(dirname(this.#activeFilePath), { recursive: true });
      this.#dirEnsured = true;
    }
    if (!this.#watchEnabled || this.#watcher || this.#disposed) return;
    const target = basename(this.#activeFilePath);
    const watcher = watch(dirname(this.#activeFilePath), (eventType, fileName) => {
      if (
        eventType === "rename" &&
        fileName?.toString() === basename(dirname(this.#activeFilePath))
      ) {
        if (this.#watcher === watcher) this.#watcher = null;
        this.#dirEnsured = false;
        watcher.close();
        this.#scheduleWatchRefresh();
      }
      if (fileName === null || fileName.toString() === target) this.#scheduleWatchRefresh();
    });
    this.#watcher = watcher;
    watcher.on("error", () => {
      if (this.#watcher === watcher) this.#watcher = null;
      this.#dirEnsured = false;
      watcher.close();
      this.#emit("watch-error");
    });
  }

  #scheduleWatchRefresh(): void {
    this.#watchRefresh = this.#watchRefresh.then(async () => {
      if (this.#disposed) return;
      this.#snapshotCache.clear();
      try {
        await this.#ensureWatcher();
        const release = await withFileLock(this.#activeFilePath, () =>
          this.#readAndMaterializeLocked(),
        );
        const signature = signatureOf(release);
        if (this.#disposed || signature === this.#observedSignature) return;
        this.#observedSignature = signature;
        this.#emit("file-changed");
      } catch {
        this.#emit("watch-error");
      }
    });
  }

  #emit(reason: string): void {
    if (this.#disposed) return;
    for (const listener of this.#listeners) listener(reason);
  }

  #assertNotDisposed(): void {
    if (this.#disposed) throw new Error("NodeLCodeBuiltinProviderConfigSource 已 dispose");
  }
}

export function createNodeLCodeBuiltinProviderConfigSource(
  options: NodeLCodeBuiltinProviderConfigSourceOptions,
): NodeLCodeBuiltinProviderConfigSource {
  return new NodeLCodeBuiltinProviderConfigSource(options);
}

function selectReleaseCandidate(
  bundled: ReleaseCandidate,
  active: ReleaseCandidate | null,
): LCodeBuiltinRelease {
  if (
    bundled?.release &&
    active?.release &&
    bundled.release.revision === active.release.revision &&
    serializeLCodeBuiltinRelease(bundled.release) !== serializeLCodeBuiltinRelease(active.release)
  ) {
    // 同 revision 冲突属于 Active 缓存失效，不能反向使可信 Bundled 无法启动。
    // 返回 Bundled 后调用方会在能够写入时原子替换 Active。
    return bundled.release;
  }
  const valid = [bundled?.release, active?.release].filter(
    (candidate): candidate is LCodeBuiltinRelease => candidate !== undefined,
  );
  if (valid.length === 0) {
    throw new LCodeBuiltinUnavailableError(bundled, active);
  }
  return valid.reduce((newest, candidate) =>
    candidate.revision > newest.revision ? candidate : newest,
  );
}

function snapshotFromRelease(
  release: LCodeBuiltinRelease,
  sourceKey: string,
): ProviderConfigLayerSnapshot {
  return Object.freeze({
    revision: `lcode-builtin:${release.revision}:${sourceKey}`,
    providers: release.config.providers,
    providerTemplates: release.config.providerTemplates,
    models: release.config.modelConfigRules,
  });
}

function signatureOf(release: LCodeBuiltinRelease): string {
  return `${release.revision}:${serializeLCodeBuiltinRelease(release)}`;
}
