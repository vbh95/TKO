import { isConsolationRound } from "@shared/third-fourth-place-bracket";

export interface LeaguePointsMatch {
  stage: string;
  roundKey: string;
  status: string;
  playerAId: number | null;
  playerBId: number | null;
  winnerId: number | null;
}

export type ConsolationPointsPolicy = "legacy" | "v2";

const isPlayerInMatch = (match: LeaguePointsMatch, playerId: number) =>
  match.playerAId === playerId || match.playerBId === playerId;

const isPlayedMatch = (match: LeaguePointsMatch) =>
  match.status === "COMPLETED" && match.playerAId !== null && match.playerBId !== null;

/**
 * Returns one final-placement total per tournament. Bronze replaces the usual
 * semifinalist total only in legacy policy after its result is confirmed; in
 * the v2 consolation policy, Bronze awards no extra points and consolation
 * finishes follow the updated consolation points table.
 */
export function getTournamentLeaguePoints(
  playerId: number,
  matches: readonly LeaguePointsMatch[],
  bronzeMedalEnabled = false,
  consolationPointsPolicy: ConsolationPointsPolicy = "legacy",
): number {
  const completed = matches.filter(match => match.status === "COMPLETED");
  const mainEliminationMatches = completed.filter(match =>
    !isConsolationRound(match.roundKey) && (
      match.stage === "KNOCKOUT" ||
      match.stage === "WINNERS_BRACKET" ||
      match.stage === "LOSERS_BRACKET" ||
      match.stage === "GRAND_FINAL"
    ),
  );
  const finalMatch = mainEliminationMatches.find(match =>
    match.roundKey === "F" || match.stage === "GRAND_FINAL",
  );

  if (finalMatch && isPlayedMatch(finalMatch)) {
    if (finalMatch.winnerId === playerId) return 40;
    if (isPlayerInMatch(finalMatch, playerId)) return 30;
  }

  const semiFinalist = mainEliminationMatches.some(match =>
    match.roundKey === "SF" && isPlayerInMatch(match, playerId),
  );
  if (semiFinalist) {
    if (bronzeMedalEnabled && consolationPointsPolicy === "legacy") {
      const bronzeMatch = completed.find(match =>
        match.stage === "KNOCKOUT" && match.roundKey === "BRONZE" &&
        match.winnerId !== null && isPlayerInMatch(match, playerId),
      );
      if (bronzeMatch) return bronzeMatch.winnerId === playerId ? 25 : 20;
    }
    return 20;
  }

  if (mainEliminationMatches.some(match =>
    match.roundKey === "QF" && isPlayerInMatch(match, playerId),
  )) return 10;

  if (mainEliminationMatches.some(match =>
    match.roundKey === "R16" && isPlayerInMatch(match, playerId),
  )) {
    // Keep historical non-Bronze league totals unchanged; the v2 policy and
    // Bronze-enabled points scheme assign 8 points to a Round-of-16 finish.
    return (consolationPointsPolicy === "v2" || bronzeMedalEnabled) ? 8 : 5;
  }

  if (consolationPointsPolicy === "v2") {
    const consolationMatches = completed.filter(match =>
      match.stage === "KNOCKOUT" && isConsolationRound(match.roundKey),
    );
    const consolationFinal = consolationMatches.find(match =>
      match.roundKey === "TP_F" || match.roundKey === "T34_F",
    );
    if (consolationFinal && isPlayedMatch(consolationFinal)) {
      if (consolationFinal.winnerId === playerId) return 20;
      if (isPlayerInMatch(consolationFinal, playerId)) return 15;
    }
    if (consolationMatches.some(match =>
      (match.roundKey === "TP_SF" || match.roundKey === "T34_SF") &&
      isPlayerInMatch(match, playerId),
    )) return 10;
    if (consolationMatches.some(match =>
      (match.roundKey === "TP_QF" || match.roundKey === "T34_QF") &&
      isPlayerInMatch(match, playerId),
    )) return 8;
    if (consolationMatches.some(match =>
      (match.roundKey === "TP_R16" || match.roundKey === "T34_R16") &&
      isPlayerInMatch(match, playerId),
    )) return 6;
  }

  return 5;
}
