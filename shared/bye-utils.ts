import type { Player, Tournament, TournamentSettings } from "./schema";

export const MIN_TOURNAMENT_CAPACITY = 2;
export const MAX_TOURNAMENT_CAPACITY = 48;

export function isByePlayer(player: Pick<Player, "isBye"> | null | undefined): boolean {
  return Boolean(player?.isBye);
}

/**
 * Legs required to win a match of the configured Best-of format.
 * Examples: Bo1 -> 1, Bo3 -> 2, Bo5 -> 3, Bo7 -> 4, Bo9 -> 5, Bo11 -> 6.
 */
export function getLegsToWin(bestOf: number): number {
  const safeBestOf = Number.isFinite(bestOf) && bestOf >= 1 ? Math.floor(bestOf) : 1;
  return Math.ceil(safeBestOf / 2);
}

/**
 * Distributes `totalSlots` across `groupCount` groups as evenly as possible.
 * Example: 21 slots in 4 groups -> [6, 5, 5, 5].
 * Example: 24 slots in 4 groups -> [6, 6, 6, 6].
 */
export function getBalancedGroupSizes(totalSlots: number, groupCount: number): number[] {
  if (!Number.isInteger(groupCount) || groupCount <= 0) return [];
  const safeTotal = Math.max(0, Math.floor(totalSlots));
  const base = Math.floor(safeTotal / groupCount);
  const remainder = safeTotal % groupCount;
  return Array.from({ length: groupCount }, (_, idx) => base + (idx < remainder ? 1 : 0));
}

/**
 * Distributes BYE placeholders evenly across groups (e.g. 5 BYEs across 4 groups -> [2, 1, 1, 1])
 * and fills the remaining slots in each group with real players up to balanced group sizes.
 */
export function distributePlayersAndByesAcrossGroups<TReal, TBye>(
  realPlayers: TReal[],
  byePlayers: TBye[],
  groupCount: number,
): Array<Array<TReal | TBye>> {
  if (!Number.isInteger(groupCount) || groupCount <= 0) return [];
  const totalSlots = realPlayers.length + byePlayers.length;
  const targetSizes = getBalancedGroupSizes(totalSlots, groupCount);

  // Spread BYEs evenly across groups (first groups receive the extra BYE if uneven: e.g. 2, 1, 1, 1)
  const groupByes: TBye[][] = Array.from({ length: groupCount }, () => []);
  for (let i = 0; i < byePlayers.length; i++) {
    const groupIdx = i % groupCount;
    if (groupByes[groupIdx].length < targetSizes[groupIdx]) {
      groupByes[groupIdx].push(byePlayers[i]);
    } else {
      const fallbackIdx = targetSizes.findIndex((size, idx) => groupByes[idx].length < size);
      if (fallbackIdx >= 0) groupByes[fallbackIdx].push(byePlayers[i]);
    }
  }

  const groups: Array<Array<TReal | TBye>> = Array.from({ length: groupCount }, () => []);
  let realCursor = 0;
  for (let g = 0; g < groupCount; g++) {
    const realSlotsForGroup = Math.max(0, targetSizes[g] - groupByes[g].length);
    for (let s = 0; s < realSlotsForGroup && realCursor < realPlayers.length; s++) {
      groups[g].push(realPlayers[realCursor++]);
    }
    groups[g].push(...groupByes[g]);
  }

  // Safety fallback if any real players remain
  while (realCursor < realPlayers.length) {
    let minIdx = 0;
    for (let g = 1; g < groupCount; g++) {
      if (groups[g].length < groups[minIdx].length) minIdx = g;
    }
    groups[minIdx].push(realPlayers[realCursor++]);
  }

  return groups;
}

/**
 * Formats a concise human-readable group size summary, e.g.:
 * - [6, 6, 6, 6] -> "4 groups of 6 players"
 * - [6, 5, 5, 5] -> "1 group of 6, 3 groups of 5"
 */
export function formatGroupSizeSummary(totalSlots: number, groupCount: number): string {
  const sizes = getBalancedGroupSizes(totalSlots, groupCount).filter(s => s > 0);
  if (sizes.length === 0) return "";
  const allEqual = sizes.every(s => s === sizes[0]);
  if (allEqual) {
    return `${sizes.length} ${sizes.length === 1 ? "group" : "groups"} of ${sizes[0]} ${sizes[0] === 1 ? "position" : "positions"}`;
  }
  const counts = new Map<number, number>();
  for (const s of sizes) counts.set(s, (counts.get(s) || 0) + 1);
  return Array.from(counts.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([size, count]) => `${count} ${count === 1 ? "group" : "groups"} of ${size}`)
    .join(", ");
}

/**
 * Resolves the configured tournament capacity from settings, falling back to
 * existing player count for historical tournaments without targetCapacity.
 */
export function getEffectiveTournamentCapacity(
  tournament: Pick<Tournament, "settings"> | null | undefined,
  existingPlayersCount: number,
): number {
  const settings = (tournament?.settings && typeof tournament.settings === "object")
    ? (tournament.settings as TournamentSettings)
    : undefined;
  const configured = Number(settings?.targetCapacity);
  if (Number.isInteger(configured) && configured >= MIN_TOURNAMENT_CAPACITY) {
    return configured;
  }
  return Math.max(existingPlayersCount, MIN_TOURNAMENT_CAPACITY);
}

/**
 * Validates whether actual registered attendance meets minimum requirements to start.
 */
export function validateAttendanceForStart(
  type: string,
  settings: TournamentSettings | undefined,
  realPlayerCount: number,
  targetCapacity: number,
): { ok: true; byeCount: number } | { ok: false; message: string } {
  if (!Number.isInteger(realPlayerCount) || realPlayerCount < 2) {
    return { ok: false, message: "At least 2 registered players are required to start a tournament." };
  }
  if (realPlayerCount > targetCapacity) {
    return {
      ok: false,
      message: `Registered players (${realPlayerCount}) exceed configured tournament capacity (${targetCapacity}). Increase capacity or remove players before starting.`,
    };
  }
  if (type === "MULTI_STAGE" || type === "ROUND_ROBIN") {
    const groupCount = Number(settings?.groupCount || 1);
    if (groupCount > 1 && realPlayerCount < groupCount) {
      return {
        ok: false,
        message: `At least ${groupCount} registered players (one per group) are required to start a ${groupCount}-group tournament.`,
      };
    }
  }
  return { ok: true, byeCount: Math.max(0, targetCapacity - realPlayerCount) };
}
