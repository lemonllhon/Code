/* 自建远控网关单飞更新器：支持免 GitHub 边缘源拉取、桌面离线直推、前端零断连热切与后端空闲排空切换。 */
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { EnvHttpProxyAgent, fetch as undiciFetch } from "undici";
import { compareSemver } from "./relayCrypto.js";
import type { RelayStaticAssetManager } from "./relayStaticAssets.js";
import { extractAndVerifyRelayBundle } from "./relayTarExtract.js";
import {
  DEFAULT_AUTO_UPDATE_INTERVAL_MS,
  DEFAULT_IDLE_DRAIN_QUIET_MS,
  type RelayBundleMeta,
  type RelayLogger,
  type RelayUpdateState,
  type RelayUpdateStatusSnapshot,
} from "./relayTypes.js";
import {
  normalizeRelayFeedOrigin,
  pruneOldRelayReleaseDirectories,
  type RelayCurrentReleasePointer,
  type RelayFetchResponse,
  validateRelayReleaseManifest,
  writeRelayReleasePointerAtomically,
} from "./relayUpdateStorage.js";

export type { RelayCurrentReleasePointer, RelayFetchResponse };

export interface RelayUpdateManagerOptions {
  dataDir: string;
  runningServerVersion: string;
  runningServerRuntimeSha256: string;
  staticAssets: RelayStaticAssetManager;
  getActiveUsageCount: () => number;
  subscribeUsageChange: (listener: (count: number) => void) => () => void;
  onRequestReload: (targetVersion: string) => void;
  logger: RelayLogger;
  feedOrigin?: string;
  autoUpdate?: boolean;
  autoUpdateIntervalMs?: number;
  idleDrainQuietMs?: number;
  fetcher?: (url: string, init?: { signal?: AbortSignal }) => Promise<RelayFetchResponse>;
  now?: () => number;
}

export class RelayUpdateManager {
  private readonly releasesDir: string;
  private readonly pointerPath: string;
  private readonly feedOrigin: string;
  private readonly autoUpdate: boolean;
  private readonly idleDrainQuietMs: number;
  private readonly now: () => number;
  private readonly proxyDispatcher: EnvHttpProxyAgent | null;
  private readonly customFetcher?: RelayUpdateManagerOptions["fetcher"];

  private state: RelayUpdateState = "idle";
  private targetVersion: string | null = null;
  private pendingRestartVersion: string | null = null;
  private lastCheckedAt: number | null = null;
  private lastError: string | null = null;
  private inFlight: Promise<RelayUpdateStatusSnapshot> | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private idleDrainTimer: NodeJS.Timeout | null = null;
  private unsubscribeUsage: (() => void) | null = null;
  private disposed = false;

  constructor(private readonly options: RelayUpdateManagerOptions) {
    this.releasesDir = resolve(options.dataDir, "releases");
    this.pointerPath = join(this.releasesDir, "current.json");
    this.feedOrigin = normalizeRelayFeedOrigin(options.feedOrigin);
    this.autoUpdate = options.autoUpdate ?? true;
    this.idleDrainQuietMs = options.idleDrainQuietMs ?? DEFAULT_IDLE_DRAIN_QUIET_MS;
    this.now = options.now ?? (() => Date.now());
    this.customFetcher = options.fetcher;
    const hasProxyEnv = Boolean(
      process.env.HTTPS_PROXY?.trim() ||
      process.env.HTTP_PROXY?.trim() ||
      process.env.https_proxy?.trim() ||
      process.env.http_proxy?.trim(),
    );
    this.proxyDispatcher = !options.fetcher && hasProxyEnv ? new EnvHttpProxyAgent() : null;

    this.unsubscribeUsage = options.subscribeUsageChange((activeCount) => {
      this.evaluateIdleDrain(activeCount);
    });

    if (this.autoUpdate) {
      const interval = options.autoUpdateIntervalMs ?? DEFAULT_AUTO_UPDATE_INTERVAL_MS;
      this.pollTimer = setInterval(() => {
        void this.checkAndApplyFromFeed().catch((pollErr) => {
          void pollErr;
        });
      }, interval);
      this.pollTimer.unref?.();
    }
  }

  getSnapshot(): RelayUpdateStatusSnapshot {
    return {
      supported: true,
      autoUpdate: this.autoUpdate,
      feedOrigin: this.feedOrigin,
      state: this.state,
      targetVersion: this.targetVersion,
      pendingRestartVersion: this.pendingRestartVersion,
      lastCheckedAt: this.lastCheckedAt,
      lastError: this.lastError,
    };
  }

  private async fetchUrl(url: string, timeoutMs: number): Promise<RelayFetchResponse> {
    const signal = AbortSignal.timeout(timeoutMs);
    if (this.customFetcher) {
      return this.customFetcher(url, { signal });
    }
    return undiciFetch(url, {
      signal,
      headers: { "user-agent": `lcode-remote-relay/${this.options.runningServerVersion}` },
      ...(this.proxyDispatcher ? { dispatcher: this.proxyDispatcher } : {}),
    });
  }

  private highestEffectiveVersion(): string {
    let highest = this.options.runningServerVersion;
    const webVersion = this.options.staticAssets.getActiveVersion();
    if (compareSemver(webVersion, highest) > 0) highest = webVersion;
    if (this.pendingRestartVersion && compareSemver(this.pendingRestartVersion, highest) > 0) {
      highest = this.pendingRestartVersion;
    }
    return highest;
  }

  checkAndApplyFromFeed(): Promise<RelayUpdateStatusSnapshot> {
    if (this.inFlight) return this.inFlight;
    const task = this.runFeedUpdate().finally(() => {
      this.inFlight = null;
    });
    this.inFlight = task;
    return task;
  }

  installUploadedBundle(
    compressedBytes: Uint8Array,
    expectedSha256Header?: string,
  ): Promise<RelayUpdateStatusSnapshot> {
    if (this.inFlight) {
      return Promise.reject(new Error("UPDATE_ALREADY_IN_PROGRESS"));
    }
    const task = this.runUploadedBundleInstall(compressedBytes, expectedSha256Header).finally(
      () => {
        this.inFlight = null;
      },
    );
    this.inFlight = task;
    return task;
  }

  triggerImmediateRestart(): { accepted: boolean; targetVersion: string | null } {
    if (!this.pendingRestartVersion || this.disposed) {
      return { accepted: false, targetVersion: null };
    }
    this.clearIdleDrainTimer();
    const target = this.pendingRestartVersion;
    this.options.logger.info("[relay-updater] administrator requested immediate reload", {
      targetVersion: target,
    });
    this.options.onRequestReload(target);
    return { accepted: true, targetVersion: target };
  }

  private async runFeedUpdate(): Promise<RelayUpdateStatusSnapshot> {
    if (this.disposed) return this.getSnapshot();
    this.state = "checking";
    this.lastError = null;
    this.lastCheckedAt = this.now();
    try {
      const manifestRes = await this.fetchUrl(
        `${this.feedOrigin}/api/v1/releases/remote-relay/manifest`,
        15_000,
      );
      if (!manifestRes.ok) {
        throw new Error(`Manifest HTTP ${manifestRes.status}`);
      }
      const manifest = validateRelayReleaseManifest(await manifestRes.json(), this.feedOrigin);
      if (compareSemver(manifest.version, this.highestEffectiveVersion()) <= 0) {
        this.state = this.pendingRestartVersion ? "pending_idle" : "idle";
        this.targetVersion = null;
        return this.getSnapshot();
      }

      this.state = "downloading";
      this.targetVersion = manifest.version;
      const bundleRes = await this.fetchUrl(manifest.bundleUrl!, 120_000);
      if (!bundleRes.ok) {
        throw new Error(`Bundle HTTP ${bundleRes.status}`);
      }
      const bytes = new Uint8Array(await bundleRes.arrayBuffer());
      if (bytes.byteLength !== manifest.bundleSize) {
        throw new Error(
          `Bundle size mismatch: expected ${manifest.bundleSize}, got ${bytes.byteLength}`,
        );
      }
      await this.stageAndActivateBundle(bytes, manifest.bundleSha256);
      return this.getSnapshot();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.lastError = message;
      this.targetVersion = null;
      this.state = this.pendingRestartVersion ? "pending_idle" : "error";
      this.options.logger.warn("[relay-updater] feed update failed", { error: message });
      return this.getSnapshot();
    }
  }

  private async runUploadedBundleInstall(
    compressedBytes: Uint8Array,
    expectedSha256Header?: string,
  ): Promise<RelayUpdateStatusSnapshot> {
    this.state = "applying";
    this.lastError = null;
    try {
      await this.stageAndActivateBundle(compressedBytes, expectedSha256Header);
      return this.getSnapshot();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.lastError = message;
      this.targetVersion = null;
      this.state = this.pendingRestartVersion ? "pending_idle" : "error";
      throw err;
    }
  }

  private async stageAndActivateBundle(
    compressedBytes: Uint8Array,
    expectedSha256?: string,
  ): Promise<void> {
    this.state = "applying";
    await mkdir(this.releasesDir, { recursive: true });
    const stagingDir = join(this.releasesDir, `.staging-${randomUUID()}`);
    try {
      const { meta } = await extractAndVerifyRelayBundle({
        compressedBytes,
        expectedSha256,
        destinationDir: stagingDir,
      });
      if (compareSemver(meta.version, this.options.runningServerVersion) < 0) {
        throw new Error(
          `Refusing to downgrade relay from ${this.options.runningServerVersion} to ${meta.version}`,
        );
      }
      this.targetVersion = meta.version;
      const versionDir = join(this.releasesDir, `v${meta.version}`);
      await rm(versionDir, { recursive: true, force: true });
      await rename(stagingDir, versionDir);
      await this.commitReleasePointer(meta, versionDir);
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch((cleanErr) => {
        void cleanErr;
      });
    }
  }

  private async commitReleasePointer(meta: RelayBundleMeta, versionDir: string): Promise<void> {
    const previousPointerVersion = await writeRelayReleasePointerAtomically({
      pointerPath: this.pointerPath,
      runningServerVersion: this.options.runningServerVersion,
      meta,
      updatedAt: this.now(),
    });

    // 1. 无论后端是否重启，同协议代数的前端静态资源立即零断连热切换，并保留 N-1 /assets/* 防懒加载 404。
    this.options.staticAssets.setActiveRelease(meta.version, join(versionDir, "public"));
    await pruneOldRelayReleaseDirectories({
      releasesDir: this.releasesDir,
      latestVersion: meta.version,
      runningServerVersion: this.options.runningServerVersion,
      retainedWebVersions: this.options.staticAssets.getRetainedVersions(),
      previousPointerVersion,
    });

    // 2. 若网关服务端运行时字节完全未变，无需断开任何连接或重启进程！
    if (meta.serverRuntimeSha256 === this.options.runningServerRuntimeSha256) {
      this.pendingRestartVersion = null;
      this.targetVersion = null;
      this.state = "idle";
      this.clearIdleDrainTimer();
      this.options.logger.info("[relay-updater] hot-swapped web assets with zero disconnect", {
        version: meta.version,
      });
      return;
    }

    // 3. 服务端运行时发生变化：若当前无活跃客户端连接则立即热重启，否则挂起至空闲排空。
    this.pendingRestartVersion = meta.version;
    this.targetVersion = null;
    const activeClients = this.options.getActiveUsageCount();
    if (activeClients === 0) {
      this.state = "idle";
      this.options.logger.info("[relay-updater] server runtime updated while idle, reloading now", {
        version: meta.version,
      });
      this.options.onRequestReload(meta.version);
      return;
    }

    this.state = "pending_idle";
    this.options.logger.info(
      "[relay-updater] server runtime staged; deferring reload until active sessions finish",
      { version: meta.version, activeClients },
    );
    this.evaluateIdleDrain(activeClients);
  }

  private evaluateIdleDrain(activeClients: number): void {
    if (!this.pendingRestartVersion || this.disposed) {
      this.clearIdleDrainTimer();
      return;
    }
    if (activeClients > 0) {
      this.clearIdleDrainTimer();
      return;
    }
    if (this.idleDrainTimer !== null) return;
    this.idleDrainTimer = setTimeout(() => {
      this.idleDrainTimer = null;
      if (
        !this.disposed &&
        this.pendingRestartVersion &&
        this.options.getActiveUsageCount() === 0
      ) {
        const target = this.pendingRestartVersion;
        this.options.logger.info("[relay-updater] idle quiet window elapsed, reloading to target", {
          version: target,
        });
        this.options.onRequestReload(target);
      }
    }, this.idleDrainQuietMs);
    this.idleDrainTimer.unref?.();
  }

  private clearIdleDrainTimer(): void {
    if (this.idleDrainTimer !== null) {
      clearTimeout(this.idleDrainTimer);
      this.idleDrainTimer = null;
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.clearIdleDrainTimer();
    this.unsubscribeUsage?.();
    this.unsubscribeUsage = null;
    if (this.proxyDispatcher) {
      await this.proxyDispatcher.close().catch((closeErr) => {
        void closeErr;
      });
    }
  }
}
