import {
  MAX_TOURNAMENT_CAPACITY,
  MIN_TOURNAMENT_CAPACITY,
  getBalancedGroupSizes,
} from "./bye-utils";
import { getMainKnockoutQualifierCount } from "./main-knockout-eligibility";
import type { Match, Tournament, TournamentSettings } from "./schema";
import { isThirdFourthPlaceEligible } from "./third-fourth-place-bracket";

export const SUPPORTED_TOURNAMENT_TYPES = [
  "ROUND_ROBIN",
  "KNOCKOUT",
  "DOUBLE_ELIMINATION",
  "MULTI_STAGE",
] as const;

export type SupportedTournamentType = (typeof SUPPORTED_TOURNAMENT_TYPES)[number];

export type ReusableTournamentConfig = {
  sourceTournamentId: number;
  sourceTournamentName: string;
  type: SupportedTournamentType;
  leagueId: number | null;
  settings: TournamentSettings;
};

const GROUP_BEST_OF_VALUES = [1, 3, 5, 7, 9, 11];
const KNOCKOUT_BEST_OF_VALUES = [1, 3, 5, 7, 9, 11, 21];

export function isSupportedTournamentType(value: unknown): value is SupportedTournamentType {
  return typeof value === "string" && (SUPPORTED_TOURNAMENT_TYPES as readonly string[]).includes(value);
}

/**
 * Determines whether a tournament has actually started play.
 * Newly created tournaments are marked IN_PROGRESS immediately in TKO and may
 * contain auto-completed bye matches (one player null, 0-0 score), so a
 * tournament is considered "begun" only once a real match is in progress,
 * completed with both players, or has recorded legs, or the tournament itself
 * is COMPLETED.
 */
export function hasTournamentBegun(
  tournament: Pick<Tournament, "status">,
  tournamentMatches: Array<Pick<Match, "status" | "playerAId" | "playerBId" | "scoreA" | "scoreB" | "winnerId">>,
  byePlayerIds?: ReadonlySet<number>,
): boolean {
  if (tournament.status === "COMPLETED") return true;
  if (tournament.status === "NOT_STARTED") return false;
  return tournamentMatches.some((match) => {
    const involvesByePlayer = Boolean(
      byePlayerIds &&
      ((match.playerAId != null && byePlayerIds.has(match.playerAId)) ||
        (match.playerBId != null && byePlayerIds.has(match.playerBId))),
    );
    if (involvesByePlayer) return false;
    const isSinglePlayerBye =
      match.status === "COMPLETED" &&
      Boolean(match.playerAId) !== Boolean(match.playerBId);
    if (isSinglePlayerBye) return false;
    const isDoubleVacantBye =
      match.status === "COMPLETED" &&
      match.playerAId == null &&
      match.playerBId == null &&
      match.winnerId == null;
    if (isDoubleVacantBye) return false;
    if (match.status === "IN_PROGRESS") return true;
    if ((match.scoreA ?? 0) > 0 || (match.scoreB ?? 0) > 0) return true;
    if (match.status === "COMPLETED" && match.playerAId != null && match.playerBId != null) {
      return true;
    }
    return false;
  });
}

function clampBestOf(value: unknown, allowed: number[], fallback: number): number {
  const num = Number(value);
  return Number.isInteger(num) && allowed.includes(num) ? num : fallback;
}

function toIntInRange(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  return Number.isInteger(num) && num >= min && num <= max ? num : fallback;
}

/**
 * Extracts ONLY reusable configuration settings from an existing tournament,
 * applying safe defaults for older tournaments and stripping any runtime,
 * player, share, board-session, or historical points metadata.
 */
export function extractReusableTournamentConfig(
  tournament: Pick<Tournament, "id" | "name" | "type" | "settings">,
  availableLeagueId: number | null,
  fallbackCapacity?: number,
): ReusableTournamentConfig {
  const type: SupportedTournamentType = isSupportedTournamentType(tournament.type)
    ? tournament.type
    : "ROUND_ROBIN";
  const raw = ((tournament.settings && typeof tournament.settings === "object")
    ? tournament.settings
    : {}) as TournamentSettings;

  const hasGroups = type === "ROUND_ROBIN" || type === "MULTI_STAGE";
  const hasKnockout = type === "KNOCKOUT" || type === "DOUBLE_ELIMINATION" || type === "MULTI_STAGE";

  const derivedCapacity = raw.targetCapacity !== undefined
    ? toIntInRange(raw.targetCapacity, MIN_TOURNAMENT_CAPACITY, MAX_TOURNAMENT_CAPACITY, 8)
    : fallbackCapacity !== undefined && fallbackCapacity >= MIN_TOURNAMENT_CAPACITY
      ? toIntInRange(fallbackCapacity, MIN_TOURNAMENT_CAPACITY, MAX_TOURNAMENT_CAPACITY, 8)
      : undefined;

  const groupCount = hasGroups
    ? toIntInRange(raw.groupCount, 1, 8, type === "MULTI_STAGE" ? 4 : 1)
    : undefined;

  const groupScheduleMode: "standard" | "board_rotation" | undefined =
    hasGroups && groupCount !== undefined && groupCount >= (type === "MULTI_STAGE" ? 2 : 4)
      ? raw.groupScheduleMode === "board_rotation"
        ? "board_rotation"
        : "standard"
      : undefined;

  const numberOfBoards =
    groupScheduleMode === "board_rotation"
      ? toIntInRange(raw.numberOfBoards, 1, 8, 2)
      : undefined;

  const enableThirdAndFourthPlaceBracket =
    type === "MULTI_STAGE" && raw.enableThirdAndFourthPlaceBracket === true
      ? true
      : undefined;

  const enableThirdPlaceBracket =
    type === "MULTI_STAGE" && !enableThirdAndFourthPlaceBracket && raw.enableThirdPlaceBracket === true
      ? true
      : undefined;

  const enableBronzeMedalMatch =
    (type === "KNOCKOUT" || type === "MULTI_STAGE") && raw.enableBronzeMedalMatch === true
      ? true
      : undefined;

  const settings: TournamentSettings = {};
  if (derivedCapacity !== undefined) {
    settings.targetCapacity = derivedCapacity;
  }
  if (raw.randomizeSeeds !== undefined) {
    settings.randomizeSeeds = Boolean(raw.randomizeSeeds);
  }

  if (hasGroups) {
    settings.groupCount = groupCount;
    settings.groupBestOf = clampBestOf(raw.groupBestOf, GROUP_BEST_OF_VALUES, 3);
    settings.promotedPerGroup = type === "MULTI_STAGE"
      ? toIntInRange(raw.promotedPerGroup, 1, 4, 2)
      : undefined;
    settings.pointsForWin = toIntInRange(raw.pointsForWin, 0, 10, 2);
    settings.pointsForLoss = toIntInRange(raw.pointsForLoss, 0, 10, 0);
    if (groupScheduleMode) settings.groupScheduleMode = groupScheduleMode;
    if (numberOfBoards !== undefined) settings.numberOfBoards = numberOfBoards;
  }

  if (hasKnockout) {
    if (type === "KNOCKOUT" || type === "DOUBLE_ELIMINATION") {
      settings.knockoutBestOf = clampBestOf(raw.knockoutBestOf, KNOCKOUT_BEST_OF_VALUES, 5);
    }
    if (type === "KNOCKOUT" || type === "MULTI_STAGE") {
      const kbr = raw.knockoutBestOfByRound || {};
      settings.knockoutBestOfByRound = {
        lastSixteen: clampBestOf(kbr.lastSixteen, KNOCKOUT_BEST_OF_VALUES, 5),
        quarterFinal: clampBestOf(kbr.quarterFinal, KNOCKOUT_BEST_OF_VALUES, 5),
        semiFinal: clampBestOf(kbr.semiFinal, KNOCKOUT_BEST_OF_VALUES, 7),
        final: clampBestOf(kbr.final, KNOCKOUT_BEST_OF_VALUES, 9),
      };
      settings.seeded = raw.seeded !== undefined ? Boolean(raw.seeded) : true;
    } else if (type === "DOUBLE_ELIMINATION") {
      const kbr = raw.knockoutBestOfByRound || {};
      settings.knockoutBestOfByRound = {
        quarterFinal: clampBestOf(kbr.quarterFinal, KNOCKOUT_BEST_OF_VALUES, 5),
        semiFinal: clampBestOf(kbr.semiFinal, KNOCKOUT_BEST_OF_VALUES, 7),
        final: clampBestOf(kbr.final, KNOCKOUT_BEST_OF_VALUES, 9),
      };
    }
  }

  if (type === "KNOCKOUT") {
    settings.numBoards = toIntInRange(raw.numBoards, 1, 8, 1);
    settings.useSets = Boolean(raw.useSets);
  }

  if (enableThirdPlaceBracket) {
    settings.enableThirdPlaceBracket = true;
    const tp = raw.thirdPlaceBestOfByRound || {};
    settings.thirdPlaceBestOfByRound = {
      quarterFinal: clampBestOf(tp.quarterFinal, GROUP_BEST_OF_VALUES, 3),
      semiFinal: clampBestOf(tp.semiFinal, GROUP_BEST_OF_VALUES, 5),
      final: clampBestOf(tp.final, GROUP_BEST_OF_VALUES, 7),
    };
  }

  if (enableThirdAndFourthPlaceBracket) {
    settings.enableThirdAndFourthPlaceBracket = true;
    const t34 = raw.thirdAndFourthPlaceBestOfByRound || {};
    settings.thirdAndFourthPlaceBestOfByRound = {
      lastSixteen: clampBestOf(t34.lastSixteen, GROUP_BEST_OF_VALUES, 5),
      quarterFinal: clampBestOf(t34.quarterFinal, GROUP_BEST_OF_VALUES, 5),
      semiFinal: clampBestOf(t34.semiFinal, GROUP_BEST_OF_VALUES, 5),
      final: clampBestOf(t34.final, GROUP_BEST_OF_VALUES, 7),
    };
  }

  if (enableBronzeMedalMatch) {
    settings.enableBronzeMedalMatch = true;
    settings.bronzeMedalBestOf = clampBestOf(raw.bronzeMedalBestOf, KNOCKOUT_BEST_OF_VALUES, 7);
  }

  return {
    sourceTournamentId: tournament.id,
    sourceTournamentName: tournament.name,
    type,
    leagueId: availableLeagueId,
    settings,
  };
}

export function validateAndNormalizeTournamentConfig(
  type: string,
  rawSettings: TournamentSettings | undefined,
  playerCount: number,
): { ok: true; settings: TournamentSettings } | { ok: false; message: string } {
  if (!isSupportedTournamentType(type)) {
    return { ok: false, message: "Unsupported tournament format." };
  }

  const inputSettings = (rawSettings && typeof rawSettings === "object") ? rawSettings : {};
  const hasExplicitCapacity = inputSettings.targetCapacity !== undefined && inputSettings.targetCapacity !== null;
  const effectiveCapacity = hasExplicitCapacity
    ? Number(inputSettings.targetCapacity)
    : playerCount;

  if (
    !Number.isInteger(effectiveCapacity) ||
    effectiveCapacity < MIN_TOURNAMENT_CAPACITY ||
    effectiveCapacity > MAX_TOURNAMENT_CAPACITY
  ) {
    return {
      ok: false,
      message: `Number of players must be between ${MIN_TOURNAMENT_CAPACITY} and ${MAX_TOURNAMENT_CAPACITY}.`,
    };
  }
  if (playerCount > effectiveCapacity) {
    return {
      ok: false,
      message: `Configured capacity (${effectiveCapacity}) cannot be less than the number of registered players (${playerCount}).`,
    };
  }

  if (type === "ROUND_ROBIN" || type === "MULTI_STAGE") {
    const groupCount = Number(inputSettings.groupCount || 1);
    if (!Number.isInteger(groupCount) || groupCount < 1 || groupCount > 8) {
      return { ok: false, message: "Number of groups must be between 1 and 8." };
    }
    if (effectiveCapacity < groupCount) {
      return {
        ok: false,
        message: `At least ${groupCount} player positions are required for ${groupCount} groups.`,
      };
    }
  }

  if (type === "MULTI_STAGE" && inputSettings.enableThirdPlaceBracket) {
    const groupCount = Number(inputSettings.groupCount || 0);
    if (!Number.isInteger(groupCount) || groupCount < 2) {
      return { ok: false, message: "The 3rd-place consolation bracket requires at least two groups." };
    }
    const everyGroupHasThirdPlaceCandidate = getBalancedGroupSizes(
      effectiveCapacity,
      groupCount,
    ).every(count => count >= 3);
    if (!everyGroupHasThirdPlaceCandidate) {
      return { ok: false, message: "Each group needs at least three players for the 3rd-place consolation bracket." };
    }
  }

  if (inputSettings.enableThirdPlaceBracket && inputSettings.enableThirdAndFourthPlaceBracket) {
    return { ok: false, message: "Only one consolation bracket can be enabled for a tournament." };
  }

  if (inputSettings.enableThirdAndFourthPlaceBracket) {
    const groupCount = Number(inputSettings.groupCount || 0);
    if (!isThirdFourthPlaceEligible(
      type,
      effectiveCapacity,
      groupCount,
      Number(inputSettings.promotedPerGroup ?? 2),
    )) {
      return {
        ok: false,
        message: "The 3rd & 4th place bracket requires 2–8 groups with at least four players in every group and the top two players qualifying for the main knockout.",
      };
    }
    const thirdFourthBestOf = inputSettings.thirdAndFourthPlaceBestOfByRound;
    if (thirdFourthBestOf && Object.values(thirdFourthBestOf).some(
      value => value !== undefined && !GROUP_BEST_OF_VALUES.includes(value),
    )) {
      return { ok: false, message: "3rd & 4th place match lengths must use a supported Best of value." };
    }
  }

  if (inputSettings.enableBronzeMedalMatch) {
    const groupCount = Number(inputSettings.groupCount || 0);
    const promotedPerGroup = Number(inputSettings.promotedPerGroup || 2);
    const knockoutPlayers = getMainKnockoutQualifierCount(
      type,
      effectiveCapacity,
      groupCount,
      promotedPerGroup,
    );
    if (
      knockoutPlayers < 4 ||
      (inputSettings.bronzeMedalBestOf !== undefined &&
        !KNOCKOUT_BEST_OF_VALUES.includes(inputSettings.bronzeMedalBestOf))
    ) {
      return { ok: false, message: "The Bronze Medal Match requires a main knockout with two semifinals." };
    }
  }

  const usesConsolationBracket = !!(
    inputSettings.enableThirdPlaceBracket ||
    inputSettings.enableThirdAndFourthPlaceBracket
  );
  const persistedSettings: TournamentSettings = {
    ...inputSettings,
    targetCapacity: effectiveCapacity,
  };
  if (usesConsolationBracket) {
    persistedSettings.consolationPointsPolicy = "v2";
  } else {
    delete persistedSettings.consolationPointsPolicy;
  }

  return { ok: true, settings: persistedSettings };
}
