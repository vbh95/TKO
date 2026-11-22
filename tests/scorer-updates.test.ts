import assert from "node:assert/strict";
import test from "node:test";
import { subscribeToScorerUpdates } from "../client/src/lib/scorer-updates";

for (const boardNumber of [1, 2]) {
  test(`Board ${boardNumber} refreshes on live updates and rejoins immediately after reconnect`, () => {
    const handlers = new Map<string, () => void>();
    const joins: unknown[][] = [];
    const states: boolean[] = [];
    let fetches = 0;
    const subscribe = () => subscribeToScorerUpdates({
      on: (event, handler) => {
        handlers.set(event, handler);
        return () => { handlers.delete(event); };
      },
      connected: true,
      setConnected: state => { states.push(state); },
      refetch: () => { fetches++; },
      accessToken: "synthetic-test-session",
      joinScorer: token => { joins.push(["scorer", token]); },
      joinBoard: (tournamentId, board) => { joins.push(["board", tournamentId, board]); },
      tournamentId: 123,
      boardNumber,
    });
    let cleanup = subscribe();
    handlers.get("match:updated")!();
    assert.equal(fetches, 1, "a live assignment update refreshes without a page reload");
    for (let reconnect = 1; reconnect <= 2; reconnect++) {
      handlers.get("disconnect")!();
      assert.equal(states.at(-1), false);
      handlers.get("connect")!();
      assert.equal(states.at(-1), true);
      assert.deepEqual(joins.slice(-2), [
        ["scorer", "synthetic-test-session"], ["board", 123, boardNumber],
      ]);
      assert.equal(fetches, reconnect + 1, "reconnect immediately reads assignments missed while offline");
    }
    cleanup();
    assert.equal(handlers.size, 0, "unmount removes old listeners");
    cleanup = subscribe();
    handlers.get("match:updated")!();
    assert.equal(fetches, 4, "a fresh mount resumes one live subscription");
    cleanup();
  });
}
