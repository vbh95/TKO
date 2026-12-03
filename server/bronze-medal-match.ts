export const BRONZE_MEDAL_ROUND_KEY = "BRONZE";

export type BronzeMedalMatch = {
  id: number;
  stage: string;
  roundKey: string;
  order: number;
  playerAId: number | null;
  playerBId: number | null;
  scoreA: number | null;
  scoreB: number | null;
  status: string;
  winnerId: number | null;
};

export type BronzeMedalMatchUpdate = {
  matchId: number;
  updates: Partial<BronzeMedalMatch>;
};

export function isBronzeMedalMatch(match: Pick<BronzeMedalMatch, "stage" | "roundKey">): boolean {
  return match.stage === "KNOCKOUT" && match.roundKey === BRONZE_MEDAL_ROUND_KEY;
}

export function isMainFinalBlockedByBronze(
  matches: BronzeMedalMatch[],
  enabled: boolean,
): boolean {
  if (!enabled) return false;
  const bronzeMatch = matches.find(isBronzeMedalMatch);
  return !bronzeMatch || bronzeMatch.status !== "COMPLETED" || !bronzeMatch.winnerId;
}

/**
 * Keep the bronze match participants in sync with the two confirmed main
 * semifinal results. Any changed semifinal result invalidates an old bronze
 * result so it cannot award placements to the wrong players.
 */
export function getBronzeMedalMatchUpdate(
  matches: BronzeMedalMatch[],
): BronzeMedalMatchUpdate | null {
  const bronzeMatch = matches.find(isBronzeMedalMatch);
  if (!bronzeMatch) return null;

  const semifinals = matches
    .filter(match => match.stage === "KNOCKOUT" && match.roundKey === "SF")
    .sort((a, b) => a.order - b.order);
  if (semifinals.length !== 2) return null;

  const loserFor = (match: BronzeMedalMatch): number | null => {
    if (match.status !== "COMPLETED" || !match.winnerId || !match.playerAId || !match.playerBId) {
      return null;
    }
    if (match.winnerId === match.playerAId) return match.playerBId;
    if (match.winnerId === match.playerBId) return match.playerAId;
    return null;
  };
  const playerAId = loserFor(semifinals[0]);
  const playerBId = loserFor(semifinals[1]);

  if (bronzeMatch.playerAId === playerAId && bronzeMatch.playerBId === playerBId) {
    return null;
  }

  return {
    matchId: bronzeMatch.id,
    updates: {
      playerAId,
      playerBId,
      scoreA: 0,
      scoreB: 0,
      winnerId: null,
      status: "PENDING",
    },
  };
}
