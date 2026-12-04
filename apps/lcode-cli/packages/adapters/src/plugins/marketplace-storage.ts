import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  DEFAULT_PLUGIN_MARKETPLACES,
  isRetiredOfficialPluginMarketplaceId,
  isRetiredOfficialPluginMarketplaceSource,
  LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
} from "@lcode/shared";
import { isRecord } from "./helpers.js";
import {
  activateDirectoryAtomically,
  recoverAtomicTargetSync,
  type AtomicDirectoryActivation,
} from "./atomic-directory.js";
import {
  KNOWN_MARKETPLACES_FILE,
  MARKETPLACE_FILE,
  getMarketplaceManifestPath,
  readJsonFileSync,
  throwIfPluginOperationAborted,
  writeJsonFile,
} from "./marketplace-files.js";
import { parseMarketplaceManifest } from "./marketplace-manifest.js";
import { defaultMarketplaceSourceFromString } from "./marketplace-source-input.js";
import {
  isLocalOfficialMarketplace,
  loadLocalOfficialMarketplaceManifestSync,
} from "./official-marketplace.js";
import type {
  KnownMarketplaceActivation,
  KnownMarketplaceRecord,
  MarketplaceRefreshFailure,
  PluginMarketplaceManifest,
} from "./marketplace-types.js";

export function loadKnownMarketplacesSync(storageRoot: string): KnownMarketplaceRecord[] {
  return normalizeKnownMarketplaces(loadStoredKnownMarketplacesSync(storageRoot));
}

/**
 * 彻底清退历史 `zcode-plugins-official` 市场与退役 ZCode CDN 订阅：
 * - 丢弃 `id === "zcode-plugins-official"` 记录，防止升级后在商店里变成损坏的个人来源；
 * - 若官方 `lcode-plugins-official` 记录曾被指向退役 ZCode CDN，则重置为本地 `builtin`。
 */
function normalizeKnownMarketplaces(
  records: readonly KnownMarketplaceRecord[],
): KnownMarketplaceRecord[] {
  const result: KnownMarketplaceRecord[] = [];
  for (const record of records) {
    if (isRetiredOfficialPluginMarketplaceId(record.id)) continue;
    if (
      record.id !== LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID &&
      isRetiredOfficialPluginMarketplaceSource(record.source)
    ) {
      continue;
    }
    result.push(retireLegacyOfficialSource(record));
  }
  return result;
}

function retireLegacyOfficialSource(record: KnownMarketplaceRecord): KnownMarketplaceRecord {
  if (
    record.id !== LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID ||
    !isRetiredOfficialPluginMarketplaceSource(record.source)
  ) {
    return record;
  }
  const { lastRefreshFailure: _failure, ...retained } = record;
  const local = DEFAULT_PLUGIN_MARKETPLACES.find((item) => item.id === record.id);
  return {
    ...retained,
    source: { source: "builtin" },
    ...(local ? { name: local.name, description: local.description } : {}),
  };
}

function loadStoredKnownMarketplacesSync(storageRoot: string): KnownMarketplaceRecord[] {
  const parsed = readJsonFileSync(join(storageRoot, KNOWN_MARKETPLACES_FILE));
  if (!isRecord(parsed)) return [];
  const value = parsed.marketplaces;
  if (Array.isArray(value)) return value.filter(isKnownMarketplaceRecord);
  if (isRecord(value)) return Object.values(value).filter(isKnownMarketplaceRecord);
  return [];
}

export function ensureDefaultPluginMarketplaces(storageRoot: string): KnownMarketplaceRecord[] {
  const stored = loadStoredKnownMarketplacesSync(storageRoot);
  const known = normalizeKnownMarketplaces(stored);
  const existingIds = new Set(known.map((record) => record.id));
  const now = new Date().toISOString();
  const missing = DEFAULT_PLUGIN_MARKETPLACES.filter(
    (marketplace) => !existingIds.has(marketplace.id),
  ).map(
    (marketplace): KnownMarketplaceRecord => ({
      id: marketplace.id,
      source: defaultMarketplaceSourceFromString(marketplace.source),
      name: marketplace.name,
      description: marketplace.description,
      addedAt: now,
      ...(marketplace.lastUpdated ? { lastUpdated: marketplace.lastUpdated } : {}),
      pluginCount: marketplace.pluginCount,
    }),
  );
  if (
    missing.length === 0 &&
    known.length === stored.length &&
    known.every((record, index) => record === stored[index])
  ) {
    return known;
  }
  const next = [...known, ...missing];
  writeKnownMarketplacesSync(storageRoot, next);
  return next;
}

export function loadMarketplaceManifestSync(
  storageRoot: string,
  marketplace: string,
): PluginMarketplaceManifest | null {
  return loadMarketplaceCatalogSync(storageRoot, marketplace).manifest;
}

export function loadMarketplaceCatalogSync(
  storageRoot: string,
  marketplace: string,
): { manifest: PluginMarketplaceManifest | null; cacheRoot?: string } {
  if (
    marketplace === LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID &&
    isLocalOfficialMarketplace(storageRoot)
  ) {
    return {
      manifest: parseMarketplaceManifest(loadLocalOfficialMarketplaceManifestSync(storageRoot)),
    };
  }
  const manifestPath = getMarketplaceManifestPath(storageRoot, marketplace);
  // 崩溃残留先恢复；若 writer 仍活跃，则在权威 known state 落盘前读 backup，
  // 落盘后读新 target，避免 overview 看见跨代 manifest/summary。
  const cacheRoot = recoverAtomicTargetSync(dirname(manifestPath));
  const parsed = readJsonFileSync(join(cacheRoot, basename(manifestPath)));
  return { manifest: parseMarketplaceManifest(parsed), cacheRoot };
}

export async function stageMarketplaceDirectoryPlugins(
  sourceDir: string,
  storageRoot: string,
  marketplace: string,
  manifest: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<AtomicDirectoryActivation> {
  throwIfPluginOperationAborted(signal);
  const targetDir = dirname(getMarketplaceManifestPath(storageRoot, marketplace));
  return activateDirectoryAtomically({
    authorityPath: join(storageRoot, KNOWN_MARKETPLACES_FILE),
    prepare: async (stagedPath) => {
      await writeJsonFile(join(stagedPath, MARKETPLACE_FILE), manifest);
    },
    signal,
    sourcePath: sourceDir,
    targetPath: targetDir,
  });
}

export async function stageMarketplaceManifest(
  storageRoot: string,
  marketplace: string,
  manifest: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<AtomicDirectoryActivation> {
  const targetDir = dirname(getMarketplaceManifestPath(storageRoot, marketplace));
  // URL/settings source 没有 sourceRoot；直接覆盖 manifest 时若写入期间
  // deadline 到达或 known state 落盘失败就无法回滚。prepare-only activation 让 manifest
  // 与 known_marketplaces.json 使用同一个 transactionId 提交，失败时继续读取上一代快照。
  return activateDirectoryAtomically({
    authorityPath: join(storageRoot, KNOWN_MARKETPLACES_FILE),
    prepare: async (stagedPath) => {
      await writeJsonFile(join(stagedPath, MARKETPLACE_FILE), manifest);
    },
    signal,
    targetPath: targetDir,
  });
}

export async function upsertKnownMarketplace(
  storageRoot: string,
  record: KnownMarketplaceRecord,
): Promise<KnownMarketplaceActivation> {
  const known = loadKnownMarketplacesSync(storageRoot);
  const index = known.findIndex((item) => item.id === record.id);
  const previous = index >= 0 ? known[index] : undefined;
  if (index >= 0) {
    const {
      cacheTransactionId: _previousCacheTransactionId,
      lastRefreshFailure: _lastRefreshFailure,
      ...successfulPrevious
    } = previous ?? record;
    known[index] = {
      ...successfulPrevious,
      ...record,
      addedAt: previous?.addedAt ?? record.addedAt,
    };
  } else {
    known.push(record);
  }
  await writeKnownMarketplaces(storageRoot, known);
  let settled = false;
  return {
    finalize: () => {
      settled = true;
    },
    rollback: async () => {
      if (settled) return;
      const current = loadKnownMarketplacesSync(storageRoot);
      const currentIndex = current.findIndex((item) => item.id === record.id);
      const currentRecord = currentIndex >= 0 ? current[currentIndex] : undefined;
      if (
        !currentRecord ||
        currentRecord.lastUpdated !== record.lastUpdated ||
        currentRecord.cacheTransactionId !== record.cacheTransactionId
      ) {
        throw new Error(
          `Cannot roll back marketplace authority after concurrent update: ${record.id}`,
        );
      }
      if (previous) {
        current[currentIndex] = previous;
      } else {
        current.splice(currentIndex, 1);
      }
      await writeKnownMarketplaces(storageRoot, current);
      settled = true;
    },
  };
}

export async function persistMarketplaceRefreshFailure(
  storageRoot: string,
  marketplace: string,
  failure: MarketplaceRefreshFailure,
): Promise<void> {
  const known = loadKnownMarketplacesSync(storageRoot);
  const index = known.findIndex((record) => record.id === marketplace);
  if (index < 0 || !known[index]) return;
  known[index] = { ...known[index], lastRefreshFailure: failure };
  await writeKnownMarketplaces(storageRoot, known);
}

export async function writeKnownMarketplaces(
  storageRoot: string,
  marketplaces: KnownMarketplaceRecord[],
): Promise<void> {
  await writeJsonFile(join(storageRoot, KNOWN_MARKETPLACES_FILE), {
    version: 1,
    marketplaces,
  });
}

export function writeKnownMarketplacesSync(
  storageRoot: string,
  marketplaces: KnownMarketplaceRecord[],
): void {
  const path = join(storageRoot, KNOWN_MARKETPLACES_FILE);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `${JSON.stringify(
      {
        version: 1,
        marketplaces,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

export function isKnownMarketplaceRecord(value: unknown): value is KnownMarketplaceRecord {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.pluginCount === "number" &&
    (value.removedPluginNames === undefined ||
      (Array.isArray(value.removedPluginNames) &&
        value.removedPluginNames.every((name) => typeof name === "string"))) &&
    isRecord(value.source)
  );
}
