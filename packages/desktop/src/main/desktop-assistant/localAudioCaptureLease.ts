import { randomUUID } from "node:crypto";

export type LocalAudioCaptureHolderKind = "window" | "assistant";

export interface LocalAudioCaptureLeaseGrant {
  holderKind: LocalAudioCaptureHolderKind;
  holderId: string;
  leaseId: string;
  generation: number;
}

export type LocalAudioCaptureAcquireResult =
  | ({ acquired: true } & LocalAudioCaptureLeaseGrant)
  | {
      acquired: false;
      reason: "occupied";
      holderKind: LocalAudioCaptureHolderKind;
      holderId: string;
    };

/**
 * Desktop Main 独占的本机麦克风采音资格协调器。
 *
 * 覆盖本应用的多个主窗口与唯一 Rust 助手进程：
 * - 仅保存设备占用者身份与单调代次，绝不保存音频字节或会话业务态；
 * - 第二个请求只能得到 occupied 提示，禁止抢停当前采音；
 * - 显式释放、异常、窗口/进程退出均释放占用，且旧释放事件绝不清除新占用。
 */
export function createLocalAudioCaptureLease(onAssistantReleased?: () => void) {
  let active: LocalAudioCaptureLeaseGrant | null = null;
  let generation = 0;

  function acquire(params: {
    holderKind: LocalAudioCaptureHolderKind;
    holderId: string;
  }): LocalAudioCaptureAcquireResult {
    const holderId = params.holderId.trim();
    if (!holderId) {
      throw new Error("Local audio capture holderId is required");
    }
    if (active) {
      return {
        acquired: false,
        reason: "occupied",
        holderKind: active.holderKind,
        holderId: active.holderId,
      };
    }
    generation += 1;
    active = {
      holderKind: params.holderKind,
      holderId,
      leaseId: randomUUID(),
      generation,
    };
    return { acquired: true, ...active };
  }

  function release(params: { leaseId: string; generation: number }): boolean {
    if (!active) return false;
    if (active.leaseId !== params.leaseId || active.generation !== params.generation) {
      return false;
    }
    // 仅录音时没有 CUA 结束事件。清空有效租约后通知 Main 重新检查延迟升级，旧代次不触发。
    const wasAssistant = active.holderKind === "assistant";
    active = null;
    if (wasAssistant) onAssistantReleased?.();
    return true;
  }

  function releaseByHolder(holderKind: LocalAudioCaptureHolderKind, holderId: string): boolean {
    if (!active || active.holderKind !== holderKind || active.holderId !== holderId) {
      return false;
    }
    return release(active);
  }

  function current(): LocalAudioCaptureLeaseGrant | null {
    return active ? { ...active } : null;
  }

  return {
    acquire,
    release,
    releaseByHolder,
    current,
  };
}
