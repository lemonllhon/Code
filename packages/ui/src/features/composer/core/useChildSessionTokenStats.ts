import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ConversationSnapshot } from "@lcode/shared/lcode-protocol-v4";
import type {
  SessionDataLayer,
  SessionLease,
} from "@/features/conversation/transport/sessionDataLayer.js";
import {
  collectActiveChildSessionIds,
  collectChildSessionIds,
  readChildSessionTokenTotal,
  readLiveOutputObservation,
  type ChildSessionUsage,
} from "./sessionTokenStats.js";
import {
  combineOutputSpeeds,
  readSessionOutputSpeed,
  type SessionOutputSpeed,
} from "./sessionOutputSpeed.js";

/** 后台冷补齐历史已完结子会话用量的最大并发订阅数，避免单次切会话跨 SSH 扇出 10+ 并发冷订阅。 */
const MAX_CONCURRENT_COLD_CHILD_SUBSCRIPTIONS = 4;

function useChildSessionTokenStats(
  layer: SessionDataLayer,
  childSessionIds: readonly string[],
  activeChildSessionIds?: readonly string[],
) {
  const idKey = childSessionIds.join("\0");
  const childIds = useMemo(() => (idKey ? idKey.split("\0") : []), [idKey]);
  const hasExplicitActiveFilter = activeChildSessionIds !== undefined;
  const activeKey = hasExplicitActiveFilter ? activeChildSessionIds.join("\0") : "*";
  const activeSet = useMemo(
    () => (activeKey === "*" ? null : new Set(activeKey ? activeKey.split("\0") : [])),
    [activeKey],
  );

  const subscribeSettled = useCallback(
    (listener: () => void) => layer.subscribeSettledUsageSummaries(listener),
    [layer],
  );
  const getSettledRevision = useCallback(() => layer.getSettledUsageSummaryRevision(), [layer]);
  const settledRevision = useSyncExternalStore(subscribeSettled, getSettledRevision, () => 0);

  const desiredLiveIds = useMemo(() => {
    void settledRevision;
    const desired: string[] = [];
    let coldBudget = MAX_CONCURRENT_COLD_CHILD_SUBSCRIPTIONS;
    for (const id of childIds) {
      if (activeSet === null || activeSet.has(id)) {
        desired.push(id);
        continue;
      }
      if (layer.readSettledUsageSummary(id) !== null) {
        continue;
      }
      if (layer.peek(id) !== null) {
        desired.push(id);
        continue;
      }
      if (coldBudget > 0) {
        desired.push(id);
        coldBudget -= 1;
      }
    }
    return desired;
  }, [activeSet, childIds, layer, settledRevision]);
  const desiredLiveKey = desiredLiveIds.join("\0");

  const leasesMapRef = useRef<Map<string, SessionLease>>(new Map());
  const layerRef = useRef(layer);
  const [liveStoreVersion, setLiveStoreVersion] = useState(0);

  // layer 实例切换或组件卸载时彻底释放本 hook 持有的全部辅助租约。
  useEffect(() => {
    if (layerRef.current !== layer) {
      for (const lease of leasesMapRef.current.values()) {
        lease.release();
      }
      leasesMapRef.current.clear();
      layerRef.current = layer;
    }
  }, [layer]);

  useEffect(
    () => () => {
      for (const lease of leasesMapRef.current.values()) {
        lease.release();
      }
      leasesMapRef.current.clear();
    },
    [],
  );

  useEffect(() => {
    const leasesMap = leasesMapRef.current;
    const desired = desiredLiveKey ? desiredLiveKey.split("\0") : [];
    const desiredSet = new Set(desired);

    if (activeSet) {
      for (const activeId of activeSet) {
        if (!leasesMap.has(activeId)) {
          layer.forgetSettledUsageSummary(activeId);
        }
      }
    }

    let changed = false;
    for (const [id, lease] of leasesMap) {
      if (!desiredSet.has(id)) {
        leasesMap.delete(id);
        lease.release();
        changed = true;
      }
    }

    for (const id of desired) {
      if (!leasesMap.has(id)) {
        leasesMap.set(id, layer.acquire(id, { keepWarm: false }));
        changed = true;
      }
    }

    const inspectSnapshots = () => {
      if (activeSet) {
        for (const [id, lease] of leasesMap.entries()) {
          if (activeSet.has(id)) continue;
          const snapshot = lease.store.getState().snapshot;
          if (snapshot) {
            layer.recordSettledUsageSummary(id, snapshot);
          }
        }
      }
      setLiveStoreVersion((current) => current + 1);
    };

    const unsubscribes = [...leasesMap.values()].map((lease) =>
      lease.store.subscribe(inspectSnapshots),
    );
    if (changed || leasesMap.size > 0) {
      inspectSnapshots();
    }
    return () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
    };
  }, [activeSet, desiredLiveKey, layer]);

  return useMemo(() => {
    void liveStoreVersion;
    void settledRevision;
    const usage: ChildSessionUsage = {
      inputTokens: 0,
      outputTokens: 0,
      unknownCount: 0,
    };
    let activeSampleCount = 0;
    let currentOutputTokens = 0;
    const speeds: SessionOutputSpeed[] = [];

    for (const id of childIds) {
      const liveSnapshot =
        leasesMapRef.current.get(id)?.store.getState().snapshot ??
        layer.peek(id)?.getState().snapshot ??
        null;
      if (liveSnapshot) {
        const cumulative = liveSnapshot.usage.cumulative ?? null;
        if (!cumulative || readChildSessionTokenTotal(liveSnapshot) === null) {
          usage.unknownCount += 1;
        } else {
          usage.inputTokens += cumulative.inputTokens;
          usage.outputTokens += cumulative.outputTokens;
        }
        const observation = readLiveOutputObservation(liveSnapshot);
        if (observation) {
          activeSampleCount += 1;
          currentOutputTokens += observation.sample.estimatedTokens;
        }
        speeds.push(readSessionOutputSpeed(liveSnapshot, layer.liveOutputRates.read(liveSnapshot)));
        continue;
      }

      if (activeSet !== null && !activeSet.has(id)) {
        const settled = layer.readSettledUsageSummary(id);
        if (settled) {
          if (settled.known) {
            usage.inputTokens += settled.inputTokens;
            usage.outputTokens += settled.outputTokens;
          } else {
            usage.unknownCount += 1;
          }
          speeds.push({
            liveRate: null,
            average: settled.averageSpeed,
            pending: false,
          });
          continue;
        }
      }

      usage.unknownCount += 1;
    }

    const outputSpeed = combineOutputSpeeds(speeds);
    return {
      usage,
      currentOutputTokens: activeSampleCount > 0 ? currentOutputTokens : null,
      liveOutputRate: outputSpeed.liveRate,
      outputSpeed,
      childCount: childIds.length,
    };
  }, [activeSet, childIds, layer, liveStoreVersion, settledRevision]);
}

export function useSnapshotChildSessionTokenStats(
  layer: SessionDataLayer,
  sessionSnapshot: ConversationSnapshot | null,
  observedSessionId: string,
) {
  const childIds = useMemo(
    () => collectChildSessionIds(sessionSnapshot, observedSessionId),
    [sessionSnapshot?.subagents, sessionSnapshot?.workflowRuns, observedSessionId],
  );
  const activeChildIds = useMemo(
    () => collectActiveChildSessionIds(sessionSnapshot, observedSessionId),
    [
      sessionSnapshot?.subagents,
      sessionSnapshot?.backgroundWorks,
      sessionSnapshot?.workflowRuns,
      observedSessionId,
    ],
  );
  return useChildSessionTokenStats(layer, childIds, activeChildIds);
}
