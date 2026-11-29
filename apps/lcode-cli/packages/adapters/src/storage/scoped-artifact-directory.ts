import { readdir } from "node:fs/promises";

/** 旧文件名含 toolCallId 前缀，URI 只带 artifactId；每个 checkpoint 重扫整个目录会放大冷读。 */
export function createScopedArtifactLookup(
  list: (directory: string) => Promise<string[]> = readdir,
) {
  const directories = new Map<string, Promise<{ names: string[]; byId: Map<string, string> }>>();
  return async (directory: string, artifactId: string): Promise<string | undefined> => {
    let entries = directories.get(directory);
    if (!entries) {
      entries = list(directory)
        .then((names) => {
          const byId = new Map<string, string>();
          for (const name of names) {
            for (const [id] of name.matchAll(
              /tool-result-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/g,
            )) {
              if (!byId.has(id)) byId.set(id, name);
            }
          }
          return { names, byId };
        })
        .catch((error: unknown) => {
          directories.delete(directory);
          throw error;
        });
      directories.set(directory, entries);
    }
    const index = await entries;
    return index.byId.get(artifactId) ?? index.names.find((name) => name.includes(artifactId));
  };
}
