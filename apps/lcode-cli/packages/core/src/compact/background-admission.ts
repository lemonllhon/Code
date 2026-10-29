import type { ModelRequestAdmission } from "@lcode/contracts";

/** Borrow only an existing owner's idle ticket. No second queue, quota or accepted state. */
export function idleCompactAdmission(owner: ModelRequestAdmission): ModelRequestAdmission {
  return {
    tryAcquire: (input) => owner.tryAcquire?.(input),
    acquire: async () => {
      throw new DOMException("Background compaction yielded to pending requests", "AbortError");
    },
  };
}
