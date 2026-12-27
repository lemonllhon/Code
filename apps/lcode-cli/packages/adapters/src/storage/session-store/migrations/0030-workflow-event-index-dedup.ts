// 0007 的 UNIQUE(run_id, sequence) 已覆盖相同的事件读取顺序；无需在每次追加时维护第二个索引。
export const WORKFLOW_EVENT_INDEX_DEDUP_MIGRATION_SQL = `
drop index if exists workflow_event_run_sequence_idx;
`;
