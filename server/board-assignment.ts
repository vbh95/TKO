import type { TournamentSettings } from "@shared/schema";
import {
  getThirdPlaceBoardNumber,
  usesThirdPlaceBoardSplit,
} from "./third-place-bracket";
import {
  getThirdFourthPlaceBoardNumber,
  isThirdFourthPlaceRound,
} from "@shared/third-fourth-place-bracket";

export type ScheduledMatch = {
  id: number;
  stage: string;
  roundKey: string;
  order: number;
  groupId?: number | null;
  boardNumber?: number | null;
  status?: string;
  playerAId?: number | null;
  playerBId?: number | null;
};

export type ScheduledGroup = {
  id: number;
  name: string;
};

type BoardSettings = TournamentSettings & { numBoards?: number };

function hasValidBoardRotation(groupCount: number, settings: BoardSettings): boolean {
  return settings.groupScheduleMode === "board_rotation" &&
    Number.isInteger(settings.numberOfBoards) &&
    (settings.numberOfBoards || 0) > 0 &&
    groupCount === (settings.numberOfBoards || 0) * 2;
}

export function getTournamentBoardCount(
  groups: ScheduledGroup[],
  rawSettings: TournamentSettings | undefined,
  matches: ScheduledMatch[] = [],
): number {
  const settings = (rawSettings || {}) as BoardSettings;
  if (groups.length > 0) {
    if (hasValidBoardRotation(groups.length, settings)) {
      return settings.numberOfBoards || 1;
    }
    return groups.length;
  }

  if (Number.isInteger(settings.numBoards) && (settings.numBoards || 0) > 0) {
    return settings.numBoards || 1;
  }

  const matchesPerRound = new Map<string, number>();
  for (const match of matches) {
    if (match.stage === "GROUP") continue;
    const key = `${match.stage}:${match.roundKey}`;
    matchesPerRound.set(key, (matchesPerRound.get(key) || 0) + 1);
  }
  let inferredBoardCount = 1;
  matchesPerRound.forEach(roundMatchCount => {
    inferredBoardCount = Math.max(inferredBoardCount, roundMatchCount);
  });
  return inferredBoardCount;
}

export function getDefaultMatchBoardNumber(
  match: ScheduledMatch,
  matches: ScheduledMatch[],
  groupCount: number,
  rawSettings: TournamentSettings | undefined,
): number {
  const settings = (rawSettings || {}) as BoardSettings;
  const roundMatches = matches
    .filter(item => item.stage === match.stage && item.roundKey === match.roundKey)
    .sort((a, b) => a.order - b.order);
  const matchIndex = roundMatches.findIndex(item => item.id === match.id);
  if (matchIndex < 0) return 1;

  if (match.stage === "KNOCKOUT" && match.roundKey.startsWith("TP_")) {
    return getThirdPlaceBoardNumber(matchIndex, groupCount, settings);
  }

  if (
    match.stage === "KNOCKOUT" &&
    settings.enableThirdAndFourthPlaceBracket &&
    groupCount > 0
  ) {
    const boardCount = hasValidBoardRotation(groupCount, settings)
      ? settings.numberOfBoards || groupCount
      : groupCount;
    if (match.roundKey === "BRONZE") return boardCount >= 3 ? 2 : 1;
    return getThirdFourthPlaceBoardNumber(
      matchIndex,
      isThirdFourthPlaceRound(match.roundKey),
      boardCount,
    );
  }

  if (match.stage !== "KNOCKOUT") {
    return (matchIndex % getTournamentBoardCount([], settings, matches)) + 1;
  }

  // Knockout-only tournaments have their own per-round board layout.
  if (groupCount === 0) {
    return (matchIndex % getTournamentBoardCount([], settings, matches)) + 1;
  }

  const mainMatches = matches
    .filter(item => item.stage === "KNOCKOUT" && !item.roundKey.startsWith("TP_"))
    .sort((a, b) => a.order - b.order);
  const firstRoundKey = mainMatches[0]?.roundKey;
  const validRotation = hasValidBoardRotation(groupCount, settings);
  const useThirdPlaceSplit = !!settings.enableThirdPlaceBracket &&
    validRotation &&
    usesThirdPlaceBoardSplit(groupCount, settings);

  if (match.roundKey === firstRoundKey) {
    if (settings.enableThirdPlaceBracket && validRotation) {
      const boardCount = settings.numberOfBoards || 1;
      if (useThirdPlaceSplit) {
        const halfBoards = boardCount / 2;
        return matchIndex < boardCount
          ? matchIndex + 1
          : ((matchIndex - boardCount) % halfBoards) + 1;
      }
      return (matchIndex % boardCount) + 1;
    }
    return matchIndex + 1;
  }

  const boardCount = settings.enableThirdPlaceBracket && validRotation
    ? settings.numberOfBoards || 1
    : groupCount;
  return (matchIndex % Math.max(1, boardCount)) + 1;
}

export function getEffectiveMatchBoardNumber(
  match: ScheduledMatch & { winnerId?: number | null },
  matches: ScheduledMatch[],
  groups: ScheduledGroup[],
  settings: TournamentSettings | undefined,
  byePlayerIds?: ReadonlySet<number>,
): number | null {
  const involvesBye = Boolean(
    byePlayerIds &&
    ((match.playerAId != null && byePlayerIds.has(match.playerAId)) ||
      (match.playerBId != null && byePlayerIds.has(match.playerBId))),
  );
  if (involvesBye) return null;
  if (
    match.status === "COMPLETED" &&
    (Boolean(match.playerAId) !== Boolean(match.playerBId) ||
      (match.playerAId == null && match.playerBId == null && match.winnerId == null))
  ) {
    return null;
  }
  if (match.boardNumber != null) return match.boardNumber;

  if (match.stage === "GROUP" && match.groupId != null) {
    const sortedGroups = [...groups].sort((a, b) => a.name.localeCompare(b.name));
    const groupIndex = sortedGroups.findIndex(group => group.id === match.groupId);
    if (groupIndex < 0) return null;
    const boardSettings = (settings || {}) as BoardSettings;
    const isValidRotation = hasValidBoardRotation(sortedGroups.length, boardSettings);
    return isValidRotation ? Math.floor(groupIndex / 2) + 1 : groupIndex + 1;
  }

  if (match.stage !== "GROUP") {
    return getDefaultMatchBoardNumber(match, matches, groups.length, settings);
  }

  return null;
}
