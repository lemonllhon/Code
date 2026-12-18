import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { atomicWritePrivateTextFile, withFileLock } from "@lcode/shared/node";
import {
  createAuthDriver,
  createLocalOAuthDriver,
  type AuthDriver,
  type AuthDriverFactory,
} from "@lcode/provider-node";
import type { ProviderAccountChannel } from "@lcode/shared";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";
import { consumeOAuthPlugin, oauthManifest, writeOAuthPlugin } from "./oauthPluginPackage.js";
import { loadProviderAuthChannels, PROVIDER_AUTH_CHANNELS } from "./providerAccountStoreSchema.js";
import { watchProviderAccountStorage } from "./providerAccountStorage.js";
import type { ProviderAccountsOptions } from "./providerAccounts.js";
import type { ProviderAccountDriverCleanup } from "./providerAccountDriverCleanup.js";
import { probeSingleChannelCheckinSupport } from "./providerAccountDriverIdlePool.js";

const installations = z.array(
  z.strictObject({ generation: z.string().uuid(), manifest: oauthManifest }),
);
type Installation = z.infer<typeof installations>[number];
const channelId = (item: Installation) => `plugin-${item.manifest.id}`;
const unavailable = () => new Error("OAUTH_PLUGIN_UNAVAILABLE");
const log = createServiceLogger("oauth-plugins");

/** ProviderAccounts 的渠道发现缓存。只在本地 Host 装配可执行目录，任何 RPC 都不能指定代码路径。 */
export class ProviderAccountChannels {
  readonly #index?: string;
  readonly #watcher;
  readonly #owners = new WeakMap<AuthDriver, Installation>();
  #installed: Installation[] = [];
  #version = 0;
  #reading: Promise<void> = Promise.resolve();
  #builtinsValue?: readonly ProviderAccountChannel[];
  #builtinsInflight?: Promise<readonly ProviderAccountChannel[]>;
  #pluginsValue?: readonly ProviderAccountChannel[];
  #pluginsInflight?: Promise<readonly ProviderAccountChannel[]>;
  #closed = false;
  constructor(
    private readonly options: ProviderAccountsOptions,
    private readonly cleanup: ProviderAccountDriverCleanup,
    private readonly changed: (removed: (driver: AuthDriver) => boolean) => Promise<void>,
    private readonly notify: () => Promise<unknown>,
  ) {
    if (options.oauthPluginRoot) this.#index = join(options.oauthPluginRoot, "installed.json");
    this.#watcher = watchProviderAccountStorage(this.#index, async (signal) => {
      if (!signal.aborted && (await this.refresh())) await this.notify();
    });
  }
  get enabled() {
    return Boolean(this.#index);
  }
  get builtins() {
    return this.options.channels ?? PROVIDER_AUTH_CHANNELS;
  }
  #isBuiltin(id: string) {
    return this.builtins.some((row) => row.id === id);
  }
  get external() {
    return this.#installed.map((item) => ({
      id: channelId(item),
      name: item.manifest.name,
      pluginVersion: item.manifest.version,
      ...(item.manifest.risk ? { risk: true as const } : {}),
      ...(item.manifest.riskNote ? { riskNote: item.manifest.riskNote } : {}),
    }));
  }
  get definitions() {
    return [...this.builtins, ...this.external];
  }
  async #read() {
    try {
      return installations.parse(JSON.parse(await readFile(this.#index!, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw unavailable();
    }
  }
  async refresh() {
    if (!this.#index || this.#closed) return;
    await this.#watcher.ready;
    let updated = false;
    const run = async () => {
      let next: Installation[];
      try {
        // 保留同 ID 的旧安装记录供撤销内置后继续使用，当前 Host 只发现随包实现。
        next = (await this.#read()).filter((item) => !this.#isBuiltin(channelId(item)));
      } catch {
        log.warn(undefined, "OAuth plugin index unavailable");
        next = [];
      }
      if (this.#closed || JSON.stringify(next) === JSON.stringify(this.#installed)) return;
      updated = true;
      this.#installed = next;
      this.#version++;
      this.#pluginsValue = undefined;
      this.#pluginsInflight = undefined;
      await this.changed((driver) => {
        const owner = this.#owners.get(driver);
        return !!owner && !next.some((item) => item.generation === owner.generation);
      });
    };
    this.#reading = this.#reading.then(run, run);
    await this.#reading;
    return updated;
  }
  async #load(item: Installation) {
    const path = join(this.options.oauthPluginRoot!, item.generation, item.manifest.entry);
    const driver = await createLocalOAuthDriver(path, this.options.network?.(channelId(item)));
    this.#owners.set(driver, item);
    return driver;
  }
  readonly factory: AuthDriverFactory = async (id) => {
    if (!id.startsWith("plugin-") || this.#isBuiltin(id))
      return this.options.factory?.(id) ?? createAuthDriver(id, this.options.network?.(id));
    await this.refresh();
    const item = this.#installed.find((item) => channelId(item) === id);
    if (!item) throw unavailable();
    const driver = await this.#load(item);
    if (
      this.#closed ||
      !this.#installed.some((current) => current.generation === item.generation)
    ) {
      await this.cleanup.retire(driver);
      throw unavailable();
    }
    return driver;
  };
  #probe(
    definitions: readonly {
      id: string;
      name: string;
      pluginVersion?: string;
      risk?: boolean;
      riskNote?: string;
    }[],
  ) {
    return this.cleanup.construct(() =>
      loadProviderAuthChannels(definitions, this.factory, (d) =>
        this.cleanup.retireInBackground(d, "channel-discovery"),
      ),
    );
  }
  async #healFailedChannels(
    cached: readonly ProviderAccountChannel[],
    definitions: readonly {
      id: string;
      name: string;
      pluginVersion?: string;
      risk?: boolean;
      riskNote?: string;
    }[],
  ): Promise<readonly ProviderAccountChannel[]> {
    const failed = definitions.filter((def) =>
      cached.some((item) => item.id === def.id && Boolean(item.error)),
    );
    if (!failed.length || this.#closed) return cached;
    // 仅增量重试瞬态失败（error 态）的渠道，既避免单个 Worker 启动抖动被永久钉死，也不重复拉起已成功的渠道 Worker。
    const retried = await this.#probe(failed);
    const byId = new Map(retried.map((item) => [item.id, item]));
    return cached.map((item) => byId.get(item.id) ?? item);
  }
  async channels(load: boolean): Promise<readonly ProviderAccountChannel[] | undefined> {
    await this.refresh();
    let builtins = this.#builtinsValue;
    if (this.#builtinsInflight) {
      builtins = await this.#builtinsInflight;
    } else if (!builtins) {
      if (!load || this.#closed) return;
      // 单飞探测并在 finally 清空 inflight：拒绝时不会钉死缓存，成功后仅保留已解析值。
      const pending = this.#probe(this.builtins).then((rows) => {
        this.#builtinsValue = rows;
        return rows;
      });
      this.#builtinsInflight = pending;
      try {
        builtins = await pending;
      } finally {
        if (this.#builtinsInflight === pending) this.#builtinsInflight = undefined;
      }
    } else if (load && !this.#closed && builtins.some((item) => Boolean(item.error))) {
      const snapshot = builtins;
      const pending = this.#healFailedChannels(snapshot, this.builtins).then((rows) => {
        this.#builtinsValue = rows;
        return rows;
      });
      this.#builtinsInflight = pending;
      try {
        builtins = await pending;
      } finally {
        if (this.#builtinsInflight === pending) this.#builtinsInflight = undefined;
      }
    }
    while (!this.#closed && this.#installed.length) {
      const version = this.#version;
      let plugins = this.#pluginsValue;
      if (this.#pluginsInflight) {
        plugins = await this.#pluginsInflight;
      } else if (!plugins) {
        const pending = this.#probe(this.external).then((rows) => {
          if (this.#version === version) this.#pluginsValue = rows;
          return rows;
        });
        this.#pluginsInflight = pending;
        try {
          plugins = await pending;
        } finally {
          if (this.#pluginsInflight === pending) this.#pluginsInflight = undefined;
        }
      } else if (load && plugins.some((item) => Boolean(item.error))) {
        const snapshot = plugins;
        const pending = this.#healFailedChannels(snapshot, this.external).then((rows) => {
          if (this.#version === version) this.#pluginsValue = rows;
          return rows;
        });
        this.#pluginsInflight = pending;
        try {
          plugins = await pending;
        } finally {
          if (this.#pluginsInflight === pending) this.#pluginsInflight = undefined;
        }
      }
      if (version === this.#version && plugins) return [...builtins, ...plugins];
    }
    return builtins;
  }
  async supportsCheckin(id: string) {
    const cached =
      this.#builtinsValue ?? (this.#builtinsInflight ? await this.channels(false) : undefined);
    const entry = cached?.find((c) => c.id === id);
    if (entry && !entry.error) return Boolean(entry.checkinSupported);
    if (this.#closed) return false;
    await this.refresh();
    return this.cleanup.construct(() =>
      probeSingleChannelCheckinSupport({
        channelId: id,
        definitions: this.definitions,
        factory: this.factory,
        retire: (d) => this.cleanup.retireInBackground(d, "channel-discovery"),
      }),
    );
  }
  /** 授权实际提交与卸载共用跨窗口锁，旧目录的 challenge 即使在重装后完成也不得写回。 */
  async commit(driver: AuthDriver, write: () => Promise<void>) {
    const owner = this.#owners.get(driver);
    if (!owner) return write();
    return withFileLock(this.#index!, async () => {
      if (!(await this.#read()).some((item) => item.generation === owner.generation))
        throw unavailable();
      return write();
    });
  }
  async install(ticket: string) {
    const root = this.options.oauthPluginRoot,
      index = this.#index;
    if (!root || !index || this.#closed) throw unavailable();
    await withFileLock(index, async () => {
      const snapshot = await consumeOAuthPlugin(root, ticket);
      const item = { generation: randomUUID(), manifest: snapshot.manifest };
      const current = await this.#read();
      const id = channelId(item);
      if (current.some((row) => channelId(row) === id) || this.#isBuiltin(id))
        throw new Error("OAUTH_PLUGIN_DUPLICATE");
      const dir = join(root, item.generation);
      try {
        await writeOAuthPlugin(dir, snapshot);
        await this.cleanup.construct(async () => {
          const driver = await this.#load(item);
          try {
            if (!driver.routingSingleAttempt || !(await driver.methods()).length)
              throw unavailable();
          } finally {
            await this.cleanup.retire(driver);
          }
        });
        if (this.#closed) throw unavailable();
        await atomicWritePrivateTextFile(index, JSON.stringify([...current, item]));
      } catch {
        await rm(dir, { recursive: true, force: true });
        throw new Error("OAUTH_PLUGIN_INVALID");
      }
    });
    await this.refresh();
  }
  async remove(id: string, clear: () => Promise<unknown>) {
    const index = this.#index;
    if (!index || this.#closed || typeof id !== "string" || this.#isBuiltin(id))
      throw unavailable();
    await withFileLock(index, async () => {
      const current = await this.#read();
      const item = current.find((row) => channelId(row) === id);
      if (!item) throw unavailable();
      await clear();
      await atomicWritePrivateTextFile(
        index,
        JSON.stringify(current.filter((row) => row !== item)),
      );
      await rm(join(this.options.oauthPluginRoot!, item.generation), {
        recursive: true,
        force: true,
      });
    });
    await this.refresh();
  }
  dispose() {
    this.#closed = true;
    this.#watcher.dispose();
  }
}
