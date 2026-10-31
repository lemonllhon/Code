const GC_SQL = `
  delete from selection_context_snapshot where id not in
    (select snapshot_id from selection_context_attachment union select snapshot_id from selection_context_head);
  delete from selection_context_blob where id not in
    (select blob_id from selection_context_member union select blob_id from selection_context_source);
`;

/** 增量建表，不扫描旧历史；旧物理 child 不变，新快照仅由当前版本读取。 */
export const SELECTION_CONTEXT_MIGRATION_SQL = `
create table selection_context_revision (
  session_id text primary key references session(id) on delete cascade, revision integer not null
);
create table selection_context_blob (id text primary key, data text not null);
create table selection_context_source (
  kind text not null, source_id text not null, session_id text not null references session(id) on delete cascade,
  blob_id text not null references selection_context_blob(id), primary key(kind, source_id)
);
create index selection_context_source_session on selection_context_source(session_id);
create table selection_context_snapshot (id text primary key, manifest text not null);
create table selection_context_member (
  snapshot_id text not null references selection_context_snapshot(id) on delete cascade,
  blob_id text not null references selection_context_blob(id), primary key(snapshot_id, blob_id)
);
create table selection_context_head (
  session_id text primary key references session(id) on delete cascade,
  revision integer not null, boundary text not null,
  snapshot_id text not null references selection_context_snapshot(id)
);
create table selection_context_attachment (
  session_id text primary key references session(id) on delete cascade,
  snapshot_id text not null references selection_context_snapshot(id)
);
create table selection_context_exclusion (
  session_id text not null references session(id) on delete cascade,
  kind text not null, item_id text not null, primary key(session_id, kind, item_id)
);
-- 虚拟历史没有物理行可删；遮罩新增本身必须使再次派生使用的清单失效。
create trigger selection_context_excluded after insert on selection_context_exclusion begin
  insert into selection_context_revision values (new.session_id,1)
    on conflict(session_id) do update set revision=revision+1;
end;
${["message", "part"]
  .flatMap((table) =>
    ["insert", "update", "delete"].map((event) => {
      const row = event === "delete" ? "old" : "new";
      return `create trigger selection_context_${table}_${event} after ${event} on ${table} begin
    insert into selection_context_revision select id, 1 from session where id=${row}.session_id
      on conflict(session_id) do update set revision=revision+1;
    delete from selection_context_source where kind='${table}' and source_id=${row}.id;
    ${event === "update" ? `insert into selection_context_revision select id,1 from session where id=old.session_id and old.session_id<>new.session_id on conflict(session_id) do update set revision=revision+1;` : ""}
  end;`;
    }),
  )
  .join("\n")}
create trigger selection_context_revert after update of revert on session
when old.revert is not new.revert begin
  insert into selection_context_revision values (new.id, 1)
    on conflict(session_id) do update set revision=revision+1;
end;
create trigger selection_context_attachment_deleted after delete on selection_context_attachment begin ${GC_SQL} end;
create index selection_context_attachment_snapshot on selection_context_attachment(snapshot_id);
create index selection_context_head_snapshot on selection_context_head(snapshot_id);
create index selection_context_member_blob on selection_context_member(blob_id);
create index selection_context_source_blob on selection_context_source(blob_id);
create trigger selection_context_head_updated after update on selection_context_head begin ${GC_SQL} end;
create trigger selection_context_head_deleted after delete on selection_context_head begin ${GC_SQL} end;
create trigger selection_context_session_deleted after delete on session begin ${GC_SQL} end;
`;
