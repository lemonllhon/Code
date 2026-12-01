/**
 * 为长会话尾窗冷读的窄类型查询建立部分表达式索引（带 json_valid 保护，兼容损坏 JSON 历史行）：
 * - part_session_compaction_idx：仅索引 type='compaction' 行；
 * - part_session_timeline_compaction_idx：仅索引 type='timeline' 且 timelineType='context_compaction' 行；
 *   两索引均将过滤表达式置于 session_id 之后的第二键列，使 SQLite 在无 ANALYZE 统计时也严格优于
 *   单等值列索引 part_session_message_sequence_idx，彻底消除冷打开全表扫描；
 * - part_session_tool_name_idx：仅索引 type='tool' 的工具名，消除 plans 查询全表扫描
 *   并避免阻塞并行的 rowsRange 首轮补齐。
 */
export const PART_TAIL_READ_INDEXES_MIGRATION_SQL = `
create index if not exists part_session_compaction_idx
  on part(session_id, json_extract(data, '$.type'), message_id, sequence, time_created, id)
  where json_valid(data)
    and json_extract(data, '$.type') = 'compaction';

create index if not exists part_session_timeline_compaction_idx
  on part(session_id, json_extract(data, '$.timelineType'), message_id, sequence, time_created, id)
  where json_valid(data)
    and json_extract(data, '$.type') = 'timeline'
    and json_extract(data, '$.timelineType') = 'context_compaction';

create index if not exists part_session_tool_name_idx
  on part(session_id, json_extract(data, '$.tool'), message_id, sequence, time_created, id)
  where json_valid(data)
    and json_extract(data, '$.type') = 'tool';
`;
