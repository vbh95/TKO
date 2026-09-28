import assert from "node:assert/strict";
import test from "node:test";
import {
  assertCompletedLegMatchesTransition,
  assertExpectedScoringVersion,
  assertIdempotentReplayMatches,
  assertLegHistoryMatchesScore,
  ScoringConflictError,
  validateOneLegAdvance,
} from "../server/scoring-integrity";

function expectConflict(action: () => void, expectedCode: string): void {
  assert.throws(
    action,
    (error: unknown) =>
      error instanceof ScoringConflictError && error.code === expectedCode,
  );
}

test("exactly one leg advances for either player", () => {
  assert.doesNotThrow(() => validateOneLegAdvance(0, 0, 1, 0));
  assert.doesNotThrow(() => validateOneLegAdvance(1, 0, 1, 1));
});

test("score jumps are rejected", () => {
  expectConflict(() => validateOneLegAdvance(0, 0, 2, 0), "INVALID_SCORE_JUMP");
  expectConflict(() => validateOneLegAdvance(0, 0, 1, 1), "INVALID_SCORE_JUMP");
});

test("score decreases are rejected", () => {
  expectConflict(() => validateOneLegAdvance(1, 0, 0, 0), "SCORE_DECREASE");
  expectConflict(() => validateOneLegAdvance(0, 1, 0, 0), "SCORE_DECREASE");
});

test("identical payloads compare canonically regardless of object key order", () => {
  const stored = {
    scoreA: 1,
    completedLeg: { winner: "A", visits: [{ player: "A", score: 501 }] },
    notes: { totalVisitsA: 3, totalVisitsB: 2 },
  };
  const replay = {
    notes: { totalVisitsB: 2, totalVisitsA: 3 },
    completedLeg: { visits: [{ player: "A", score: 501 }], winner: "A" },
    scoreA: 1,
  };

  assert.doesNotThrow(() => assertIdempotentReplayMatches(stored, replay));
});

test("reused submission ID with a changed payload is detected", () => {
  expectConflict(
    () => assertIdempotentReplayMatches(
      { scoreA: 1, scoreB: 0, notes: { totalVisitsA: 3 } },
      { scoreA: 1, scoreB: 0, notes: { totalVisitsA: 4 } },
    ),
    "SUBMISSION_ID_REUSED",
  );
});

test("completed-leg winner matches the side whose score advanced", () => {
  assert.doesNotThrow(() => assertCompletedLegMatchesTransition(1, 0, 1, 1, "B"));
  expectConflict(
    () => assertCompletedLegMatchesTransition(1, 0, 1, 1, "A"),
    "LEG_WINNER_MISMATCH",
  );
});

test("completed leg history count matches the authoritative match score", () => {
  assert.doesNotThrow(() => assertLegHistoryMatchesScore([{}, {}], 1, 1));
  expectConflict(
    () => assertLegHistoryMatchesScore([{}], 1, 1),
    "LEG_HISTORY_SCORE_MISMATCH",
  );
});

test("stale scoring versions are rejected", () => {
  assert.doesNotThrow(() => assertExpectedScoringVersion(4, 4));
  expectConflict(
    () => assertExpectedScoringVersion(5, 4),
    "STALE_SCORING_VERSION",
  );
});