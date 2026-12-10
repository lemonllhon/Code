import type {
  LCodeImportSessionSourceProvider,
  LCodePersistedMessage,
  LCodeTaskMigrationSource,
} from "@lcode/shared";

export interface ImportedSessionSource {
  provider: LCodeImportSessionSourceProvider;
  sessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  sourcePath: string;
  createdAt: number;
  updatedAt: number;
  title?: string;
  model?: string;
  migrationSource?: LCodeTaskMigrationSource;
  messages: LCodePersistedMessage[];
}
