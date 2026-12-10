# Project execution set

Session preview reads verify whole-set attachment, origin and the historical reference against one published revision. Active source/checkout paths are returned for navigation. Retired paths identify expired links only. Preview lookup takes no execution lease and cannot admit a session.

Member-only reuse keeps the new chat's source project and maps only the selected binding.
Whole-set execution uses the Host local environment in protocol V1. Preparing or admitting
an active member checks the worktree's environment policy and reference. Metadata-only
history and resource cleanup can still identify a previously published managed binding.
Host-only member admission holds the set lock before calling WorktreeService alias registration,
journals memberBindingId/memberScope on the same sessions collection and retains its consumer.
Lifecycle operations stop and modify member chats through that stored scope. Whole-set context
and permits reject member-only sessions. See specs/worktree-member-reuse.md.

Target Host owns a durable repository plan and progress. Profile Settings owns project
definitions; only trusted CLI admission may provide its versioned snapshot. Public RPC exposes
queries, explicit retry/rename/archive/restore and the deletion commands below, never prepare,
consumer release or checkout permissions.
Capability-gated delete uses scope/revision/operation admission and a durable deletion journal.
It stops sessions before releasing consumers, delegates resource deletion to WorktreeService
discard, then deletes associated chats and commits an empty tombstone. Failed operations retain
their journal for same-operation retry and reject new execution or restore.
Bindings queries remain read-only during deletion and include retired resource plans via
metadataOnly, so absent original Git metadata does not hide partial deletion progress.
All associated sessions belong to the set rather than to an individual member; stopping
one chat is never proof that the whole set can be deleted. See
specs/execution-set-deletion.md. Existing capability-gated deleteEmpty semantics remain unchanged:
it only tombstones archived records without
repository plans (including candidates), sessions or hidden owned bindings, under the set lock
with scope and revision checks. deletedAt is a durable rejection of old preparation requests;
list/get omit tombstones while onDidChange publishes them for projection removal. deleteEmpty
does not delete files, Git branches or chat records. See specs/execution-set-empty-management.md.

Trusted input admission synchronizes additions and removals through `synchronizeProject`.
The owner journals a candidate projectUpdate under the set lock, prepares only new repositories,
attaches existing session consumers, then atomically publishes the complete expanded scope.
Removed repositories leave the active projection through activeMemberIds but retain durable plans, bindings,
consumers and files. Missing removed checkouts do not block subsequent admissions. Metadata-only
reference authorization precedes synchronization; active readiness remains mandatory. Frozen
inputs request permits for their validated member bindings, including retired resources when needed.
For an existing set in the verified scope, `resolveContext` reports absent whole-set session
membership as `ExecutionSetSessionNotAttachedError`. The reverse protocol can then request
scope-checked read-only history through its existing recovery guard.
Existing binding paths, branches and files never change. Failed candidates remain resumable and
never become executable scope. Already accepted inputs retain their frozen context. Historical
references remain valid only when every old binding exactly matches a current binding in the
same set/project/origin; acquisition covers the frozen input's repositories. See
specs/execution-set-project-sync.md for membership, retry and archive boundaries.

Prepare persists the plan before creating a checkout. Same repository members share one binding;
different repositories receive explicit set/repository owners. First input admission is allowed
only after every required binding is ready and its session consumer is durable. Retries preserve
the original request, scope, base refs and successful bindings. Failure returns each repository's
reason and does not reroute to original directories. One set does not imply atomic multi-repo Git.

The optional branchNames map is bound to frozen member/repository IDs independently of baseRefs.
Same-repository members must agree on one name; unknown keys fail. The immutable plan forwards
each name to WorktreeService's existing reservation path; missing names retain automatic naming.

Explicit retry forwards setup retry admission to the same owned bindings and resumes only unfinished
commands; ordinary prepare replay does not authorize failed commands to run again. Preparation logs
are read from those bindings through the existing scope-checked `bindings` query, including failed
bindings whose IDs were not yet recorded as ready. See specs/execution-set-preparation-recovery.md.

The bindings read model includes the latest integration receipt for each owned binding. It reads
the original WorktreeService operation, verifies the binding ID and projects status and frozen
heads; it never mutates publication or copies its authoritative state into the set journal.
Published means the candidate was integrated into the target branch, not that a remote was pushed.

WorktreeService alone creates and mutates bindings and durable consumer receipts. ExecutionSet
stores references and progress. Execution leases use the existing checkout coordinator in stable
order and release already-acquired permits after failure. Archive first obtains trusted session
stop receipts, then releases consumers and archives each binding with the original operation ID.
No timeout or lost connection is stop evidence. Partial archive is retained and retryable.
Retired resources release consumers only after stop proof; their files and binding history remain
untouched. Restore processes active and pending repositories, so externally deleted retired
directories do not obstruct lifecycle operations.

Concurrent chats intentionally share the same files and take shared execution permits. Integration,
archive and lifecycle changes remain exclusive; a shared execution permit does not serialize AI
file edits or provide per-chat isolation. Independent forks are the isolated alternative.

Desktop continuous and mobile replayable read the same session executionSetRef and frozen input
context. Reconnect does not change paths or allocate a second set. Unknown versions fail closed.

The original preparation name, bases and optional fork source are immutable even after a display
rename. A fork allocates independent repository bindings and copies each source checkout snapshot.
Archive journals the chat visibility change before applying it, preserves already archived chats,
and restores only chats archived by that set operation. Restore reattaches set consumers before
publishing ready. Subscribers observe committed revisions across Host instances through a scoped
directory watcher; the last subscription releases that watcher.

Version 1 runs inside one target Host's local execution environment. SSH, WSL and Docker target
Hosts follow the same contract. Managed runtime-environment transfer, mixed Hosts, submodules and
non-Git isolation are rejected before execution. Public capabilities do not imply those features.
