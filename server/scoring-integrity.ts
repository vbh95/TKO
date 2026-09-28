/**
 * Pure scoring-integrity rules.
 *
 * This module deliberately has no database, HTTP, or application imports so
 * the rules can be tested without starting the server or connecting to Neon.
 */
export class ScoringConflictError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message);
    this.name = "ScoringConflictError";
  }
}

export class ScoringValidationError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message);
    this.name = "ScoringValidationError";
  }
}

export function isExactlyOneLegAdvance(
  previousScoreA: number,
  previousScoreB: number,
  requestedScoreA: number,
  requestedScoreB: number,
): boolean {
  const deltaA = requestedScoreA - previousScoreA;
  const deltaB = requestedScoreB - previousScoreB;
  return (deltaA === 1 && deltaB === 0) || (deltaA === 0 && deltaB === 1);
}

export function validateOneLegAdvance(
  previousScoreA: number,
  previousScoreB: number,
  requestedScoreA: number,
  requestedScoreB: number,
): void {
  if (![previousScoreA, previousScoreB, requestedScoreA, requestedScoreB].every(Number.isInteger)) {
    throw new ScoringValidationError("Scores must be whole numbers", "INVALID_SCORE");
  }

  if (requestedScoreA < previousScoreA || requestedScoreB < previousScoreB) {
    throw new ScoringConflictError("Scorer results cannot decrease a score", "SCORE_DECREASE");
  }

  if (!isExactlyOneLegAdvance(previousScoreA, previousScoreB, requestedScoreA, requestedScoreB)) {
    throw new ScoringConflictError("A score update must advance exactly one leg", "INVALID_SCORE_JUMP");
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nested]) => [key, canonicalize(nested)]),
    );
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function assertIdempotentReplayMatches(
  existingPayload: unknown,
  requestedPayload: unknown,
): void {
  if (canonicalJson(existingPayload) !== canonicalJson(requestedPayload)) {
    throw new ScoringConflictError(
      "This submission was already used with different data",
      "SUBMISSION_ID_REUSED",
    );
  }
}

export function assertCompletedLegMatchesTransition(
  previousScoreA: number,
  previousScoreB: number,
  requestedScoreA: number,
  requestedScoreB: number,
  winner: "A" | "B",
): void {
  const advancedSide =
    requestedScoreA === previousScoreA + 1 && requestedScoreB === previousScoreB
      ? "A"
      : requestedScoreB === previousScoreB + 1 && requestedScoreA === previousScoreA
        ? "B"
        : null;

  if (advancedSide !== winner) {
    throw new ScoringConflictError(
      "Completed-leg winner does not match the score transition",
      "LEG_WINNER_MISMATCH",
    );
  }
}

export function assertLegHistoryMatchesScore(
  completedLegHistory: unknown[],
  scoreA: number,
  scoreB: number,
): void {
  if (completedLegHistory.length !== scoreA + scoreB) {
    throw new ScoringConflictError(
      "Stored leg history does not match the current match score",
      "LEG_HISTORY_SCORE_MISMATCH",
    );
  }
}

export function assertExpectedScoringVersion(
  currentVersion: number,
  expectedVersion: number,
): void {
  if (currentVersion !== expectedVersion) {
    throw new ScoringConflictError(
      "The match was updated by another request",
      "STALE_SCORING_VERSION",
    );
  }
}