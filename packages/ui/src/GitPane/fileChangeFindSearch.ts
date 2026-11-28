export function countMatches(text: string, normalizedQuery: string): number {
  if (!normalizedQuery) {
    return 0;
  }

  const normalizedText = text.toLocaleLowerCase();
  let count = 0;
  let searchStart = 0;

  while (searchStart < normalizedText.length) {
    const matchIndex = normalizedText.indexOf(normalizedQuery, searchStart);
    if (matchIndex === -1) {
      break;
    }

    count += 1;
    searchStart = matchIndex + normalizedQuery.length;
  }

  return count;
}

export function getCountedFileChangeFindState(
  files: readonly { path: string; count: number }[],
  preferredIndex: number,
) {
  const total = files.reduce((sum, file) => sum + file.count, 0);
  const currentIndex =
    total === 0 ? -1 : preferredIndex >= 0 && preferredIndex < total ? preferredIndex : 0;
  let start = 0;
  for (const { path, count } of files) {
    if (currentIndex >= start && currentIndex < start + count) {
      return {
        total,
        currentIndex,
        activeMatch: { path, globalIndex: currentIndex, matchIndexInFile: currentIndex - start },
      };
    }
    start += count;
  }
  return { total, currentIndex, activeMatch: null };
}
