import type { SessionId } from "@lcode/contracts";
import type { SqliteStoreAccess } from "./store-access.js";
import type { SessionStoreDebugCounts } from "./options.js";
import * as debugRepository from "./repositories/debug.js";
export const diagnosticStoreMethods = {
  debugMigrationIds(this: SqliteStoreAccess): string[] {
    return debugRepository.debugMigrationIds(this.db);
  },
  debugCounts(this: SqliteStoreAccess, sessionID?: SessionId): SessionStoreDebugCounts {
    return debugRepository.debugCounts(this.db, sessionID);
  },
};
