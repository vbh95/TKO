/**
 * Counts actual entrants who can qualify into the main knockout.
 * Multi-stage groups promote up to two players each, matching match generation.
 */
export function getMainKnockoutQualifierCount(
  tournamentType: string,
  playerCount: number,
  groupCount = 0,
  promotedPerGroup = 2,
): number {
  const players = Number.isFinite(playerCount) ? Math.max(0, Math.floor(playerCount)) : 0;
  if (tournamentType === "KNOCKOUT") return players;
  if (tournamentType !== "MULTI_STAGE") return 0;

  const groups = Number.isFinite(groupCount) ? Math.floor(groupCount) : 0;
  const promoted = Number.isFinite(promotedPerGroup)
    ? Math.max(0, Math.floor(promotedPerGroup))
    : 0;
  if (players === 0 || groups < 1 || promoted === 0) return 0;

  const playersPerGroup = Math.ceil(players / groups);
  let qualifiers = 0;
  for (let groupIndex = 0; groupIndex < groups; groupIndex++) {
    const groupSize = Math.max(
      0,
      Math.min(playersPerGroup, players - groupIndex * playersPerGroup),
    );
    qualifiers += Math.min(promoted, groupSize);
  }
  return qualifiers;
}
