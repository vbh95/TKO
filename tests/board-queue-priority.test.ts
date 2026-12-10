import test from "node:test";
import assert from "node:assert/strict";
import { selectBoardPendingQueue } from "../shared/board-queue";

test("Board 4 scenario: natural group matches with NULL boardNumber take priority over confirmed knockout match with numeric boardNumber", () => {
  const board4Matches = [
    { id: 8429, stage: "GROUP", roundKey: "R5", groupId: 679, boardNumber: null, order: 58, status: "PENDING", playerAId: 101, playerBId: 102 },
    { id: 8430, stage: "GROUP", roundKey: "R5", groupId: 679, boardNumber: null, order: 59, status: "PENDING", playerAId: 103, playerBId: 104 },
    { id: 8439, stage: "KNOCKOUT", roundKey: "T34_QF", groupId: null, boardNumber: 4, order: 68, status: "PENDING", playerAId: 201, playerBId: null },
    { id: 8441, stage: "KNOCKOUT", roundKey: "T34_QF", groupId: null, boardNumber: 4, order: 70, status: "PENDING", playerAId: 202, playerBId: 203 },
    { id: 8443, stage: "KNOCKOUT", roundKey: "T34_SF", groupId: null, boardNumber: 4, order: 72, status: "PENDING", playerAId: null, playerBId: null },
  ];

  const initial = selectBoardPendingQueue(board4Matches, {
    boardNumber: 4,
    naturalGroupId: 679,
    isBoardRotation: false,
  });

  assert.equal(initial.nextUpMatch?.id, 8429, "First outstanding Group D match (8429) must be Next Up");
  assert.deepEqual(
    initial.upcomingMatches.map(m => m.id),
    [8430, 8441],
    "Second Group D match (8430) precedes confirmed Consolation QF4 (8441); unconfirmed matches excluded",
  );

  // Automatic handover after 8429 completes -> 8430 becomes Next Up
  const afterFirst = selectBoardPendingQueue(
    board4Matches.map(m => (m.id === 8429 ? { ...m, status: "COMPLETED" } : m)),
    { boardNumber: 4, naturalGroupId: 679, isBoardRotation: false },
  );
  assert.equal(afterFirst.nextUpMatch?.id, 8430);
  assert.deepEqual(afterFirst.upcomingMatches.map(m => m.id), [8441]);

  // Automatic handover after final group match (8430) completes -> transitions cleanly to Consolation QF4 (8441)
  const afterFinalGroup = selectBoardPendingQueue(
    board4Matches.map(m => (m.id === 8429 || m.id === 8430 ? { ...m, status: "COMPLETED" } : m)),
    { boardNumber: 4, naturalGroupId: 679, isBoardRotation: false },
  );
  assert.equal(afterFinalGroup.nextUpMatch?.id, 8441);
  assert.deepEqual(afterFinalGroup.upcomingMatches, []);
});

test("three-tier priority: manually reassigned guest group > board's own group > eligible knockout", () => {
  const matches = [
    { id: 1, stage: "GROUP", roundKey: "R5", groupId: 10, boardNumber: null, order: 10, status: "PENDING", playerAId: 1, playerBId: 2 },
    { id: 2, stage: "GROUP", roundKey: "R5", groupId: 11, boardNumber: 1, order: 25, status: "PENDING", playerAId: 3, playerBId: 4 },
    { id: 3, stage: "KNOCKOUT", roundKey: "QF", groupId: null, boardNumber: 1, order: 60, status: "PENDING", playerAId: 5, playerBId: 6 },
    { id: 4, stage: "KNOCKOUT", roundKey: "T34_QF", groupId: null, boardNumber: 1, order: 67, status: "PENDING", playerAId: 7, playerBId: 8 },
  ];

  const queue = selectBoardPendingQueue(matches, {
    boardNumber: 1,
    naturalGroupId: 10,
    isBoardRotation: false,
  });

  assert.deepEqual(queue.guestGroupMatches.map(m => m.id), [2]);
  assert.deepEqual(queue.ownGroupMatches.map(m => m.id), [1]);
  assert.deepEqual(queue.knockoutMatches.map(m => m.id), [3, 4]);
  assert.deepEqual(queue.orderedQueue.map(m => m.id), [2, 1, 3, 4]);
  assert.equal(queue.nextUpMatch?.id, 2);
});

test("board rotation mode: numeric boardNumber group matches take priority over confirmed knockout matches", () => {
  const matches = [
    { id: 10, stage: "GROUP", roundKey: "R4", groupId: 1, boardNumber: 2, order: 20, status: "PENDING", playerAId: 1, playerBId: 2 },
    { id: 11, stage: "GROUP", roundKey: "R4", groupId: 2, boardNumber: 2, order: 21, status: "PENDING", playerAId: 3, playerBId: 4 },
    { id: 12, stage: "GROUP", roundKey: "R4", groupId: 3, boardNumber: 1, order: 19, status: "PENDING", playerAId: 5, playerBId: 6 },
    { id: 13, stage: "KNOCKOUT", roundKey: "QF", groupId: null, boardNumber: 2, order: 61, status: "PENDING", playerAId: 7, playerBId: 8 },
    { id: 14, stage: "KNOCKOUT", roundKey: "TP_QF", groupId: null, boardNumber: 2, order: 65, status: "PENDING", playerAId: 9, playerBId: 10 },
  ];

  const queue = selectBoardPendingQueue(matches, {
    boardNumber: 2,
    naturalGroupId: 1,
    isBoardRotation: true,
  });

  assert.deepEqual(queue.guestGroupMatches, []);
  assert.deepEqual(queue.ownGroupMatches.map(m => m.id), [10, 11]);
  assert.deepEqual(queue.knockoutMatches.map(m => m.id), [13, 14]);
  assert.equal(queue.nextUpMatch?.id, 10);
  assert.deepEqual(queue.upcomingMatches.map(m => m.id), [11, 13, 14]);
});

test("independent board progression: finished boards advance to knockout while unfinished board stays in group stage", () => {
  const allMatches = [
    // Board 1 (Group A complete) -> Main QF1 ready
    { id: 101, stage: "GROUP", groupId: 1, boardNumber: null, order: 1, status: "COMPLETED", playerAId: 1, playerBId: 2 },
    { id: 201, stage: "KNOCKOUT", roundKey: "QF", groupId: null, boardNumber: 1, order: 60, status: "PENDING", playerAId: 1, playerBId: 3 },
    // Board 4 (Group D has 1 pending) -> Group D match must beat Consolation QF4
    { id: 104, stage: "GROUP", groupId: 4, boardNumber: null, order: 58, status: "PENDING", playerAId: 7, playerBId: 8 },
    { id: 204, stage: "KNOCKOUT", roundKey: "T34_QF", groupId: null, boardNumber: 4, order: 70, status: "PENDING", playerAId: 9, playerBId: 10 },
  ];

  const board1 = selectBoardPendingQueue(allMatches, { boardNumber: 1, naturalGroupId: 1, isBoardRotation: false });
  const board4 = selectBoardPendingQueue(allMatches, { boardNumber: 4, naturalGroupId: 4, isBoardRotation: false });

  assert.equal(board1.nextUpMatch?.id, 201, "Board 1 advances independently to Main QF1");
  assert.equal(board4.nextUpMatch?.id, 104, "Board 4 stays on its unfinished Group D match");
});

test("consistent queues across standard tournaments (no consolation), original 3rd place, and manual cross-bracket overrides", () => {
  const standardMatches = [
    { id: 1, stage: "GROUP", groupId: 1, boardNumber: 1, order: 5, status: "PENDING", playerAId: 1, playerBId: 2 },
    { id: 2, stage: "KNOCKOUT", roundKey: "SF", groupId: null, boardNumber: 1, order: 30, status: "PENDING", playerAId: 3, playerBId: 4 },
  ];
  const stdQueue = selectBoardPendingQueue(standardMatches, { boardNumber: 1, naturalGroupId: 1, isBoardRotation: false });
  assert.equal(stdQueue.nextUpMatch?.id, 1, "Group match with numeric boardNumber still beats knockout match");

  // Original 3rd place bracket with TP wave gate respected via isAllowed
  const tpMatches = [
    { id: 10, stage: "KNOCKOUT", roundKey: "TP_QF", groupId: null, boardNumber: 3, order: 70, status: "PENDING", playerAId: 1, playerBId: 2 },
    { id: 11, stage: "KNOCKOUT", roundKey: "QF", groupId: null, boardNumber: 3, order: 62, status: "PENDING", playerAId: 3, playerBId: 4 },
  ];
  const gated = selectBoardPendingQueue(tpMatches, {
    boardNumber: 3,
    naturalGroupId: 3,
    isAllowed: m => !String(m.roundKey).startsWith("TP_"),
  });
  assert.equal(gated.nextUpMatch?.id, 11);
});
