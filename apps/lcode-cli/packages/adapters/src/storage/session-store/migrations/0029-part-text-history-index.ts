/**
 * 为自动历史召回与历史搜索的文本发现建立部分表达式索引（带 json_valid 保护，兼容损坏 JSON 历史行）：
 * - part_session_text_idx：仅索引 type='text' 行，跳过占库体积 95% 以上的 tool / reasoning 等非文本 part；
 * - 将 json_extract(data, '$.type') 置于 session_id 之后的第二键列，使 SQLite 在无 ANALYZE 统计时也
 *   严格优于单列 part_session_idx，避免历史发现与文本窗口扫描触碰 tool 溢出页。
 */
export const PART_TEXT_HISTORY_INDEX_MIGRATION_SQL = `
create index if not exists part_session_text_idx
  on part(session_id, json_extract(data, '$.type'), message_id, sequence, time_created, id)
  where json_valid(data)
    and json_extract(data, '$.type') = 'text';
`;
