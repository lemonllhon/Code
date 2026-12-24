# Team Chat Module Contract

- **Module ID**: `team-chat`
- **Owner**: `team-chat`
- **Channel**: `ServiceChannels.TeamChat` (`"team-chat"`)
- **Public Entrypoints**: `contract.ts` (browser-safe), `node.ts` (Host/Node factory)

## Ownership & Invariants

1. `TeamChatService` is the single authoritative owner of team rooms, per-member room bindings, 3-way zero-echo message ledger, call barriers, group goals, task boards, group/role memories, and approval cards.
2. State is persisted in `{dataBaseDir}/.lcode/v2/team-chat.sqlite` via `node:sqlite`.
3. `domain/` is 100% pure (zero IO, timers, or network calls).
4. Memory writes pass through a deterministic secret-redaction gate before persistence.
5. `getRoomSnapshot({ roomId, afterSeq })` delivers full or incremental snapshots so `desktop-continuous` and `web-remote-replayable` converge to identical state.
6. An explicit `resumeCheckpoint` with a current `memberId` may retry confirmed failures while peers run. Both clients and the coordinator check `canResumeTeamCheckpoint`. The service checks active turn leases before changing a model. The transaction completing the last delegated call owns the single batch summary, regardless of retry order.
