/** 独立 worker 内只读查询，避免扫描历史 SQLite 时阻塞 Host 的事件循环。 */
export const CODEX_DATABASE_WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
let state;
let history;
try {
  if (workerData.historyPath) {
    history = new DatabaseSync(workerData.historyPath, { readOnly: true });
    history.exec('PRAGMA query_only = ON');
  }
  if (workerData.sessionId) {
    state = new DatabaseSync(workerData.statePath, { readOnly: true });
    state.exec('PRAGMA query_only = ON');
    const hasMode = state.prepare('PRAGMA table_info(threads)').all().some(r => r.name === 'history_mode');
    const thread = hasMode ? state.prepare('SELECT history_mode FROM threads WHERE id = ?').get(workerData.sessionId) : null;
    // legacy 的 SQLite 可能只是部分投影，必须继续读取完整 rollout，避免丢失旧消息。
    const items = history && thread?.history_mode === 'paginated' ? history.prepare(
      "SELECT item_json AS json, created_at_ms AS timestamp FROM thread_items " +
      "WHERE thread_id = ? AND item_type IN ('userMessage', 'agentMessage') " +
      'ORDER BY rollout_ordinal, created_at_ms, item_id'
    ).all(workerData.sessionId) : [];
    parentPort.postMessage(items);
  } else {
    state = new DatabaseSync(workerData.statePath, { readOnly: true });
    state.exec('PRAGMA query_only = ON');
    const columns = new Set(state.prepare('PRAGMA table_info(threads)').all().map(r => r.name));
    if (!columns.has('id') || !columns.has('cwd')) throw new Error('Unsupported Codex threads schema');
    const column = (key, fallback = 'NULL') => columns.has(key) ? key : fallback;
    const sessions = state.prepare('SELECT id, cwd AS workspacePath, ' +
      column('rollout_path', "''") + ' AS sourcePath, ' +
      column('name') + ' AS name, ' + column('title') + ' AS title, ' +
      'COALESCE(' + column('created_at_ms') + ', ' + column('created_at', '0') + ' * 1000) AS createdAt, ' +
      'COALESCE(' + column('updated_at_ms') + ', ' + column('updated_at', '0') + ' * 1000) AS updatedAt, ' +
      column('source', "'cli'") + ' AS source, ' + column('archived', '0') + ' AS archived, ' +
      column('project_id') + ' AS projectId, ' + column('history_mode', "'legacy'") + ' AS historyMode ' +
      'FROM threads').all();
    const tables = new Set(state.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
    const projects = tables.has('projects') && tables.has('project_roots') ?
      state.prepare('SELECT p.id, p.name, r.path FROM projects p JOIN project_roots r ON r.project_id = p.id ORDER BY p.position, r.position').all() : [];
    const historyIds = history ? history.prepare(
      "SELECT DISTINCT thread_id AS id FROM thread_items WHERE item_type IN ('userMessage', 'agentMessage')"
    ).all().map(r => r.id) : [];
    parentPort.postMessage({sessions, projects, historyIds});
  }
} finally {
  history?.close();
  state?.close();
}
`;
