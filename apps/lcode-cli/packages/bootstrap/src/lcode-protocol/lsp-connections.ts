import type { LspConnectionObserver } from "@lcode/contracts";
import {
  lcodeLspConnectionsChangedSchema,
  lcodeProtocolNotifications,
  type LCodeLspConnectionsChanged,
} from "@lcode/shared";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";

/** One live projection per stdio server, shared by app and project-native owners. */
export function createLspConnectionObserver({
  notify,
  logger,
}: Pick<LCodeProtocolAgentServerContext, "notify" | "logger">): LspConnectionObserver {
  const active = new Set<LCodeLspConnectionsChanged["connections"][number]>();
  let sequence = 0;
  function publish() {
    try {
      notify({
        method: lcodeProtocolNotifications.lspConnectionsChanged,
        params: lcodeLspConnectionsChangedSchema.parse({
          sequence: ++sequence,
          connections: [...active],
        }),
      });
    } catch {
      // Status delivery must never prevent a query or the release of its child process.
      logger?.warn("LSP connection snapshot unavailable", {
        event: "lsp.connections.notify_failed",
      });
    }
  }
  return (connection) => {
    // 逐实例校验并复制，避免异常远端身份阻断其他连接的注销通知。
    const entry = lcodeLspConnectionsChangedSchema.shape.connections.element.safeParse(connection);
    if (!entry.success) {
      logger?.warn("Invalid LSP connection metadata", { event: "lsp.connections.invalid" });
      return () => {};
    }
    const instance = entry.data;
    active.add(instance);
    publish();
    return () => {
      if (active.delete(instance)) publish();
    };
  };
}
