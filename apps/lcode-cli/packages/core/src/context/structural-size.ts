const MAX_NODES = 20_000;
const MAX_DEPTH = 32;

/** Bounded JSON-shaped size estimate; never invokes getters, toJSON or serialization. */
export function structuralSize(value: unknown): { characters: number; truncated: boolean } {
  let remaining = MAX_NODES;
  let truncated = false;
  const ancestors = new Set<object>();
  const visit = (item: unknown, depth: number): number => {
    if (--remaining < 0 || depth > MAX_DEPTH) {
      truncated = true;
      return 0;
    }
    if (typeof item === "string") return item.length + 2;
    if (typeof item === "number" || typeof item === "boolean") return String(item).length;
    if (item === null) return 4;
    if (typeof item !== "object") return 0;
    if (ancestors.has(item)) {
      truncated = true;
      return 0;
    }
    ancestors.add(item);
    let size = 2;
    // Iterate without allocating a complete key/descriptor copy of large tool arguments.
    for (const key in item) {
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (!descriptor?.enumerable) continue;
      if (!("value" in descriptor)) {
        truncated = true;
        continue;
      }
      size += (Array.isArray(item) ? 1 : key.length + 4) + visit(descriptor.value, depth + 1);
    }
    ancestors.delete(item);
    return size;
  };
  return { characters: visit(value, 0), truncated };
}
