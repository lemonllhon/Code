import { useCallback, useEffect, useRef, useState } from "react";
import type { ITeamChatService } from "@lcode/services";
import type {
  CreateTeamRoomInput,
  ListTeamMemoriesInput,
  ParseQuickTeamInput,
  QuickTeamDraft,
  SendTeamMessageInput,
  TeamChatChangeEvent,
  TeamMemoryEntry,
  TeamRoomControlInput,
  TeamRoomMutation,
  TeamRoomSnapshot,
  TeamRoomSummary,
} from "@lcode/shared";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { toast } from "@/components/ui/toast.js";
import { logger } from "@/shared/lib/logger.js";
import { teamCheckpointReason } from "./teamCheckpointView.js";

function mergeRoomSnapshot(
  prev: TeamRoomSnapshot | null,
  incoming: TeamRoomSnapshot | null,
): TeamRoomSnapshot | null {
  if (!incoming) return null;
  if (!prev || prev.room.roomId !== incoming.room.roomId) return incoming;
  if (incoming.messages.length === 0) {
    return { ...incoming, messages: prev.messages };
  }
  const bySeq = new Map(prev.messages.map((m) => [m.seq, m] as const));
  for (const msg of incoming.messages) bySeq.set(msg.seq, msg);
  const merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  return { ...incoming, messages: merged };
}

export function useOptionalTeamChatService(
  overrideService?: ITeamChatService | null,
): ITeamChatService | null {
  const baseServices = useBaseWorkspaceServices();
  return overrideService ?? baseServices.teamChatService ?? null;
}

/** 换段与移除成员必须等在途会话登记完成，服务拒绝时保留原选择。 */
export function useTeamBindingChange() {
  const { intl } = useLCodeIntl();
  return useCallback(
    async (request: Promise<unknown>) => {
      try {
        await request;
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const id = message.includes("TEAM_DELETE_BUSY")
          ? "teamChat.delete.busy"
          : "teamChat.room.bindingFailed";
        toast(intl.formatMessage({ id }), { variant: "warning" });
        return false;
      }
    },
    [intl],
  );
}

export function useTeamRoomArchive(service: ITeamChatService | null) {
  const { intl } = useLCodeIntl();
  return useCallback(
    async (roomId: string, archived: boolean) => {
      if (!service) return false;
      try {
        await service.mutateRoom({ kind: "archive", roomId, archived });
        return true;
      } catch {
        toast(intl.formatMessage({ id: "teamChat.hub.archiveFailed" }), { variant: "warning" });
        return false;
      }
    },
    [intl, service],
  );
}

export function useTeamChatSummaryList(
  overrideService?: ITeamChatService | null,
  { enabled = true, archived = false }: { enabled?: boolean; archived?: boolean } = {},
): {
  rooms: readonly TeamRoomSummary[];
  attentionCount: number;
  loading: boolean;
  failed: boolean;
  refresh: () => Promise<void>;
} {
  const service = useOptionalTeamChatService(overrideService);
  const [rooms, setRooms] = useState<readonly TeamRoomSummary[]>([]);
  const [loading, setLoading] = useState(Boolean(service && enabled));
  const [failed, setFailed] = useState(false);
  const listRequest = useRef(0);

  const refresh = useCallback(async () => {
    // 删除前的 updated 可能比 deleted 触发的查询更晚返回，只有最新请求能更新列表。
    const request = ++listRequest.current;
    if (!service || !enabled) {
      setRooms([]);
      setLoading(false);
      return;
    }
    try {
      const list = await service.listRooms({ includeArchived: archived });
      if (request !== listRequest.current) return;
      setRooms(list.filter((item) => (item.room.archivedAt !== undefined) === archived));
      setFailed(false);
    } catch (error) {
      if (request === listRequest.current) setFailed(true);
      logger.warn("[TeamChat] listRooms failed", error);
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, [archived, enabled, service]);

  useEffect(() => {
    if (!enabled) return;
    setRooms([]);
    setLoading(true);
    setFailed(false);
    void refresh();
    if (!service) return;
    const sub = service.onDidChange((event) => {
      // 流式进度仅驱动当前打开群聊的增量快照，不反复重拉侧栏群列表。
      if (event.kind === "progress") return;
      if (event.kind === "deleted") {
        setRooms((prev) => prev.filter((item) => item.room.roomId !== event.roomId));
      }
      void refresh();
    });
    return () => {
      listRequest.current++;
      sub.dispose();
    };
  }, [enabled, refresh, service]);

  const attentionCount = rooms.reduce(
    (sum, item) =>
      sum +
      (item.room.deletionPending ||
      item.room.status === "paused_approval" ||
      item.pendingApprovalCount > 0 ||
      teamCheckpointReason(item.room, item.members)
        ? 1
        : 0),
    0,
  );

  return { rooms, attentionCount, loading, failed, refresh };
}

export function useTeamChatRoomState(
  roomId: string | null,
  overrideService?: ITeamChatService | null,
) {
  const service = useOptionalTeamChatService(overrideService);
  const [snapshot, setSnapshot] = useState<TeamRoomSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const latestSeqRef = useRef<number>(0);
  const generation = useRef(0);
  const snapshotReads = useRef({ next: 0, applied: 0 });

  const applySnapshot = useCallback(
    (version: number, read: number, snap: TeamRoomSnapshot | null, incremental = false) => {
      // 原模型或换模重试可能立即失败。失败消息触发的读取先到时，不能再用派发时
      // “仍在执行”的控制回包覆盖断点。工具进度也可能同序号更新，故所有快照共用请求顺序。
      if (version !== generation.current || read < snapshotReads.current.applied) return;
      if (snap && (snap.room.roomId !== roomId || snap.latestSeq < latestSeqRef.current)) return;
      snapshotReads.current.applied = read;
      latestSeqRef.current = snap?.latestSeq ?? 0;
      setSnapshot((prev) => (incremental ? mergeRoomSnapshot(prev, snap) : snap));
    },
    [roomId],
  );

  const loadSnapshot = useCallback(
    async (incremental: boolean) => {
      // 全量刷新、切换群和删除使旧请求失效；同一批流式增量仍按消息序号合并。
      const version = incremental ? generation.current : ++generation.current;
      if (!service || !roomId) {
        setSnapshot(null);
        setLoading(false);
        latestSeqRef.current = 0;
        return;
      }
      if (!incremental) setLoading(true);
      const read = ++snapshotReads.current.next;
      try {
        const snap = await service.getRoomSnapshot({
          roomId,
          ...(incremental && latestSeqRef.current > 0 ? { afterSeq: latestSeqRef.current } : {}),
        });
        applySnapshot(version, read, snap, incremental);
      } catch (error) {
        logger.warn("[TeamChat] getRoomSnapshot failed", error);
      } finally {
        if (version === generation.current) setLoading(false);
      }
    },
    [applySnapshot, roomId, service],
  );

  useEffect(() => {
    latestSeqRef.current = 0;
    void loadSnapshot(false);
    if (!service || !roomId) return;
    const sub = service.onDidChange((event: TeamChatChangeEvent) => {
      if (event.notice) {
        toast(event.notice.summary);
      }
      if (event.roomId !== roomId) return;
      if (event.kind === "deleted") {
        generation.current++;
        latestSeqRef.current = 0;
        setLoading(false);
        setSnapshot(null);
        return;
      }
      void loadSnapshot(
        event.kind === "message" || event.kind === "notice" || event.kind === "progress",
      );
    });
    return () => {
      generation.current++;
      sub.dispose();
    };
  }, [loadSnapshot, roomId, service]);

  const parseQuickTeam = useCallback(
    async (input: ParseQuickTeamInput): Promise<QuickTeamDraft | null> => {
      if (!service) return null;
      return service.parseQuickTeam(input);
    },
    [service],
  );

  const createRoom = useCallback(
    async (input: CreateTeamRoomInput): Promise<TeamRoomSnapshot | null> => {
      if (!service) return null;
      return service.createRoom(input);
    },
    [service],
  );

  const sendMessage = useCallback(
    async (input: SendTeamMessageInput) => {
      if (!service) return null;
      const version = generation.current;
      const receipt = await service.sendMessage(input);
      if (version === generation.current) void loadSnapshot(true);
      return receipt;
    },
    [loadSnapshot, service],
  );

  const mutateRoom = useCallback(
    async (mutation: TeamRoomMutation): Promise<TeamRoomSnapshot | null> => {
      if (!service) return null;
      const version = generation.current;
      const read = ++snapshotReads.current.next;
      const next = await service.mutateRoom(mutation);
      if (next) applySnapshot(version, read, next);
      return next;
    },
    [applySnapshot, service],
  );

  const controlRoom = useCallback(
    async (input: TeamRoomControlInput): Promise<TeamRoomSnapshot | null> => {
      if (!service) return null;
      const version = generation.current;
      const read = ++snapshotReads.current.next;
      const next = await service.controlRoom(input);
      applySnapshot(version, read, next);
      return next;
    },
    [applySnapshot, service],
  );

  const listMemories = useCallback(
    async (input: ListTeamMemoriesInput): Promise<readonly TeamMemoryEntry[]> => {
      if (!service) return [];
      return service.listMemories(input);
    },
    [service],
  );

  return {
    service,
    snapshot,
    loading,
    reload: () => loadSnapshot(false),
    parseQuickTeam,
    createRoom,
    sendMessage,
    mutateRoom,
    controlRoom,
    listMemories,
  };
}
