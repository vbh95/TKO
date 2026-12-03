export interface LeaguePointsMatch {
  stage: string;
  roundKey: string;
  status: string;
  playerAId: number | null;
  playerBId: number | null;
  winnerId: number | null;
}

const isPlayerInMatch = (match: LeaguePointsMatch, playerId: number) =>
  match.playerAId === playerId || match.playerBId === playerId;

/**
 * Returns one final-placement total per tournament. Bronze replaces the usual
 * semifinalist total only after its result is confirmed; it is never additive.
 */
export function getTournamentLeaguePoints(
  playerId: number,
  matches: readonly LeaguePointsMatch[],
  bronzeMedalEnabled = false,
): number {
  const completed = matches.filter(match => match.status === "COMPLETED");
  const eliminationMatches = completed.filter(match =>
    match.stage === "KNOCKOUT" ||
    match.stage === "WINNERS_BRACKET" ||
    match.stage === "LOSERS_BRACKET" ||
    match.stage === "GRAND_FINAL",
  );
  const finalMatch = eliminationMatches.find(match =>
    match.roundKey === "F" || match.stage === "GRAND_FINAL",
  );

  if (finalMatch?.winnerId === playerId) return 40;
  if (finalMatch && isPlayerInMatch(finalMatch, playerId)) return 30;

  const semiFinalist = eliminationMatches.some(match =>
    match.roundKey === "SF" && isPlayerInMatch(match, playerId),
  );
  if (semiFinalist) {
    if (bronzeMedalEnabled) {
      const bronzeMatch = completed.find(match =>
        match.stage === "KNOCKOUT" && match.roundKey === "BRONZE" &&
        match.winnerId !== null && isPlayerInMatch(match, playerId),
      );
      if (bronzeMatch) return bronzeMatch.winnerId === playerId ? 25 : 20;
    }
    return 20;
  }

  if (eliminationMatches.some(match =>
    match.roundKey === "QF" && isPlayerInMatch(match, playerId),
  )) return 10;

  if (eliminationMatches.some(match =>
    match.roundKey === "R16" && isPlayerInMatch(match, playerId),
  )) {
    // Keep historical non-Bronze league totals unchanged; the Bronze-enabled
    // points scheme explicitly assigns 8 points to a Round-of-16 finish.
    return bronzeMedalEnabled ? 8 : 5;
  }

  return 5;
}
