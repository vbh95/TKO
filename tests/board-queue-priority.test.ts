import test from "node:test";
import assert from "node:assert/strict";
import {
  areAllGroupMatchesComplete,
  getConfiguredTournamentBoardCount,
  getGroupStageProgress,
  selectBoardPendingQueue,
} from "../shared/board-queue";

test("Tournament-wide group completion gate: Board 4 plays remaining Group D matches while Boards 1-3 wait until all 60 group matches complete", () => {
  const allMatches = [
    // Groups A, B, C complete (simulated representative completed group matches)
    { id: 1, stage: "GROUP", roundKey: "R5", groupId: 676, boardNumber: null, order: 1, status: "COMPLETED", playerAId: 1, playerBId: 2 },
    { id: 2, stage: "GROUP", roundKey: "R5", groupId: 677, boardNumber: null, order: 2, status: "COMPLETED", playerAId: 3, playerBId: 4 },
    { id: 3, stage: "GROUP", roundKey: "R5", groupId: 678, boardNumber: null, order: 3, status: "COMPLETED", playerAId: 5, playerBId: 6 },
    // Group D has 2 remaining matches (NULL stored boardNumber)
    { id: 8429, stage: "GROUP", roundKey: "R5", groupId: 679, boardNumber: null, order: 58, status: "PENDING", playerAId: 101, playerBId: 102 },
    { id: 8430, stage: "GROUP", roundKey: "R5", groupId: 679, boardNumber: null, order: 59, status: "PENDING", playerAId: 103, playerBId: 104 },
    // Confirmed knockout matches already populated progressively on Boards 1-4
    { id: 8431, stage: "KNOCKOUT", roundKey: "QF", groupId: null, boardNumber: 1, order: 60, status: "PENDING", playerAId: 1, playerBId: 4 },
    { id: 8434, stage: "KNOCKOUT", roundKey: "QF", groupId: null, boardNumber: 2, order: 63, status: "PENDING", playerAId: 2, playerBId: 3 },
    { id: 8438, stage: "KNOCKOUT", roundKey: "T34_QF", groupId: null, boardNumber: 3, order: 67, status: "PENDING", playerAId: 5, playerBId: 6 },
    { id: 8441, stage: "KNOCKOUT", roundKey: "T34_QF", groupId: null, boardNumber: 4, order: 70, status: "PENDING", playerAId: 7, playerBId: 8 },
  ];

  const progress = getGroupStageProgress(allMatches);
  assert.deepEqual(progress, { total: 5, completed: 3, remaining: 2, isComplete: false });
  assert.equal(areAllGroupMatchesComplete(allMatches), false);

  // Boards 1, 2, 3 finished their own groups but MUST WAIT — no knockout matches unlocked!
  for (const [boardNumber, naturalGroupId] of [[1, 676], [2, 677], [3, 678]] as const) {
    const q = selectBoardPendingQueue(allMatches, { boardNumber, naturalGroupId, isBoardRotation: false });
    assert.equal(q.nextUpMatch, null, `Board ${boardNumber} must wait until all groups finish`);
    assert.deepEqual(q.upcomingMatches, []);
  }

  // Board 4 presents ONLY Group D matches (8429, then 8430) — Consolation QF4 (8441) stays locked!
  const board4Before = selectBoardPendingQueue(allMatches, { boardNumber: 4, naturalGroupId: 679, isBoardRotation: false });
  assert.equal(board4Before.nextUpMatch?.id, 8429);
  assert.deepEqual(board4Before.upcomingMatches.map(m => m.id), [8430]);

  // After 8429 completes -> 8430 is Next Up, knockout still locked
  const after8429 = allMatches.map(m => (m.id === 8429 ? { ...m, status: "COMPLETED" } : m));
  assert.equal(selectBoardPendingQueue(after8429, { boardNumber: 1, naturalGroupId: 676 }).nextUpMatch, null);
  assert.equal(selectBoardPendingQueue(after8429, { boardNumber: 4, naturalGroupId: 679 }).nextUpMatch?.id, 8430);

  // After final group match (8430) completes -> ALL 4 boards unlock their knockout queues!
  const afterAllGroups = allMatches.map(m => (m.id === 8429 || m.id === 8430 ? { ...m, status: "COMPLETED" } : m));
  assert.equal(areAllGroupMatchesComplete(afterAllGroups), true);
  assert.equal(selectBoardPendingQueue(afterAllGroups, { boardNumber: 1, naturalGroupId: 676 }).nextUpMatch?.id, 8431);
  assert.equal(selectBoardPendingQueue(afterAllGroups, { boardNumber: 2, naturalGroupId: 677 }).nextUpMatch?.id, 8434);
  assert.equal(selectBoardPendingQueue(afterAllGroups, { boardNumber: 3, naturalGroupId: 678 }).nextUpMatch?.id, 8438);
  assert.equal(selectBoardPendingQueue(afterAllGroups, { boardNumber: 4, naturalGroupId: 679 }).nextUpMatch?.id, 8441);
});

test("group stage priority: manually reassigned guest group > board's own group (standard & board rotation)", () => {
  const standardMatches = [
    { id: 1, stage: "GROUP", roundKey: "R5", groupId: 10, boardNumber: null, order: 10, status: "PENDING", playerAId: 1, playerBId: 2 },
    { id: 2, stage: "GROUP", roundKey: "R5", groupId: 11, boardNumber: 1, order: 25, status: "PENDING", playerAId: 3, playerBId: 4 },
    { id: 3, stage: "KNOCKOUT", roundKey: "QF", groupId: null, boardNumber: 1, order: 60, status: "PENDING", playerAId: 5, playerBId: 6 },
  ];

  const stdQueue = selectBoardPendingQueue(standardMatches, {
    boardNumber: 1,
    naturalGroupId: 10,
    isBoardRotation: false,
  });
  assert.deepEqual(stdQueue.guestGroupMatches.map(m => m.id), [2]);
  assert.deepEqual(stdQueue.ownGroupMatches.map(m => m.id), [1]);
  assert.deepEqual(stdQueue.knockoutMatches, [], "Knockout stays locked while group matches are pending");
  assert.deepEqual(stdQueue.orderedQueue.map(m => m.id), [2, 1]);

  const rotationMatches = [
    { id: 10, stage: "GROUP", roundKey: "R4", groupId: 1, boardNumber: 2, order: 20, status: "PENDING", playerAId: 1, playerBId: 2 },
    { id: 11, stage: "GROUP", roundKey: "R4", groupId: 2, boardNumber: 2, order: 21, status: "PENDING", playerAId: 3, playerBId: 4 },
    { id: 13, stage: "KNOCKOUT", roundKey: "QF", groupId: null, boardNumber: 2, order: 61, status: "PENDING", playerAId: 7, playerBId: 8 },
  ];
  const rotQueue = selectBoardPendingQueue(rotationMatches, {
    boardNumber: 2,
    naturalGroupId: 1,
    isBoardRotation: true,
  });
  assert.deepEqual(rotQueue.ownGroupMatches.map(m => m.id), [10, 11]);
  assert.deepEqual(rotQueue.knockoutMatches, []);
  assert.equal(rotQueue.nextUpMatch?.id, 10);
});

test("auto-resolved BYE group matches count as completed toward the group completion gate", () => {
  const matchesWithBye = [
    { id: 1, stage: "GROUP", groupId: 1, boardNumber: null, order: 1, status: "COMPLETED", playerAId: 1, playerBId: 99 }, // auto-resolved BYE
    { id: 2, stage: "GROUP", groupId: 1, boardNumber: null, order: 2, status: "COMPLETED", playerAId: 1, playerBId: 2 },
    { id: 3, stage: "KNOCKOUT", roundKey: "SF", groupId: null, boardNumber: 1, order: 10, status: "PENDING", playerAId: 1, playerBId: 2 },
  ];
  assert.equal(areAllGroupMatchesComplete(matchesWithBye), true);
  assert.equal(selectBoardPendingQueue(matchesWithBye, { boardNumber: 1, naturalGroupId: 1 }).nextUpMatch?.id, 3);
});

test("standalone knockout (no group matches) has knockout unlocked immediately", () => {
  const koOnly = [
    { id: 10, stage: "KNOCKOUT", roundKey: "QF", groupId: null, boardNumber: 1, order: 1, status: "PENDING", playerAId: 1, playerBId: 2 },
  ];
  assert.equal(areAllGroupMatchesComplete(koOnly), true);
  assert.equal(selectBoardPendingQueue(koOnly, { boardNumber: 1 }).nextUpMatch?.id, 10);
});

test("getConfiguredTournamentBoardCount resolves configured boards before any groups or matches exist", () => {
  // Multi-Stage standard: 4 groups -> 4 boards pre-start
  assert.equal(getConfiguredTournamentBoardCount("MULTI_STAGE", { groupCount: 4, groupScheduleMode: "standard" }, 0, []), 4);
  // Multi-Stage board rotation: 4 groups / 2 boards -> 2 boards pre-start
  assert.equal(getConfiguredTournamentBoardCount("MULTI_STAGE", { groupCount: 4, numberOfBoards: 2, groupScheduleMode: "board_rotation" }, 0, []), 2);
  // Round Robin: 3 groups -> 3 boards pre-start
  assert.equal(getConfiguredTournamentBoardCount("ROUND_ROBIN", { groupCount: 3 }, 0, []), 3);
  // Knockout-only: numBoards -> 2 boards pre-start
  assert.equal(getConfiguredTournamentBoardCount("KNOCKOUT", { numBoards: 2 }, 0, []), 2);
  // Active tournament with 4 generated groups in board rotation -> 2 boards
  assert.equal(getConfiguredTournamentBoardCount("MULTI_STAGE", { groupCount: 4, numberOfBoards: 2, groupScheduleMode: "board_rotation" }, 4, []), 2);
});
