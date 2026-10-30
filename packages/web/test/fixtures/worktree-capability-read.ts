type Scope = { workspacePath: string; workspaceIdentity?: string };
const pending: { scope: string; finish(): void }[] = [];
const control = {
  holding: new URLSearchParams(location.search).has("holdCapabilities"),
  pending: () => pending.map((entry) => entry.scope),
  release(scope?: string) {
    if (!scope) control.holding = false;
    for (let index = pending.length - 1; index >= 0; index--) {
      const entry = pending[index]!;
      if (!scope || entry.scope === scope) {
        pending.splice(index, 1);
        entry.finish();
      }
    }
  },
};
Object.assign(globalThis, { __worktreeCapabilityRead: control });
async function waitForFixtureCapability(params: Scope) {
  if (control.holding)
    await new Promise<void>((finish) => {
      pending.push({ scope: params.workspaceIdentity?.trim() || params.workspacePath, finish });
    });
}
export async function readFixtureWorktreeCapabilities(params: Scope, supported: boolean) {
  await waitForFixtureCapability(params);
  return {
    supported,
    create: supported,
    archive: true,
    restore: true,
    integrate: true,
    head: "base",
  };
}
