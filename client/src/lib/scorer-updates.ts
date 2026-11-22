type ScorerUpdateOptions = {
  on: (event: string, handler: () => void) => () => void;
  connected: boolean;
  setConnected: (connected: boolean) => void;
  refetch: () => unknown;
  accessToken?: string;
  joinScorer: (accessToken: string) => void;
  joinBoard: (tournamentId: number, boardNumber: number) => void;
  tournamentId: number;
  boardNumber: number;
};

export function subscribeToScorerUpdates(options: ScorerUpdateOptions): () => void {
  const cleanups = [
    options.on("connect", () => {
      options.setConnected(true);
      // Socket.IO rooms belong to the connection, not the paired tablet.
      // Rejoin after every reconnect even when the access token is unchanged.
      if (options.accessToken) {
        options.joinScorer(options.accessToken);
        options.joinBoard(options.tournamentId, options.boardNumber);
      }
      void options.refetch();
    }),
    options.on("disconnect", () => options.setConnected(false)),
    options.on("match:updated", () => { void options.refetch(); }),
  ];
  options.setConnected(options.connected);
  return () => cleanups.forEach(cleanup => cleanup());
}
