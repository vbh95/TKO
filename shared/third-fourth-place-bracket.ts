export const THIRD_FOURTH_PLACE_PREFIX = "T34_";

export type ThirdFourthRound = {
  roundKey: string;
  matchCount: number;
};

export type KnockoutSlotPairing = {
  aGroupIdx: number;
  aPos: number;
  bGroupIdx: number;
  bPos: number;
};

export function getGroupToKnockoutPairings(
  groupCount: number,
  firstRoundMatchCount: number,
  settings?: {
    seeded?: boolean;
    groupScheduleMode?: string;
    promotedPerGroup?: number;
  } | null,
): KnockoutSlotPairing[] {
  if (groupCount <= 0 || firstRoundMatchCount <= 0) return [];

  const pairings: KnockoutSlotPairing[] = [];
  if (groupCount === 4) {
    pairings.push({ aGroupIdx: 0, aPos: 0, bGroupIdx: 1, bPos: 1 });
    pairings.push({ aGroupIdx: 2, aPos: 1, bGroupIdx: 3, bPos: 0 });
    pairings.push({ aGroupIdx: 2, aPos: 0, bGroupIdx: 3, bPos: 1 });
    pairings.push({ aGroupIdx: 0, aPos: 1, bGroupIdx: 1, bPos: 0 });
  } else {
    for (let i = 0; i < groupCount; i += 2) {
      const oppIdx = i + 1;
      if (oppIdx < groupCount) {
        pairings.push(
          { aGroupIdx: i, aPos: 0, bGroupIdx: oppIdx, bPos: 1 },
          { aGroupIdx: i, aPos: 1, bGroupIdx: oppIdx, bPos: 0 },
        );
      } else {
        pairings.push({ aGroupIdx: i, aPos: 0, bGroupIdx: i, bPos: 1 });
      }
    }
  }

  const promotedPerGroup = settings?.promotedPerGroup ?? 2;
  const seededPairings: KnockoutSlotPairing[] = (() => {
    if (!settings?.seeded) return pairings;
    if (
      groupCount === 8 &&
      settings.groupScheduleMode === "board_rotation" &&
      promotedPerGroup === 2
    ) {
      return [
        { aGroupIdx: 0, aPos: 0, bGroupIdx: 7, bPos: 1 },
        { aGroupIdx: 1, aPos: 0, bGroupIdx: 6, bPos: 1 },
        { aGroupIdx: 2, aPos: 0, bGroupIdx: 5, bPos: 1 },
        { aGroupIdx: 3, aPos: 0, bGroupIdx: 4, bPos: 1 },
        { aGroupIdx: 4, aPos: 0, bGroupIdx: 3, bPos: 1 },
        { aGroupIdx: 5, aPos: 0, bGroupIdx: 2, bPos: 1 },
        { aGroupIdx: 6, aPos: 0, bGroupIdx: 1, bPos: 1 },
        { aGroupIdx: 7, aPos: 0, bGroupIdx: 0, bPos: 1 },
      ];
    }
    type Cluster = [KnockoutSlotPairing] | [KnockoutSlotPairing, KnockoutSlotPairing];
    const clusters: Cluster[] = [];
    for (let i = 0; i < groupCount; i += 2) {
      const oppIdx = i + 1;
      if (oppIdx < groupCount) {
        clusters.push([
          { aGroupIdx: i, aPos: 0, bGroupIdx: oppIdx, bPos: 1 },
          { aGroupIdx: i, aPos: 1, bGroupIdx: oppIdx, bPos: 0 },
        ]);
      } else {
        clusters.push([{ aGroupIdx: i, aPos: 0, bGroupIdx: i, bPos: 1 }]);
      }
    }
    const firstMatches = clusters.map(c => c[0]);
    const secondMatches = clusters
      .filter((c): c is [KnockoutSlotPairing, KnockoutSlotPairing] => c.length === 2)
      .map(c => c[1])
      .reverse();
    return [...firstMatches, ...secondMatches];
  })();

  const mainQualifierCount = groupCount * promotedPerGroup;
  const hasMainBracketByes = mainQualifierCount < firstRoundMatchCount * 2;
  if (hasMainBracketByes) {
    const fullMatchCount = mainQualifierCount - firstRoundMatchCount;
    const fullPairings = pairings.slice(0, fullMatchCount);
    const placedQualifiers = new Set<string>();
    for (const pairing of fullPairings) {
      placedQualifiers.add(`${pairing.aGroupIdx}:${pairing.aPos}`);
      placedQualifiers.add(`${pairing.bGroupIdx}:${pairing.bPos}`);
    }
    const byePairings: KnockoutSlotPairing[] = [];
    for (let groupIdx = 0; groupIdx < groupCount; groupIdx++) {
      for (let position = 0; position < promotedPerGroup; position++) {
        if (!placedQualifiers.has(`${groupIdx}:${position}`)) {
          byePairings.push({
            aGroupIdx: groupIdx,
            aPos: position,
            bGroupIdx: -1,
            bPos: -1,
          });
        }
      }
    }
    return [...fullPairings, ...byePairings].slice(0, firstRoundMatchCount);
  }
  return settings?.seeded ? seededPairings : pairings;
}

export function formatKnockoutSlotLabel(
  groupName: string | undefined,
  position: number,
  isConsolation: boolean,
): string {
  if (!groupName || position < 0) return "TBD";
  const rank = isConsolation ? position + 3 : position + 1;
  const ordinal = rank === 1 ? "1st" : rank === 2 ? "2nd" : rank === 3 ? "3rd" : `${rank}th`;
  return `${ordinal} ${groupName}`;
}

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
