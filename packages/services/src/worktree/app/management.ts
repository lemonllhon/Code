import { createWorktreeRetention } from "./retention.js";
import type { WorktreeContext } from "./ports.js";

export function createWorktreeManagement(
  context: WorktreeContext,
  archive: (bindingId: string, requestId: string) => Promise<unknown>,
) {
  const { store } = context;
  return {
    ...createWorktreeRetention(context, archive),
    async rename(params: { bindingId: string; displayName: string }) {
      return store.lock(params.bindingId, async () => {
        const binding = await store.readBinding(params.bindingId);
        if (!binding || binding.status === "deleted") throw new Error("Worktree binding not found");
        const renamed = {
          ...binding,
          displayName: params.displayName,
          updatedAt: new Date().toISOString(),
        };
        await store.saveBinding(renamed);
        return renamed;
      });
    },
  };
}
