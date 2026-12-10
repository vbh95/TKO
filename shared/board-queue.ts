export type BoardQueueMatch = {
  id: number;
  stage?: string | null;
  roundKey?: string | null;
  groupId?: number | null;
  boardNumber?: number | null;
  effectiveBoardNumber?: number | null;
  order?: number | null;
  status?: string | null;
  playerAId?: number | null;
  playerBId?: number | null;
};

export interface GroupStageProgress {
  total: number;
  completed: number;
  remaining: number;
  isComplete: boolean;
}

export interface SelectBoardPendingQueueOptions<T extends BoardQueueMatch> {
  boardNumber: number;
  naturalGroupId?: number | null;
  isBoardRotation?: boolean;
  knockoutUnlocked?: boolean;
  getEffectiveBoard?: (match: T) => number | null;
  isAllowed?: (match: T) => boolean;
}

export interface BoardPendingQueueResult<T extends BoardQueueMatch> {
  guestGroupMatches: T[];
  ownGroupMatches: T[];
  knockoutMatches: T[];
  orderedQueue: T[];
  nextUpMatch: T | null;
  upcomingMatches: T[];
}

function isGroupStageMatch(match: BoardQueueMatch): boolean {
  if (match.stage) return match.stage === "GROUP";
  return match.groupId != null;
}

/**
 * Computes tournament-wide group-stage completion progress.
 * Automatically resolved group-stage BYEs have status === "COMPLETED" and count as completed.
 * Non-group tournaments (total === 0) report isComplete: true.
 */
export function getGroupStageProgress(matches: readonly BoardQueueMatch[]): GroupStageProgress {
  let total = 0;
  let completed = 0;
  for (const match of matches) {
    if (!isGroupStageMatch(match)) continue;
    total++;
    if (match.status === "COMPLETED") completed++;
  }
  const remaining = Math.max(0, total - completed);
  return {
    total,
    completed,
    remaining,
    isComplete: remaining === 0,
  };
}

export function areAllGroupMatchesComplete(matches: readonly BoardQueueMatch[]): boolean {
  return getGroupStageProgress(matches).isComplete;
}

function compareByOrder(a: BoardQueueMatch, b: BoardQueueMatch): number {
  const orderDiff = (a.order ?? 0) - (b.order ?? 0);
  return orderDiff !== 0 ? orderDiff : a.id - b.id;
}

/**
 * Shared board queue selector used by tablet scorers, admin live boards, public
 * board displays, and server board endpoints.
 *
 * Priority order on every board:
 *   1. Manually reassigned guest group matches (stage === GROUP, different group, explicit boardNumber === boardNumber)
 *   2. This board's own scheduled group-stage matches (natural group in standard mode, or boardNumber === boardNumber in board rotation)
 *   3. Eligible knockout matches assigned to this board (Main, 3rd Place, 3rd & 4th Place, Bronze, or manual override)
 */
export function selectBoardPendingQueue<T extends BoardQueueMatch>(
  matches: readonly T[],
  options: SelectBoardPendingQueueOptions<T>,
): BoardPendingQueueResult<T> {
  const {
    boardNumber,
    naturalGroupId = null,
    isBoardRotation = false,
    knockoutUnlocked = areAllGroupMatchesComplete(matches),
    getEffectiveBoard,
    isAllowed,
  } = options;

  const guestGroupMatches: T[] = [];
  const ownGroupMatches: T[] = [];
  const knockoutMatches: T[] = [];

  for (const match of matches) {
    if (match.status !== "PENDING") continue;
    if (!match.playerAId || !match.playerBId) continue;
    if (isAllowed && !isAllowed(match)) continue;

    const isGroup = isGroupStageMatch(match);
    if (!isGroup && !knockoutUnlocked) continue;

    if (getEffectiveBoard) {
      if (getEffectiveBoard(match) !== boardNumber) continue;
    } else if (isGroup) {
      if (isBoardRotation) {
        if (match.boardNumber !== boardNumber) continue;
      } else {
        const isOwnNatural =
          naturalGroupId != null &&
          naturalGroupId !== 0 &&
          match.groupId === naturalGroupId &&
          (match.boardNumber == null || match.boardNumber === boardNumber);
        const isManualGuest =
          match.groupId !== naturalGroupId &&
          match.boardNumber === boardNumber;
        if (!isOwnNatural && !isManualGuest) continue;
      }
    } else {
      const assignedBoard = match.boardNumber ?? match.effectiveBoardNumber ?? null;
      if (assignedBoard !== boardNumber) continue;
    }

    if (isGroup) {
      const isManualGuestGroup =
        !isBoardRotation &&
        naturalGroupId != null &&
        naturalGroupId !== 0 &&
        match.groupId !== naturalGroupId &&
        match.boardNumber === boardNumber;

      if (isManualGuestGroup) {
        guestGroupMatches.push(match);
      } else {
        ownGroupMatches.push(match);
      }
    } else {
      knockoutMatches.push(match);
    }
  }

  guestGroupMatches.sort(compareByOrder);
  ownGroupMatches.sort(compareByOrder);
  knockoutMatches.sort(compareByOrder);

  const orderedQueue = [
    ...guestGroupMatches,
    ...ownGroupMatches,
    ...knockoutMatches,
  ];

  return {
    guestGroupMatches,
    ownGroupMatches,
    knockoutMatches,
    orderedQueue,
    nextUpMatch: orderedQueue[0] ?? null,
    upcomingMatches: orderedQueue.slice(1),
  };
}
