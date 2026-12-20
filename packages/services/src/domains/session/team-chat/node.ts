import type { TeamRoom } from "@lcode/shared";
import { getTeamChatDatabasePath } from "#src/foundation/paths.js";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
export { ITeamChatService } from "./contract.js";
import type { ITeamChatService } from "./contract.js";
import { TeamChatSqliteStore } from "./adapters/sqliteStore.js";
import { createAgentSessionBridge } from "./adapters/agentSessionBridge.js";
import { createTeamChatAppService } from "./app/service.js";
import type { TeamMemberExecutionPort } from "./app/ports.js";

export type TeamChatAgentResolver = (room: TeamRoom) => ILCodeAgentService | null;

export interface CreateTeamChatServiceOptions {
  dbPath?: string;
  resolveAgentService?: TeamChatAgentResolver;
  memberRunner?: TeamMemberExecutionPort;
  now?: () => number;
}

export function createHostTeamChat(
  fallback: ILCodeAgentService,
  resolve?: TeamChatAgentResolver,
): { service: ITeamChatService; close(): void } {
  return createTeamChatService({
    resolveAgentService: (room) => (resolve ? resolve(room) : fallback),
  });
}

export function createTeamChatService(options: CreateTeamChatServiceOptions = {}): {
  service: ITeamChatService;
  close(): void;
} {
  const store = new TeamChatSqliteStore(options.dbPath ?? getTeamChatDatabasePath());
  const runner =
    options.memberRunner ??
    createAgentSessionBridge({
      resolveAgentService: options.resolveAgentService ?? (() => null),
    });
  const app = createTeamChatAppService({ store, runner, now: options.now });

  return {
    service: app.service,
    close() {
      app.dispose();
      store.close();
    },
  };
}
