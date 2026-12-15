import { useEffect, useState } from "react";
import type { PairingDeepLinkRoute } from "./pairingDeepLink.js";
import { PairingActionButton, PairingShell } from "./PairingShell.js";
import {
  clearStoredPairingCredential,
  loadStoredPairingCredential,
  saveStoredPairingCredential,
} from "./pairingCredentialStore.js";
import type { PairingFailureKey } from "./pairingFrames.js";
import {
  FAILURE_COPY,
  PAIRING_COPY,
  resolvePairingLocale,
  type PairingLocale,
} from "./pairingCopy.js";
export { resolvePairingLocale, type PairingLocale };
import {
  finishRootRecovery,
  isRootRecoveryEntry,
  returnRootRecoveryToWebsite,
} from "./rootRecovery.js";
import {
  CREDENTIAL_DEATH_KEYS,
  DATA_SOCKET_RETRY_DEADLINE_MS,
  DATA_SOCKET_RETRY_DELAY_MS,
  DATA_SOCKET_RETRY_KEYS,
  scheduleMirrorReconnectReload,
  shouldFallbackToPairingCapability,
} from "./mirrorReconnect.js";
import {
  buildDataSocketUrl,
  buildPairingSocketUrl,
  connectBridgedDataSocket,
  MobileBridgeError,
  openPairingSocket,
  preloadMobileClient,
  type MobileBridgeMetadata,
  type MobileDataServices,
  type PairingSocketOutcome,
} from "./pairingSockets.js";

export type PairingPhaseKind = "connecting" | "waiting-confirm" | "bridging" | "failed";

type PairingPhase =
  | { kind: "connecting" }
  | { kind: "waiting-confirm" }
  | { kind: "bridging" }
  | { kind: "failed"; key: PairingFailureKey; detail?: string };

// 链路瞬时故障:capability 未被 Worker 消费或凭据仍有效时,整页刷新可重试;
// busy 也归入可重试——旧桥槽由 Worker 心跳回收后,同凭据重连即可成功。
const RETRYABLE_KEYS: ReadonlySet<PairingFailureKey> = new Set([
  "network",
  "timeout",
  "heartbeat",
  "bridge-timeout",
  "busy",
  "disconnected",
  "replaced",
]);

function outcomeToFailureKey(
  outcome: Exclude<PairingSocketOutcome, { kind: "accepted" }>,
): PairingFailureKey {
  switch (outcome.kind) {
    case "rejected":
      return "rejected";
    case "worker-error":
      return "worker-error";
    case "failed":
      return outcome.key;
  }
}

export function MobilePairingPage({
  route,
  onConnected,
  onPhaseChange,
  onBridgeMetadata,
  onSessionDisconnected,
}: {
  route: PairingDeepLinkRoute;
  onConnected: (services: MobileDataServices) => void;
  onPhaseChange?: (phase: PairingPhaseKind) => void;
  onBridgeMetadata?: (metadata: MobileBridgeMetadata) => void;
  onSessionDisconnected?: (closeKey: PairingFailureKey) => void;
}) {
  const [phase, setPhase] = useState<PairingPhase>({ kind: "connecting" });
  const locale = resolvePairingLocale();
  const copy = PAIRING_COPY[locale];

  useEffect(() => {
    onPhaseChange?.(phase.kind);
  }, [onPhaseChange, phase.kind]);

  useEffect(() => {
    document.title = copy.documentTitle;
    // 与 share 页先例一致(main.tsx:129-131):无障碍与浏览器翻译依赖文档语言声明。
    document.documentElement.lang = locale;
  }, [copy.documentTitle, locale]);

  useEffect(() => {
    let disposed = false;
    const entryHref = window.location.href;
    const rootRecovery = isRootRecoveryEntry(window.location);
    const entryCredential = rootRecovery
      ? loadStoredPairingCredential()?.deviceCredential
      : undefined;
    const fail = (phase: Extract<PairingPhase, { kind: "failed" }>) => {
      if (disposed) return;
      if (rootRecovery && returnRootRecoveryToWebsite(phase.key, entryHref, entryCredential))
        return;
      setPhase(phase);
    };

    const connectDataSocketOnce = async (
      roomId: string,
      deviceCredential: string,
    ): Promise<{ ok: true } | { ok: false; key: PairingFailureKey }> => {
      try {
        await preloadMobileClient();
      } catch {
        return { ok: false, key: "network" };
      }
      if (disposed) {
        return { ok: false, key: "network" };
      }
      setPhase({ kind: "bridging" });
      let handedOff = false;
      try {
        const services = await connectBridgedDataSocket(
          buildDataSocketUrl(roomId, deviceCredential),
          // 接管后断链:网络类死亡在 Worker 宽限窗口内自动刷新重连(§3.3)；
          // 桌面主动断开(4009)/停止/吊销(4007)/被新连接接管(4008 replaced)或刷新预算耗尽时，
          // 交由上层展示非破坏性断链浮层，避免工作区静默僵死。
          (key) => {
            if (!handedOff) return;
            if (CREDENTIAL_DEATH_KEYS.has(key))
              clearStoredPairingCredential(
                key === "revoked" ? undefined : roomId,
                deviceCredential,
              );
            const reloaded = scheduleMirrorReconnectReload(key);
            if (!reloaded) {
              onSessionDisconnected?.(key);
            }
          },
          (metadata) => {
            if (!disposed) onBridgeMetadata?.(metadata);
          },
        );
        if (!disposed) {
          // 跨房间恢复成功后记录新房间，避免后续把其已消费链接误判为新配对链接。
          const stored = loadStoredPairingCredential();
          if (stored?.deviceCredential === deviceCredential && stored.roomId !== roomId) {
            saveStoredPairingCredential({ ...stored, roomId });
          }
          handedOff = true;
          if (rootRecovery && window.location.href === entryHref) finishRootRecovery();
          onConnected(services);
        }
        return { ok: true };
      } catch (error) {
        return { ok: false, key: error instanceof MobileBridgeError ? error.key : "network" };
      }
    };

    const connectDataSocket = async (
      roomId: string,
      deviceCredential: string,
    ): Promise<{ ok: true } | { ok: false; key: PairingFailureKey }> => {
      // 4008 busy:旧套接字无 FIN 死亡时,Worker 需等约 75s 心跳回收才释放桥槽
      // (room.ts:795-811),且 busy 不计失败(room.ts:289-295)——在截止时间内
      // 对 busy/网络类失败有界重试,避免移动端闪断直接落到终态失败页。
      const deadline = Date.now() + DATA_SOCKET_RETRY_DEADLINE_MS;
      for (;;) {
        const result = await connectDataSocketOnce(roomId, deviceCredential);
        if (disposed || result.ok || !DATA_SOCKET_RETRY_KEYS.has(result.key)) {
          return result;
        }
        if (deadline - Date.now() <= DATA_SOCKET_RETRY_DELAY_MS) {
          return result;
        }
        await new Promise((resolveDelay) => setTimeout(resolveDelay, DATA_SOCKET_RETRY_DELAY_MS));
        if (disposed) {
          return result;
        }
      }
    };

    const run = async (): Promise<void> => {
      // 凭据来源优先级(契约 §4.3.2/§3.3):设备凭据跨房间有效——桌面每次 room.create
      // 都按持久化设备表重注册(worker room.ts mergeDevices),因此即使深链指向新房间,
      // 也先凭已存凭据免二次确认重连；仅不同房间的鉴权失败可用新 capability 再确认。
      // 两者皆无则按 §5 显示配对失败。
      const stored = loadStoredPairingCredential();
      const routeRoomId = route.roomId;

      if (stored && routeRoomId !== null) {
        const result = await connectDataSocket(routeRoomId, stored.deviceCredential);
        if (disposed || result.ok) {
          return;
        }
        if (CREDENTIAL_DEATH_KEYS.has(result.key)) {
          // 凭据本身已死(吊销/鉴权失效):清掉本地凭据
          clearStoredPairingCredential(
            result.key === "revoked" ? undefined : stored.roomId,
            stored.deviceCredential,
          );
        }
        if (
          !shouldFallbackToPairingCapability({
            key: result.key,
            storedRoomId: stored.roomId,
            routeRoomId,
            hasCapability: route.capability !== null,
          })
        ) {
          // 重连失败不等于新配对：保留网络/房间错误及有效凭据，不重放原扫码链接。
          fail({ kind: "failed", key: result.key });
          return;
        }
        // 深链还带未消费的 capability:回退完整双方授权
      }

      if (routeRoomId === null || route.capability === null) {
        fail({ kind: "failed", key: "invalid-link" });
        return;
      }

      setPhase({ kind: "connecting" });
      const outcome = await openPairingSocket(
        buildPairingSocketUrl(routeRoomId, route.capability),
        () => {
          if (!disposed) {
            void preloadMobileClient().catch(() => {});
            setPhase({ kind: "waiting-confirm" });
          }
        },
      );
      if (disposed) {
        return;
      }
      if (outcome.kind !== "accepted") {
        fail({
          kind: "failed",
          key: outcomeToFailureKey(outcome),
          detail:
            outcome.kind === "rejected"
              ? outcome.reason
              : outcome.kind === "worker-error"
                ? outcome.message
                : undefined,
        });
        return;
      }

      // accepted 的凭据明文只出现这一次：先交给持久存储入口，再建数据通道。
      saveStoredPairingCredential({
        roomId: routeRoomId,
        deviceId: outcome.deviceId,
        deviceCredential: outcome.deviceCredential,
        grantedAt: Date.now(),
      });
      const result = await connectDataSocket(routeRoomId, outcome.deviceCredential);
      if (!disposed && !result.ok) {
        if (CREDENTIAL_DEATH_KEYS.has(result.key)) {
          clearStoredPairingCredential(
            result.key === "revoked" ? undefined : routeRoomId,
            outcome.deviceCredential,
          );
        }
        fail({ kind: "failed", key: result.key });
      }
    };

    void run().catch((error: unknown) => {
      // run 内部已把可预期失败映射为 phase;这里只兜真正未预期的异常
      if (!disposed) {
        fail({
          kind: "failed",
          key: "network",
          detail: error instanceof Error ? error.message : undefined,
        });
      }
    });

    return () => {
      disposed = true;
    };
  }, [route, onConnected, onBridgeMetadata, onSessionDisconnected]);

  if (phase.kind === "failed") {
    // 稳定房间离线/停止并不撤销设备；旧提示要求重新扫码，会把恢复误导成再次授权。
    const remembered =
      loadStoredPairingCredential()?.roomId === route.roomId &&
      !CREDENTIAL_DEATH_KEYS.has(phase.key);
    const retryable =
      RETRYABLE_KEYS.has(phase.key) ||
      (remembered && ["room-missing", "stopped", "expired", "disconnected"].includes(phase.key));
    return (
      <PairingShell phase="failed">
        <div className="lcode-pairing-header">
          <span className="lcode-pairing-dot lcode-pairing-dot--error" />
          <h1 className="lcode-pairing-title">{copy.failedTitle}</h1>
        </div>
        <p className="lcode-pairing-text lcode-pairing-text--break">
          {FAILURE_COPY[phase.key][locale]}
          {phase.detail ? ` ${phase.detail}` : ""}
        </p>
        <p className="lcode-pairing-text">
          {remembered && retryable
            ? copy.rememberedRetryHint
            : retryable
              ? copy.retryHint
              : copy.staleLinkHint}
        </p>
        {retryable ? (
          <PairingActionButton onClick={() => window.location.reload()}>
            {copy.retry}
          </PairingActionButton>
        ) : null}
      </PairingShell>
    );
  }

  const statusText =
    phase.kind === "connecting"
      ? copy.connecting
      : phase.kind === "waiting-confirm"
        ? copy.waitingTitle
        : copy.bridgingTitle;

  return (
    <PairingShell phase={phase.kind}>
      <div className="lcode-pairing-header">
        <span className="lcode-pairing-dot lcode-pairing-dot--active" />
        <h1 className="lcode-pairing-title">{statusText}</h1>
      </div>
      {phase.kind === "waiting-confirm" ? (
        <p className="lcode-pairing-text">{copy.waitingHint}</p>
      ) : null}
    </PairingShell>
  );
}
