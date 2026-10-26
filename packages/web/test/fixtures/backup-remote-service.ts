import type { BackupPolicy, GitBackupConfig, IGitBackupService } from "@lcode/services";
import { normalizeGitBackupOssConfig, normalizeGitBackupMinioConfig } from "@lcode/services";

export function createRemoteBackupFixture(initialPolicy: BackupPolicy): IGitBackupService {
  let policy = structuredClone(initialPolicy);
  let config: GitBackupConfig = {
    enabled: false,
    intervalMinutes: 60,
    oss: {
      accessKeyId: "REMOTE_FIXTURE",
      accessKeySecret: "",
      bucket: "remote-backup-bucket",
      region: "oss-cn-hangzhou",
    },
    destinationEnabled: { oss: true, minio: false },
    workspaces: [],
    localEnabled: true,
  };
  const unsupported = async (): Promise<never> => {
    throw new Error("Operation unavailable in remote fixture");
  };
  return {
    getConfig: async () => structuredClone(config),
    getStatus: async () => ({
      enabled: config.enabled,
      configured: Boolean(config.oss),
      running: false,
      error: null,
      lastBackupAt: null,
      lastBackupFiles: 0,
      lastBackupSize: 0,
      lastWorkspacePath: null,
      nextBackupAt: null,
    }),
    configure: async (patch) => {
      config = {
        ...config,
        ...patch,
        destinationEnabled: { ...config.destinationEnabled!, ...patch.destinationEnabled },
      };
      if (patch.oss)
        config.oss = { ...normalizeGitBackupOssConfig(patch.oss, true), accessKeySecret: "" };
      if (patch.minio)
        config.minio = { ...normalizeGitBackupMinioConfig(patch.minio, true), accessKeySecret: "" };
    },
    getBackupState: async () => ({
      policy: structuredClone(policy),
      providerItems: [],
      running: false,
      lastCheckAt: null,
      nextProviderCheckAt: null,
      lastResult: null,
      error: null,
    }),
    configureBackupPolicy: async (next, revision) => {
      if (revision !== policy.revision) throw new Error("stale remote policy");
      policy = { ...structuredClone(next), revision: revision + 1 };
      return structuredClone(policy);
    },
    removeWorkspace: unsupported,
    startBackup: unsupported,
    stopBackup: unsupported,
    testConnection: unsupported,
    exportPrivateKey: unsupported,
    getPublicKey: unsupported,
    hasCompletedOnboarding: async () => true,
    markOnboardingComplete: async () => {},
  };
}
