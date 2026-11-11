# ReadSessionContext workspace isolation

## Behavior

`ReadSessionContext` normally reads persisted sessions belonging to the current runtime workspace. An explicit session reference in the current accepted real-user turn also permits reading that exact session from the same Host's SessionStore, across projects and worktrees. The guard runs after metadata lookup and before source `messages`, so rejected targets cannot leak transcript content or trigger expensive source reads.

The exception is derived from the current session's active persisted transcript, scoped to `ToolExecutionContext.turnId` and `anchor.origin = realUser`. Only non-synthetic user text with canonical `#sess_id` references grants access; assistant/tool text, prior turns and discarded rewind branches do not. No model/tool input flag can enable cross-workspace access, and no authorization cache is introduced. Missing `turnId` retains the default workspace guard.

Compaction does not revoke the original accepted input's references within its current turn. Authorization uses the active rewind branch before compact projection; summary text itself never grants access.

For an authorized reference, freeze the source workspace from its metadata, then reuse the existing scoped snapshot read and metadata refresh. Scope changes still fail closed. Non-persistent handoff summaries revalidate against that frozen source scope; persisted capsules retain their existing same-workspace boundary. Automatic history search, recall and memory review use the unchanged workspace guard.

## Authority and matching

The current scope comes from `ToolExecutionContext.workspaceIdentity` and `workspaceRoot`. The target scope comes from `SessionInfo.workspaceID` and `directory`.

```text
current identity is non-empty
  => target workspaceID must be the same non-empty identity
  => directory fallback is forbidden

current identity is empty
  => target workspaceID must also be empty
  => normalized local target directory must equal current workspace root
```

This preserves `workspaceIdentity?.trim() || workspacePath` isolation without treating a remote path as an identity. `workingDirectory` is not used because Bash `cd` may change it during a session; `workspaceRoot` is the stable runtime boundary.

## Failure semantics

- Missing and out-of-scope sessions return the same existing `not_found` output.
- The response must not reveal which check failed.
- `sessionStore.messages` must not be called for an out-of-scope target.
- Storage errors for an in-scope target retain the existing structured `failed` behavior.

## Delivery and compatibility

The check runs in core and is independent of `desktop-continuous` versus `web-remote-replayable`; both attach to the same runtime owner. Old local sessions with no identity remain readable by exact local directory. Old remote sessions with no identity are not path-fallback readable from an identified remote workspace; they must first pass the existing identity repair/claim path.

Persisted message rows are append-only. After reading messages, `ReadSessionContext` fetches the target
session metadata again, repeats the same workspace guard, and projects with the refreshed
`SessionInfo.revert` boundary. This ordering fails closed when a rewind commits between the first metadata
read and transcript materialization: the result may conservatively omit a just-created replacement, but
discarded branch text must not reappear in an explicit deep read or in `SessionHistorySearch` discovery.

## Acceptance cases

| ID    | Current                            | Target                             | Expected                                                |
| ----- | ---------------------------------- | ---------------------------------- | ------------------------------------------------------- |
| SI-01 | local, no identity, directory A    | no identity, directory A           | allowed                                                 |
| SI-02 | local, no identity, directory A    | no identity, directory B           | not_found; no message read                              |
| SI-03 | remote identity A, path `/repo`    | identity A, path `/repo`           | allowed                                                 |
| SI-04 | remote identity A, path `/repo`    | identity B, same path              | not_found; no message read                              |
| SI-05 | remote identity A, path `/repo`    | no identity, same path             | not_found; no message read                              |
| SI-06 | local current                      | target has remote identity         | not_found; no message read                              |
| SI-07 | target was rewound                 | discarded branch matches           | discarded text is absent                                |
| SI-08 | rewind commits while messages read | metadata refresh sees new boundary | discarded text is absent; stale snapshot may be omitted |

## Out of scope

Cross-Host references and cross-workspace capsule import are outside this change. Session discovery and automatic recall remain workspace-scoped. Desktop continuous and mobile replayable delivery use the same accepted turn and SessionStore owner.

## Explicit-reference acceptance

- A current real-user turn referencing `#sess_target` can read that session across local projects/worktrees or identities stored on the same Host.
- An unreferenced target, a reference in a different turn, synthetic/assistant/tool text, missing turn identity, or a discarded branch cannot grant cross-workspace access.
- Source scope is checked before and after transcript loading; concurrent rewind still projects the refreshed branch.
- Normal reads and non-persistent summaries remain bounded; persisted cross-workspace capsules are rejected without a write.
