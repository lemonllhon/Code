import { readInheritedSelectionContext } from "./repositories/selection-context-read.js";
import { saveMessageSync } from "./repositories/messages.js";
import type { MessagePart, SessionStorePort } from "@lcode/contracts";
import type { SqliteStoreAccess } from "./store-access.js";
import * as parts from "./repositories/message-parts.js";

function materializeInheritedMessage(
  store: SqliteStoreAccess,
  input: {
    sessionID: import("@lcode/contracts").SessionId;
    messageID: import("@lcode/contracts").MessageId;
  },
): void {
  if (
    !/^msg_[a-f0-9]{32}$/.test(input.messageID) ||
    store.db
      .prepare("select 1 from message where id=? and session_id=?")
      .get(input.messageID, input.sessionID)
  )
    return;
  const inherited = readInheritedSelectionContext(store.db, input.sessionID).find(
    (m) => m.info.id === input.messageID,
  );
  if (inherited) saveMessageSync(store.db, inherited.info);
}

// 与其它 store 方法模块相同，只借用唯一连接与写守卫，不持有独立缓存或事务队列。
export const messagePartMethods = {
  async savePart(
    this: SqliteStoreAccess,
    input: MessagePart,
    copyFrom?: Parameters<SessionStorePort["savePart"]>[1],
  ): Promise<void> {
    this.throwBeforeWrite();
    if (!/^msg_[a-f0-9]{32}$/.test(input.messageID))
      return parts.savePart(this.db, input, copyFrom);
    this.db.exec("savepoint selection_context_override");
    try {
      materializeInheritedMessage(this, input);
      parts.savePartSync(this.db, input, copyFrom);
      this.db.exec("release savepoint selection_context_override");
    } catch (error) {
      this.db.exec(
        "rollback to savepoint selection_context_override; release savepoint selection_context_override",
      );
      throw error;
    }
  },
  async saveParts(
    this: SqliteStoreAccess,
    input: Parameters<SessionStorePort["saveParts"]>[0],
  ): Promise<void> {
    this.throwBeforeWrite();
    parts.saveParts(this.db, input, () => materializeInheritedMessage(this, input));
  },
};
