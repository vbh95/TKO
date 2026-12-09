export const THIRD_FOURTH_PLACE_PREFIX = "T34_";

export type ThirdFourthRound = {
  roundKey: string;
  matchCount: number;
};

export function isThirdFourthPlaceRound(roundKey: string | null | undefined): boolean {
  return typeof roundKey === "string" && roundKey.startsWith(THIRD_FOURTH_PLACE_PREFIX);
}

export function isConsolationRound(roundKey: string | null | undefined): boolean {
  return typeof roundKey === "string" &&
    (roundKey.startsWith("TP_") || isThirdFourthPlaceRound(roundKey));
}

export function getThirdFourthPlaceRounds(qualifierCount: number): ThirdFourthRound[] {
  if (!Number.isInteger(qualifierCount) || qualifierCount < 2) return [];

  let slots = 1;
  while (slots < qualifierCount) slots *= 2;

  const rounds: ThirdFourthRound[] = [];
  for (let round = 0; round < Math.log2(slots); round++) {
    const matchCount = slots / Math.pow(2, round + 1);
    const roundName = matchCount >= 8
      ? `R${matchCount * 2}`
      : matchCount === 4
        ? "QF"
        : matchCount === 2
          ? "SF"
          : "F";
    rounds.push({
      roundKey: `${THIRD_FOURTH_PLACE_PREFIX}${roundName}`,
      matchCount,
    });
  }
  return rounds;
}

export function isThirdFourthPlaceEligible(
  tournamentType: string,
  playerCount: number,
  groupCount: number,
  promotedPerGroup = 2,
): boolean {
  if (
    tournamentType !== "MULTI_STAGE" ||
    !Number.isInteger(groupCount) ||
    groupCount < 2 ||
    groupCount > 8 ||
    promotedPerGroup !== 2 ||
    !Number.isInteger(playerCount) ||
    playerCount < groupCount * 4
  ) {
    return false;
  }

  const playersPerGroup = Math.ceil(playerCount / groupCount);
  return Array.from({ length: groupCount }, (_, groupIndex) =>
    Math.max(0, Math.min(
      playersPerGroup,
      playerCount - groupIndex * playersPerGroup,
    )),
  ).every(groupSize => groupSize >= 4);
}

export function getThirdFourthPlaceBoardNumber(
  matchIndex: number,
  consolation: boolean,
  boardCount: number,
): number {
  const mainBoards = boardCount >= 4
    ? [1, 2]
    : boardCount === 3
      ? [1, 2]
      : boardCount === 2
        ? [1]
        : [1];
  const consolationBoards = boardCount >= 4
    ? [3, 4]
    : boardCount === 3
      ? [3]
      : boardCount === 2
        ? [2]
        : [1];
  const lane = consolation ? consolationBoards : mainBoards;
  return lane[Math.abs(matchIndex) % lane.length] || 1;
}
