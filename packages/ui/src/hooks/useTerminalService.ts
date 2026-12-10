/**
 * useTerminalService —— 终端服务 hooks
 */
import { useCallback, useRef } from "react";
import type { ITerminalService } from "@lcode/services";
import { createScopedTerminal, type TerminalExecutionScope } from "./terminalExecutionScope.js";

export type { TerminalExecutionScope } from "./terminalExecutionScope.js";

/** xterm 两条生命周期共用此 hook；活动会话变化不能重启已有 PTY，只影响下一次 create。 */
export function useTerminalCreate(
  terminalService: ITerminalService,
  scope?: TerminalExecutionScope,
): (params: Parameters<typeof createScopedTerminal>[1]) => ReturnType<ITerminalService["create"]> {
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  return useCallback(
    (params: Parameters<typeof createScopedTerminal>[1]) =>
      createScopedTerminal(terminalService, params, scopeRef.current),
    [terminalService],
  );
}
