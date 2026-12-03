import assert from "node:assert/strict";
import test from "node:test";
import {
  getBronzeMedalMatchUpdate,
  isMainFinalBlockedByBronze,
  type BronzeMedalMatch,
} from "../server/bronze-medal-match";

function fixture(): BronzeMedalMatch[] {
  return [
    {
      id: 1, stage: "KNOCKOUT", roundKey: "SF", order: 1,
      playerAId: 11, playerBId: 12, scoreA: 1, scoreB: 0,
      status: "COMPLETED", winnerId: 11,
    },
    {
      id: 2, stage: "KNOCKOUT", roundKey: "SF", order: 2,
      playerAId: 21, playerBId: 22, scoreA: 0, scoreB: 1,
      status: "COMPLETED", winnerId: 22,
    },
    {
      id: 3, stage: "KNOCKOUT", roundKey: "BRONZE", order: 4,
      playerAId: null, playerBId: null, scoreA: 0, scoreB: 0,
      status: "PENDING", winnerId: null,
    },
    {
      id: 4, stage: "KNOCKOUT", roundKey: "F", order: 5,
      playerAId: 11, playerBId: 22, scoreA: 0, scoreB: 0,
      status: "PENDING", winnerId: null,
    },
  ];
}

test("bronze match draws semifinal losers in order, independently of the main final", () => {
  const matches = fixture();
  assert.deepEqual(getBronzeMedalMatchUpdate(matches), {
    matchId: 3,
    updates: {
      playerAId: 12,
      playerBId: 21,
      scoreA: 0,
      scoreB: 0,
      winnerId: null,
      status: "PENDING",
    },
  });
  assert.deepEqual([matches[3].playerAId, matches[3].playerBId], [11, 22]);
});

test("a corrected or reset semifinal clears the affected bronze slot and result", () => {
  const matches = fixture();
  matches[2].playerAId = 12;
  matches[2].playerBId = 21;
  matches[2].status = "COMPLETED";
  matches[2].winnerId = 12;
  matches[2].scoreA = 1;
  matches[2].scoreB = 0;

  matches[0].status = "PENDING";
  matches[0].winnerId = null;
  const update = getBronzeMedalMatchUpdate(matches);
  assert.deepEqual(update?.updates, {
    playerAId: null,
    playerBId: 21,
    scoreA: 0,
    scoreB: 0,
    winnerId: null,
    status: "PENDING",
  });
});

test("the main final is blocked until a completed bronze match has a winner", () => {
  const matches = fixture();
  assert.equal(isMainFinalBlockedByBronze(matches, true), true);
  assert.equal(isMainFinalBlockedByBronze(matches, false), false);

  matches[2].status = "COMPLETED";
  matches[2].winnerId = 12;
  assert.equal(isMainFinalBlockedByBronze(matches, true), false);

  const missingBronze = matches.filter(match => match.roundKey !== "BRONZE");
  assert.equal(isMainFinalBlockedByBronze(missingBronze, true), true);
});
