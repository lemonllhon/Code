import { createContext, useContext, useLayoutEffect, type ReactNode } from "react";

export type ToolWindowMoveGuard = {
  prepare: () => Promise<boolean>;
  suspend?: () => (() => void) | undefined;
};
const Context = createContext<Set<ToolWindowMoveGuard> | null>(null);

export function ToolWindowMoveProvider({
  guards,
  children,
}: {
  guards: Set<ToolWindowMoveGuard>;
  children: ReactNode;
}) {
  return <Context.Provider value={guards}>{children}</Context.Provider>;
}

/** webview 跨 document 前先获得 Main 的 teardown ACK，禁止绕过 guest 生命周期。 */
export function useBeforeToolWindowMove(
  prepare: () => Promise<boolean>,
  suspend?: ToolWindowMoveGuard["suspend"],
) {
  const guards = useContext(Context);
  useLayoutEffect(() => {
    const guard = { prepare, suspend };
    guards?.add(guard);
    return () => {
      guards?.delete(guard);
    };
  }, [prepare, suspend, guards]);
}
