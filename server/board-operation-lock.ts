const boardOperationTails = new Map<string, Promise<void>>();

export async function withBoardOperationLocks<T>(
  tournamentId: number,
  boardNumbers: number[],
  operation: () => Promise<T>,
): Promise<T> {
  const boardKeys = Array.from(new Set(boardNumbers))
    .filter(boardNumber => Number.isInteger(boardNumber) && boardNumber > 0)
    .sort((a, b) => a - b)
    .map(boardNumber => `${tournamentId}:${boardNumber}`);

  const releases: Array<() => void> = [];
  try {
    for (const key of boardKeys) {
      const previous = boardOperationTails.get(key) || Promise.resolve();
      let release = () => {};
      const current = new Promise<void>(resolve => { release = resolve; });
      boardOperationTails.set(key, current);
      await previous;
      releases.push(() => {
        release();
        if (boardOperationTails.get(key) === current) boardOperationTails.delete(key);
      });
    }
    return await operation();
  } finally {
    for (const release of releases.reverse()) release();
  }
}
