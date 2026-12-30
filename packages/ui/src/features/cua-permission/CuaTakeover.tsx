import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Hand } from "lucide-react";
import type { CommandAck, SessionControl } from "@lcode/shared/lcode-protocol-v4";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

type State = "ready" | "stopping" | "released" | "unknown";
interface Action {
  toolCallId: string;
  state: State;
  takeOver: () => void;
}
const Context = createContext<Action | null>(null);

interface Props {
  enabled: boolean;
  workspaceKey: string;
  sessionId: string | null;
  turn?: SessionControl["cuaTurn"];
  settled?: boolean;
  dispatch: (
    type: "takeOverComputerUse",
    payload: { expectedTurnId: string },
    sessionId: string,
  ) => Promise<Pick<CommandAck, "status">>;
  children: ReactNode;
}

export function CuaTakeoverProvider({
  enabled,
  workspaceKey,
  sessionId,
  turn,
  settled = false,
  dispatch,
  children,
}: Props) {
  const [receipt, setReceipt] = useState<{
    scope: string;
    owner: string;
    toolCallId: string;
    state: State;
  }>();
  const request = useRef<{ scope: string } | undefined>(undefined);
  useEffect(() => {
    if (!receipt) return;
    const owner = JSON.stringify([workspaceKey, sessionId]);
    const current = turn
      ? receipt.scope === JSON.stringify([workspaceKey, sessionId, turn.turnId])
      : settled;
    if (enabled && receipt.owner === owner && current) return;
    // 新轮即使没有电脑操作，也要使上一轮的回执和在途请求同时失效，避免结束时误报已释放。
    if (request.current?.scope === receipt.scope) request.current = undefined;
    setReceipt((previous) => (previous?.scope === receipt.scope ? undefined : previous));
  }, [enabled, receipt, sessionId, settled, turn, workspaceKey]);
  const value = useMemo<Action | null>(() => {
    if (!enabled || !sessionId) return null;
    const owner = JSON.stringify([workspaceKey, sessionId]);
    // 工具取消可能比释放回执更早结束本轮。已结束的会话保留结果，不能重新发起接管。
    if (!turn)
      return settled && receipt?.owner === owner
        ? {
            toolCallId: receipt.toolCallId,
            state: receipt.state,
            takeOver: () => {},
          }
        : null;
    const scope = JSON.stringify([workspaceKey, sessionId, turn.turnId]);
    const state = receipt?.scope === scope ? receipt.state : "ready";
    return {
      toolCallId: turn.toolCallId,
      state,
      takeOver() {
        if (state !== "ready" || request.current?.scope === scope) return;
        const ticket = { scope, owner, toolCallId: turn.toolCallId };
        request.current = ticket;
        setReceipt({ ...ticket, state: "stopping" });
        void dispatch("takeOverComputerUse", { expectedTurnId: turn.turnId }, sessionId)
          .then(
            (ack) => (ack.status === "accepted" ? ("released" as const) : ("unknown" as const)),
            () => "unknown" as const,
          )
          .then((result) => {
            // 输入区和工具行共用一次命令，旧会话迟到的结果不能覆盖当前接管。
            if (request.current === ticket) setReceipt({ ...ticket, state: result });
          });
      },
    };
  }, [dispatch, enabled, receipt, sessionId, turn, workspaceKey, settled]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function CuaTakeoverControl({ toolCallId }: { toolCallId?: string }) {
  const action = useContext(Context);
  const { intl } = useLCodeIntl();
  if (!action || (toolCallId !== undefined && action.toolCallId !== toolCallId)) return null;
  const message = intl.formatMessage({ id: `chat.cua.takeover.${action.state}` });
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 py-1 text-ui-sm">
      {toolCallId === undefined ? (
        <span className="text-foreground-subtle">
          {intl.formatMessage({ id: "chat.cua.takeover.scope" })}
        </span>
      ) : null}
      {action.state === "ready" ? (
        <Button type="button" size="xs" variant="outline" onClick={action.takeOver}>
          <Hand className="size-3.5" />
          {message}
        </Button>
      ) : (
        <span
          role="status"
          className={action.state === "unknown" ? "text-warning" : "text-foreground-subtle"}
        >
          {message}
        </span>
      )}
    </div>
  );
}

// 仅显示工具自报结果。文本没有权限语义，不可参与接管、授权或原生输入裁决。
export function CuaResultLabel({ text }: { text?: string }) {
  const { intl } = useLCodeIntl();
  if (!text?.includes("lcode_cua_outcome")) return null;
  const messages: ReactNode[] = [];
  for (const line of text.split("\n")) {
    if (line.length > 512 || !line.includes('"lcode_cua_outcome"')) continue;
    try {
      const row = JSON.parse(line);
      if (row?.type !== "lcode_cua_outcome" || row.retryable !== false) continue;
      const id =
        row.status === "confirmed" && row.dispatch === "sent"
          ? "confirmed"
          : row.status === "unconfirmed" && ["possibly_sent", "sent"].includes(row.dispatch)
            ? "unconfirmed"
            : row.status === "not_executed" && row.dispatch === "not_sent"
              ? "not_executed"
              : null;
      if (!id) continue;
      messages.push(
        <span
          key={messages.length}
          className={id === "unconfirmed" ? "text-warning" : "text-foreground-subtle"}
        >
          {intl.formatMessage({ id: `chat.cua.outcome.${id}` })}
        </span>,
      );
    } catch {
      continue;
    }
  }
  return messages.length ? <div className="flex flex-wrap gap-2 text-ui-sm">{messages}</div> : null;
}
