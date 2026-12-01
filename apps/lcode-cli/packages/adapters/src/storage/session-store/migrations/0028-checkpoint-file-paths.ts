/**
 * 为不可变 workspace checkpoint artifact 的文件相对路径建立轻量 SQLite 持久化缓存表。
 *
 * 根因：长会话包含数百至上千个含完整 beforeContent 的大体积 checkpoint JSON（60MB+），
 * 仅进程内 LRU 缓存在 CLI 重启或跨工作区首次冷启后失效，仍需重新打开并解析数百个磁盘文件（~250ms）。
 * 修复依据：checkpoint artifact 按 snapshotRef 不可变落盘，仅提取去重后的 files[].path 持久化到本表，
 * 使跨进程/跨重启冷读仅需单次主键批量查询即可命中，且仅保存成功解析的结果。
 */
export const CHECKPOINT_FILE_PATHS_MIGRATION_SQL = `
create table if not exists checkpoint_file_paths (
  snapshot_ref text primary key,
  paths_json text not null
);
`;
