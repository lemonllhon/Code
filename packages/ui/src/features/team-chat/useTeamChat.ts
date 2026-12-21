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
import { toast } from "@/components/ui/toast.js";
import { logger } from "@/shared/lib/logger.js";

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

export function useTeamChatSummaryList(
  overrideService?: ITeamChatService | null,
  enabled = true,
): {
  rooms: readonly TeamRoomSummary[];
  attentionCount: number;
  loading: boolean;
  refresh: () => Promise<void>;
} {
  const service = useOptionalTeamChatService(overrideService);
  const [rooms, setRooms] = useState<readonly TeamRoomSummary[]>([]);
  const [loading, setLoading] = useState(Boolean(service && enabled));

  const refresh = useCallback(async () => {
    if (!service || !enabled) {
      setRooms([]);
      setLoading(false);
      return;
    }
    try {
      const list = await service.listRooms({ includeArchived: false });
      setRooms(list);
    } catch (error) {
      logger.warn("[TeamChat] listRooms failed", error);
    } finally {
      setLoading(false);
    }
  }, [enabled, service]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    if (!service) return;
    const sub = service.onDidChange((event) => {
      // 流式进度仅驱动当前打开群聊的增量快照，不反复重拉侧栏群列表。
      if (event.kind === "progress") return;
      void refresh();
    });
    return () => sub.dispose();
  }, [enabled, refresh, service]);

  const attentionCount = rooms.reduce(
    (sum, item) =>
      sum +
      (item.room.status === "paused_rate_limit" ||
      item.room.status === "paused_approval" ||
      item.room.status === "paused_stagnant" ||
      item.pendingApprovalCount > 0 ||
      item.rateLimitedMemberCount > 0
        ? 1
        : 0),
    0,
  );

  return { rooms, attentionCount, loading, refresh };
}

export function useTeamChatRoomState(
  roomId: string | null,
  overrideService?: ITeamChatService | null,
) {
  const service = useOptionalTeamChatService(overrideService);
  const [snapshot, setSnapshot] = useState<TeamRoomSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const latestSeqRef = useRef<number>(0);

  const loadSnapshot = useCallback(
    async (incremental: boolean) => {
      if (!service || !roomId) {
        setSnapshot(null);
        latestSeqRef.current = 0;
        return;
      }
      if (!incremental) setLoading(true);
      try {
        const snap = await service.getRoomSnapshot({
          roomId,
          ...(incremental && latestSeqRef.current > 0 ? { afterSeq: latestSeqRef.current } : {}),
        });
        if (snap) {
          latestSeqRef.current = Math.max(latestSeqRef.current, snap.latestSeq);
          setSnapshot((prev) => (incremental ? mergeRoomSnapshot(prev, snap) : snap));
        } else {
          setSnapshot(null);
        }
      } catch (error) {
        logger.warn("[TeamChat] getRoomSnapshot failed", error);
      } finally {
        setLoading(false);
      }
    },
    [roomId, service],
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
        setSnapshot(null);
        return;
      }
      void loadSnapshot(
        event.kind === "message" || event.kind === "notice" || event.kind === "progress",
      );
    });
    return () => sub.dispose();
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
      const receipt = await service.sendMessage(input);
      void loadSnapshot(true);
      return receipt;
    },
    [loadSnapshot, service],
  );

  const mutateRoom = useCallback(
    async (mutation: TeamRoomMutation): Promise<TeamRoomSnapshot | null> => {
      if (!service) return null;
      const next = await service.mutateRoom(mutation);
      if (next && next.room.roomId === roomId) {
        latestSeqRef.current = next.latestSeq;
        setSnapshot(next);
      }
      return next;
    },
    [roomId, service],
  );

  const controlRoom = useCallback(
    async (input: TeamRoomControlInput): Promise<TeamRoomSnapshot | null> => {
      if (!service) return null;
      const next = await service.controlRoom(input);
      if (next.room.roomId === roomId) {
        latestSeqRef.current = next.latestSeq;
        setSnapshot(next);
      }
      return next;
    },
    [roomId, service],
  );

  const deleteRoom = useCallback(
    async (targetRoomId: string): Promise<boolean> => {
      if (!service) return false;
      await service.mutateRoom({ kind: "delete", roomId: targetRoomId });
      return true;
    },
    [service],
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
    deleteRoom,
    listMemories,
  };
}
