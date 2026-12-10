import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import { api } from "@shared/routes";
import { z } from "zod";
import passport from "passport";
import { Strategy as LocalStrategy } from "passport-local";
import session from "express-session";
import { scrypt, randomBytes, timingSafeEqual } from "crypto";
import { promisify } from "util";
import { generateMatches, regenerateGroupMatchesFromMemberships } from "./match-generator";
import type { TournamentSettings } from "@shared/schema";
import { emitMatchUpdate, emitTournamentUpdate, emitBoardMatchUpdate, emitLegScoring, clearLiveScoringCache, clearLiveScoringForTournament, liveScoringCache } from "./socket";
import rateLimit from "express-rate-limit";
import {
  getThirdPlaceBoardNumber,
  getThirdPlaceByeProgressionUpdates,
  getThirdPlaceProgressionUpdate,
  getThirdPlaceQualifierIds,
  getThirdPlaceSeedUpdates,
  getFourthPlaceQualifierIds,
  getGroupPlacementIds,
  getThirdFourthPlaceBoard,
  getThirdFourthPlaceByeProgressionUpdates,
  getThirdFourthPlaceProgressionUpdate,
  getThirdFourthPlaceSeedUpdates,
  getKnockoutProgressionUpdate,
  shouldCompleteTournament,
  usesThirdPlaceBoardSplit,
} from "./third-place-bracket";
import {
  BRONZE_MEDAL_ROUND_KEY,
  getBronzeMedalMatchUpdate,
  isBronzeMedalMatch,
  isMainFinalBlockedByBronze,
} from "./bronze-medal-match";
import {
  getDefaultMatchBoardNumber,
  getEffectiveMatchBoardNumber,
  getTournamentBoardCount,
  hasIncompleteKnockoutFeeders,
} from "./board-assignment";
import {
  areAllGroupMatchesComplete,
  getGroupStageProgress,
} from "@shared/board-queue";
import { withBoardOperationLocks } from "./board-operation-lock";
import { getTournamentLeaguePoints } from "./league-points";
import { getMainKnockoutQualifierCount } from "@shared/main-knockout-eligibility";
import {
  getEffectiveTournamentCapacity,
  isByePlayer,
  validateAttendanceForStart,
} from "@shared/bye-utils";
import {
  getGroupToKnockoutPairings,
  getThirdFourthPlaceRounds,
  isConsolationRound,
  isThirdFourthPlaceEligible,
  isThirdFourthPlaceRound,
} from "@shared/third-fourth-place-bracket";
import {
  extractReusableTournamentConfig,
  hasTournamentBegun,
  validateAndNormalizeTournamentConfig,
} from "@shared/tournament-config";

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: { message: "Too many attempts. Please try again in 15 minutes." },
  standardHeaders: true,
  legacyHeaders: false,
});

const scryptAsync = promisify(scrypt);

interface PromoteGroupParams {
  tournamentId: number;
  completedGroupId: number;
  currentMatchId: number;
  currentMatchWinnerId: number | null;
  ptsWin: number;
  ptsLoss: number;
  shareToken: string | null;
  settings?: TournamentSettings;
}

async function repairTpBracket(
  tournamentId: number,
  settings: TournamentSettings | undefined
): Promise<boolean> {
  const enableTp = !!settings?.enableThirdPlaceBracket;
  if (!enableTp) return false;
  const ptsWin = (settings as any)?.pointsForWin ?? 2;
  const ptsLoss = (settings as any)?.pointsForLoss ?? 0;

  const allMatches = await storage.getMatchesByTournamentId(tournamentId);
  const groupMatches = allMatches.filter(m => m.stage === 'GROUP');
  const tpMatches = allMatches.filter(m => m.stage === 'KNOCKOUT' && m.roundKey.startsWith('TP_'));

  if (groupMatches.length === 0 || tpMatches.length === 0) return false;
  if (!groupMatches.every(m => m.status === 'COMPLETED')) return false;

  const tpSorted = [...tpMatches].sort((a: any, b: any) => a.order - b.order);
  const tpFirstKey = tpSorted[0]?.roundKey;
  if (!tpFirstKey) return false;
  const tpFirstMatches = tpSorted.filter(m => m.roundKey === tpFirstKey);
  if (!tpFirstMatches.some(m => !m.playerAId || !m.playerBId)) return false;

  const groupsList = await storage.getGroupsByTournamentId(tournamentId);
  const playersList = await storage.getPlayersByTournamentId(tournamentId);
  const memberships = await storage.getGroupMembershipsByTournamentId(tournamentId);
  if (groupsList.length === 0) return false;
  const qualifierIds = getThirdPlaceQualifierIds(
    groupsList,
    memberships,
    playersList,
    groupMatches,
    ptsWin,
    ptsLoss,
  );
  if (qualifierIds.length !== groupsList.length) return false;

  let didRepair = false;
  const seedUpdates = getThirdPlaceSeedUpdates(tpMatches as any, qualifierIds);
  let currentTpMatches = tpMatches.map(match => ({ ...match }));

  for (const seed of seedUpdates) {
    const current = currentTpMatches.find(match => match.id === seed.matchId);
    if (!current) continue;
    const seededPlayerA = seed.updates.playerAId ?? null;
    const seededPlayerB = seed.updates.playerBId ?? null;
    const isBye = seed.updates.status === "COMPLETED";
    const participantsChanged =
      current.playerAId !== seededPlayerA || current.playerBId !== seededPlayerB;
    const byeNeedsCompletion = isBye &&
      (current.status !== "COMPLETED" || current.winnerId !== seed.updates.winnerId);
    if (participantsChanged || byeNeedsCompletion) {
      const updated = await storage.updateMatch(seed.matchId, seed.updates as any);
      currentTpMatches = currentTpMatches.map(match =>
        match.id === updated.id ? { ...match, ...updated } : match,
      );
      didRepair = true;
    }
  }

  const sortedTpMatches = [...currentTpMatches].sort((a, b) => a.order - b.order);
  const roundKeys = Array.from(new Set(sortedTpMatches.map(match => match.roundKey)));
  for (const roundKey of roundKeys) {
    const roundMatches = sortedTpMatches
      .filter(match => match.roundKey === roundKey)
      .sort((a, b) => a.order - b.order);
    for (let i = 0; i < roundMatches.length; i++) {
      const match = roundMatches[i];
      if (match.boardNumber) continue;
      const boardNumber = getThirdPlaceBoardNumber(i, groupsList.length, settings || {});
      const updated = await storage.updateMatch(match.id, { boardNumber } as any);
      currentTpMatches = currentTpMatches.map(current =>
        current.id === updated.id ? { ...current, ...updated } : current,
      );
      didRepair = true;
    }
  }

  const byeUpdates = getThirdPlaceByeProgressionUpdates(
    currentTpMatches as any,
    seedUpdates.map(seed => seed.matchId),
  );
  for (const progression of byeUpdates) {
    const updated = await storage.updateMatch(progression.matchId, progression.updates as any);
    currentTpMatches = currentTpMatches.map(current =>
      current.id === updated.id ? { ...current, ...updated } : current,
    );
    didRepair = true;
  }

  return didRepair;
}

async function repairThirdFourthPlaceBracket(
  tournamentId: number,
  settings: TournamentSettings | undefined,
): Promise<boolean> {
  if (!settings?.enableThirdAndFourthPlaceBracket) return false;
  const [allMatches, groupsList, playersList, memberships] = await Promise.all([
    storage.getMatchesByTournamentId(tournamentId),
    storage.getGroupsByTournamentId(tournamentId),
    storage.getPlayersByTournamentId(tournamentId),
    storage.getGroupMembershipsByTournamentId(tournamentId),
  ]);
  const groupMatches = allMatches.filter(match => match.stage === "GROUP");
  const thirdFourthMatches = allMatches.filter(match =>
    match.stage === "KNOCKOUT" && isThirdFourthPlaceRound(match.roundKey),
  );
  if (
    groupMatches.length === 0 ||
    thirdFourthMatches.length === 0 ||
    groupsList.length < 2
  ) return false;

  const sortedGroups = [...groupsList].sort((a, b) => a.id - b.id);
  const completedGroupFlags = sortedGroups.map(group => {
    const matchesForGroup = groupMatches.filter(match => match.groupId === group.id);
    return matchesForGroup.length > 0 && matchesForGroup.every(match => match.status === "COMPLETED");
  });
  if (!completedGroupFlags.some(Boolean)) return false;

  const pointsForWin = Number(settings.pointsForWin ?? 2);
  const pointsForLoss = Number(settings.pointsForLoss ?? 0);
  const groupStandingsByPlace = [1, 2, 3, 4].map(placement =>
    getGroupPlacementIds(
      sortedGroups,
      memberships,
      playersList,
      groupMatches,
      pointsForWin,
      pointsForLoss,
      placement,
    ),
  );
  const groupStandings = sortedGroups.map((_, groupIndex) =>
    completedGroupFlags[groupIndex]
      ? groupStandingsByPlace.map(placements => placements[groupIndex]).filter((id): id is number => id !== undefined)
      : [],
  );

  const sortedT34 = [...thirdFourthMatches].sort((a, b) => a.order - b.order);
  const firstT34Round = sortedT34[0]?.roundKey;
  const firstT34Matches = sortedT34.filter(match => match.roundKey === firstT34Round);
  if (!firstT34Round || firstT34Matches.length === 0) return false;

  const pairings = getGroupToKnockoutPairings(
    sortedGroups.length,
    firstT34Matches.length,
    settings,
  );
  if (pairings.length === 0) return false;

  let currentMatches = thirdFourthMatches.map(match => ({ ...match }));
  let didRepair = false;
  const seeds = getThirdFourthPlaceSeedUpdates(
    currentMatches as any,
    pairings,
    groupStandings,
  );
  for (const seed of seeds) {
    const current = currentMatches.find(match => match.id === seed.matchId);
    if (!current || current.status === "IN_PROGRESS") continue;
    if (current.status === "COMPLETED" && seed.updates.status !== "COMPLETED") continue;
    const participantsChanged =
      current.playerAId !== (seed.updates.playerAId ?? null) ||
      current.playerBId !== (seed.updates.playerBId ?? null);
    const byeNeedsCompletion = seed.updates.status === "COMPLETED" &&
      (current.status !== "COMPLETED" || current.winnerId !== seed.updates.winnerId);
    const byeHasBoard = seed.updates.status === "COMPLETED" && current.boardNumber != null;
    if (!participantsChanged && !byeNeedsCompletion && !byeHasBoard) continue;
    const updated = await storage.updateMatch(seed.matchId, seed.updates as any);
    currentMatches = currentMatches.map(match =>
      match.id === updated.id ? { ...match, ...updated } : match,
    );
    didRepair = true;
  }

  const byeSeedIds = seeds
    .filter(seed => seed.updates.status === "COMPLETED")
    .map(seed => seed.matchId);
  const byeUpdates = getThirdFourthPlaceByeProgressionUpdates(
    currentMatches as any,
    byeSeedIds,
  );
  for (const progression of byeUpdates) {
    const target = currentMatches.find(match => match.id === progression.matchId);
    if (!target || target.status === "IN_PROGRESS" || target.status === "COMPLETED") continue;
    const updated = await storage.updateMatch(progression.matchId, progression.updates as any);
    currentMatches = currentMatches.map(match =>
      match.id === updated.id ? { ...match, ...updated } : match,
    );
    didRepair = true;
  }

  const fullMatchList = allMatches.map(match =>
    currentMatches.find(current => current.id === match.id) ?? match,
  );
  for (const match of currentMatches) {
    if (match.boardNumber != null) continue;
    if (match.status === "COMPLETED" && Boolean(match.playerAId) !== Boolean(match.playerBId)) {
      continue;
    }
    const boardNumber = getDefaultMatchBoardNumber(
      match as any,
      fullMatchList as any,
      sortedGroups.length,
      settings,
    );
    if (!boardNumber) continue;
    const updated = await storage.updateMatch(match.id, { boardNumber } as any);
    currentMatches = currentMatches.map(current =>
      current.id === updated.id ? { ...current, ...updated } : current,
    );
    didRepair = true;
  }

  return didRepair;
}

async function promoteGroupToKnockout(params: PromoteGroupParams) {
  const { tournamentId, completedGroupId, currentMatchId, currentMatchWinnerId, ptsWin, ptsLoss, shareToken, settings } = params;
  const enableTp = !!settings?.enableThirdPlaceBracket;
  const enableT34 = !!settings?.enableThirdAndFourthPlaceBracket;
  const nbBoards = settings?.numberOfBoards || 0;

  const allMatches = await storage.getMatchesByTournamentId(tournamentId);
  const groupMatches = allMatches.filter(m => m.stage === 'GROUP');
  const knockoutMatches = allMatches.filter(m => m.stage === 'KNOCKOUT');
  const mainKoMatches = knockoutMatches.filter(m =>
    !isConsolationRound(m.roundKey) && m.roundKey !== BRONZE_MEDAL_ROUND_KEY,
  );
  const tpKoMatches = knockoutMatches.filter(m => m.roundKey.startsWith('TP_'));
  const t34KoMatches = knockoutMatches.filter(m => isThirdFourthPlaceRound(m.roundKey));
  if (mainKoMatches.length === 0) return;

  const groupsList = await storage.getGroupsByTournamentId(tournamentId);
  const playersList = await storage.getPlayersByTournamentId(tournamentId);
  const memberships = await storage.getGroupMembershipsByTournamentId(tournamentId);
  if (groupsList.length === 0) return;

  const mainSorted = [...mainKoMatches].sort((a: any, b: any) => a.order - b.order);
  const mainRoundKeys: string[] = [];
  for (const m of mainSorted) {
    if (!mainRoundKeys.includes(m.roundKey)) mainRoundKeys.push(m.roundKey);
  }
  const firstRoundKey = mainRoundKeys[0];
  const firstRoundMatches = mainSorted.filter(m => m.roundKey === firstRoundKey);
  const t34FirstRoundKey = getThirdFourthPlaceRounds(groupsList.length * 2)[0]?.roundKey;
  const t34FirstRoundMatches = t34KoMatches
    .filter(match => match.roundKey === t34FirstRoundKey)
    .sort((a, b) => a.order - b.order);

  const calcGroupStandings = (groupId: number) => {
    const memberPlayerIds = memberships.filter(gm => gm.groupId === groupId).map(gm => gm.playerId);
    const groupPlayers = playersList.filter(p => memberPlayerIds.includes(p.id) && !isByePlayer(p));
    const gMatches = groupMatches.filter(m => m.groupId === groupId);
    const completedGMatches = gMatches.filter(m =>
      (m.status === 'COMPLETED' || m.id === currentMatchId) &&
      !(m.winnerId === null && m.id !== currentMatchId && (m.scoreA || 0) === 0 && (m.scoreB || 0) === 0),
    );

    const stats = groupPlayers.map(player => {
      const playerMs = completedGMatches.filter(m => m.playerAId === player.id || m.playerBId === player.id);
      let played = 0, won = 0, lost = 0, legsFor = 0, legsAgainst = 0;
      playerMs.forEach(m => {
        played++;
        const isA = m.playerAId === player.id;
        const myScore = isA ? (m.scoreA || 0) : (m.scoreB || 0);
        const oppScore = isA ? (m.scoreB || 0) : (m.scoreA || 0);
        legsFor += myScore;
        legsAgainst += oppScore;
        const mWinnerId = m.id === currentMatchId ? currentMatchWinnerId : m.winnerId;
        if (mWinnerId === player.id) won++;
        else lost++;
      });
      return { id: player.id, played, pts: (won * ptsWin) + (lost * ptsLoss), legsFor, legsAgainst, diff: legsFor - legsAgainst };
    });

    stats.sort((a, b) => {
      if (b.pts !== a.pts) return b.pts - a.pts;
      if (b.diff !== a.diff) return b.diff - a.diff;
      if (b.legsFor !== a.legsFor) return b.legsFor - a.legsFor;
      return a.id - b.id;
    });

    let i = 0;
    while (i < stats.length) {
      let j = i + 1;
      while (j < stats.length && stats[j].pts === stats[i].pts && stats[j].diff === stats[i].diff && stats[j].legsFor === stats[i].legsFor) {
        j++;
      }
      if (j - i > 1) {
        const tiedGroup = stats.slice(i, j);
        const tiedIds = new Set(tiedGroup.map(p => p.id));
        const h2hMatches = completedGMatches.filter(m =>
          m.playerAId !== null && m.playerBId !== null &&
          tiedIds.has(m.playerAId) && tiedIds.has(m.playerBId)
        );
        const expectedPairings = tiedGroup.length * (tiedGroup.length - 1) / 2;
        const pairingSet = new Set<string>();
        h2hMatches.forEach(m => {
          const pair = [m.playerAId!, m.playerBId!].sort((a, b) => a - b).join('-');
          pairingSet.add(pair);
        });

        let resolved = false;
        if (pairingSet.size >= expectedPairings) {
          const matchCounts = new Map<number, number>();
          tiedGroup.forEach(p => matchCounts.set(p.id, 0));
          h2hMatches.forEach(m => {
            matchCounts.set(m.playerAId!, (matchCounts.get(m.playerAId!) || 0) + 1);
            matchCounts.set(m.playerBId!, (matchCounts.get(m.playerBId!) || 0) + 1);
          });
          const counts: number[] = [];
          matchCounts.forEach(v => counts.push(v));
          if (counts.every(c => c === counts[0])) {
            const h2hStats = tiedGroup.map(player => {
              const playerH2H = h2hMatches.filter(m => m.playerAId === player.id || m.playerBId === player.id);
              let hWon = 0, hFor = 0, hAgainst = 0;
              playerH2H.forEach(m => {
                const isA = m.playerAId === player.id;
                const myScore = isA ? (m.scoreA || 0) : (m.scoreB || 0);
                const oppScore = isA ? (m.scoreB || 0) : (m.scoreA || 0);
                hFor += myScore;
                hAgainst += oppScore;
                const mWinnerId = m.id === currentMatchId ? currentMatchWinnerId : m.winnerId;
                if (mWinnerId === player.id) hWon++;
              });
              return { id: player.id, pts: hWon * ptsWin, diff: hFor - hAgainst, legsFor: hFor, played: player.played };
            });
            h2hStats.sort((a, b) => {
              if (b.pts !== a.pts) return b.pts - a.pts;
              if (b.diff !== a.diff) return b.diff - a.diff;
              if (b.legsFor !== a.legsFor) return b.legsFor - a.legsFor;
              if (a.played !== b.played) return a.played - b.played;
              return a.id - b.id;
            });
            const reordered = h2hStats.map(h => tiedGroup.find(p => p.id === h.id)!);
            for (let k = 0; k < reordered.length; k++) {
              stats[i + k] = reordered[k];
            }
            resolved = true;
          }
        }
        if (!resolved) {
          const fallback = tiedGroup.sort((a, b) => {
            if (a.played !== b.played) return a.played - b.played;
            return a.id - b.id;
          });
          for (let k = 0; k < fallback.length; k++) {
            stats[i + k] = fallback[k];
          }
        }
      }
      i = j;
    }

    return stats;
  };

  const completedGroupIdx = groupsList.findIndex(g => g.id === completedGroupId);
  if (completedGroupIdx < 0) return;

  const isGroupFullyComplete = (groupId: number): boolean => {
    const gMatches = groupMatches.filter(m => m.groupId === groupId);
    return gMatches.length > 0 && gMatches.every(m =>
      m.status === 'COMPLETED' || (m.id === currentMatchId && currentMatchWinnerId != null)
    );
  };

  const groupCount = groupsList.length;
  const hasValidBoardRotation =
    settings?.groupScheduleMode === 'board_rotation' &&
    nbBoards > 0 &&
    groupCount === nbBoards * 2;
  const splitThirdPlaceBoards = enableTp &&
    usesThirdPlaceBoardSplit(groupCount, settings || {});
  const activePairings = getGroupToKnockoutPairings(
    groupCount,
    firstRoundMatches.length,
    settings,
  );

  const groupComplete = isGroupFullyComplete(completedGroupId);

  if (!groupComplete) {
    const updatedQFIds: number[] = [];
    for (let i = 0; i < firstRoundMatches.length && i < activePairings.length; i++) {
      const pairing = activePairings[i];
      const km = firstRoundMatches[i];
      if (km.status !== 'PENDING') continue;
      const clearUpdates: any = {};
      let needsClear = false;
      if (pairing.aGroupIdx === completedGroupIdx && km.playerAId !== null) {
        clearUpdates.playerAId = null;
        needsClear = true;
      }
      if (pairing.bGroupIdx === completedGroupIdx && km.playerBId !== null) {
        clearUpdates.playerBId = null;
        needsClear = true;
      }
      if (needsClear) {
        clearUpdates.boardNumber = null;
        await storage.updateMatch(km.id, clearUpdates);
        updatedQFIds.push(km.id);
      }
    }
    if (enableT34 && t34FirstRoundMatches.length > 0) {
      for (let i = 0; i < t34FirstRoundMatches.length && i < activePairings.length; i++) {
        const pairing = activePairings[i];
        const km = t34FirstRoundMatches[i];
        if (km.status === 'IN_PROGRESS') continue;
        const clearUpdates: any = {};
        let needsClear = false;
        if (pairing.aGroupIdx === completedGroupIdx && km.playerAId !== null) {
          clearUpdates.playerAId = null;
          needsClear = true;
        }
        if (pairing.bGroupIdx === completedGroupIdx && km.playerBId !== null) {
          clearUpdates.playerBId = null;
          needsClear = true;
        }
        if (needsClear) {
          clearUpdates.winnerId = null;
          clearUpdates.status = 'PENDING';
          clearUpdates.scoreA = 0;
          clearUpdates.scoreB = 0;
          await storage.updateMatch(km.id, clearUpdates);
          updatedQFIds.push(km.id);
        }
      }
    }
    if (updatedQFIds.length > 0) {
      try {
        const updatedKnockouts = await storage.getMatchesByTournamentId(tournamentId);
        const koMatches = updatedKnockouts.filter(m => m.stage === 'KNOCKOUT');
        const boardsToNotify = new Set<number>();
        for (const km of koMatches) {
          emitMatchUpdate(tournamentId, shareToken, km);
          if ((km as any).boardNumber) {
            boardsToNotify.add((km as any).boardNumber);
          }
        }
        Array.from(boardsToNotify).forEach(bn => {
          emitBoardMatchUpdate(tournamentId, bn, { type: 'knockout_update' });
        });
      } catch {}
    }
    return;
  }

  const standings = calcGroupStandings(completedGroupId);
  if (standings.length < 2) return;

  const allGroupsDone = groupsList.every(g => isGroupFullyComplete(g.id));
  const updatedQFIds: number[] = [];

  for (let i = 0; i < firstRoundMatches.length && i < activePairings.length; i++) {
    const pairing = activePairings[i];
    const updates: any = {};
    let needsUpdate = false;

    if (pairing.aGroupIdx === completedGroupIdx) {
      const playerId = standings[pairing.aPos]?.id;
      if (playerId) { updates.playerAId = playerId; needsUpdate = true; }
    }
    if (pairing.bGroupIdx === completedGroupIdx) {
      const playerId = standings[pairing.bPos]?.id;
      if (playerId) { updates.playerBId = playerId; needsUpdate = true; }
    }

    if (needsUpdate) {
      const existingMatch = firstRoundMatches[i];
      const finalPlayerAId = updates.playerAId ?? existingMatch.playerAId;
      const finalPlayerBId = updates.playerBId ?? existingMatch.playerBId;
      if (finalPlayerAId && finalPlayerBId && !(existingMatch as any).boardNumber) {
        if (enableT34) {
          updates.boardNumber = getThirdFourthPlaceBoard(
            i,
            false,
            groupCount,
            settings || {},
          );
        } else if (allGroupsDone) {
          if (enableTp && hasValidBoardRotation) {
            if (splitThirdPlaceBoards) {
              const halfBoards = nbBoards / 2;
              updates.boardNumber = i < nbBoards
                ? i + 1
                : ((i - nbBoards) % halfBoards) + 1;
            } else {
              updates.boardNumber = (i % nbBoards) + 1;
            }
          } else {
            updates.boardNumber = i + 1;
          }
        }
      }
      if (allGroupsDone && Boolean(finalPlayerAId) !== Boolean(finalPlayerBId)) {
        updates.scoreA = finalPlayerAId ? 1 : 0;
        updates.scoreB = finalPlayerBId ? 1 : 0;
        updates.bestOf = 1;
        updates.winnerId = finalPlayerAId || finalPlayerBId;
        updates.status = 'COMPLETED';
      }
      await storage.updateMatch(firstRoundMatches[i].id, updates);
      updatedQFIds.push(firstRoundMatches[i].id);
    }
  }

  if (enableT34 && t34FirstRoundMatches.length > 0) {
    const settledStandings = groupsList.map(group =>
      isGroupFullyComplete(group.id)
        ? calcGroupStandings(group.id).map(player => player.id)
        : [],
    );
    const t34SeedUpdates = getThirdFourthPlaceSeedUpdates(
      t34KoMatches as any,
      activePairings,
      settledStandings,
    );
    for (const seed of t34SeedUpdates) {
      const current = t34FirstRoundMatches.find(match => match.id === seed.matchId);
      if (!current || current.status === "IN_PROGRESS") continue;
      if (current.status === "COMPLETED" && seed.updates.status !== "COMPLETED") continue;
      const isBye = seed.updates.status === "COMPLETED";
      const participantChanged =
        current.playerAId !== (seed.updates.playerAId ?? null) ||
        current.playerBId !== (seed.updates.playerBId ?? null);
      const byeNeedsRepair = isBye &&
        (current.status !== "COMPLETED" ||
          current.winnerId !== seed.updates.winnerId ||
          current.boardNumber !== null);
      if (!participantChanged && !byeNeedsRepair) continue;
      const updated = await storage.updateMatch(seed.matchId, seed.updates as any);
      const index = t34FirstRoundMatches.findIndex(match => match.id === updated.id);
      if (index >= 0) t34FirstRoundMatches[index] = updated;
      const allIndex = t34KoMatches.findIndex(match => match.id === updated.id);
      if (allIndex >= 0) t34KoMatches[allIndex] = updated;
      updatedQFIds.push(seed.matchId);
    }
    const byeSeedIds = t34SeedUpdates
      .filter(seed => seed.updates.status === "COMPLETED")
      .map(seed => seed.matchId);
    if (byeSeedIds.length > 0) {
      const byeProgressions = getThirdFourthPlaceByeProgressionUpdates(
        t34KoMatches as any,
        byeSeedIds,
      );
      for (const progression of byeProgressions) {
        const target = t34KoMatches.find(match => match.id === progression.matchId);
        if (!target || target.status === "IN_PROGRESS" || target.status === "COMPLETED") continue;
        const updated = await storage.updateMatch(progression.matchId, progression.updates as any);
        const allIndex = t34KoMatches.findIndex(match => match.id === updated.id);
        if (allIndex >= 0) t34KoMatches[allIndex] = updated;
        updatedQFIds.push(updated.id);
      }
    }
  }

  // 3rd-place bracket: delegate to standalone helper to fill all TP_QF slots
  if (enableTp && tpKoMatches.length > 0 && allGroupsDone) {
    await repairTpBracket(tournamentId, settings);
  }
  if (enableT34 && t34KoMatches.length > 0 && allGroupsDone) {
    await repairThirdFourthPlaceBracket(tournamentId, settings);
  }

  if (allGroupsDone) {
    let refreshed = await storage.getMatchesByTournamentId(tournamentId);
    const pendingMainByes = refreshed.filter(m =>
      m.stage === 'KNOCKOUT' &&
      m.roundKey === firstRoundKey &&
      m.status === 'PENDING' &&
      Boolean(m.playerAId) !== Boolean(m.playerBId),
    );
    for (const byeMatch of pendingMainByes) {
      const winnerId = byeMatch.playerAId || byeMatch.playerBId;
      if (!winnerId) continue;
      const updated = await storage.updateMatch(byeMatch.id, {
        scoreA: byeMatch.playerAId ? 1 : 0,
        scoreB: byeMatch.playerBId ? 1 : 0,
        bestOf: 1,
        winnerId,
        status: 'COMPLETED',
      } as any);
      refreshed = refreshed.map(match =>
        match.id === updated.id ? { ...match, ...updated } : match,
      );
    }
    const refreshedFirst = refreshed
      .filter(m => m.stage === 'KNOCKOUT' && m.roundKey === firstRoundKey)
      .sort((a: any, b: any) => a.order - b.order);
    for (let i = 0; i < refreshedFirst.length; i++) {
      const m = refreshedFirst[i];
      if (m.status === 'PENDING' && m.playerAId && m.playerBId && !(m as any).boardNumber) {
        let assignedBoard: number;
        if (enableT34) {
          assignedBoard = getThirdFourthPlaceBoard(
            i,
            false,
            groupCount,
            settings || {},
          );
        } else if (enableTp && hasValidBoardRotation) {
          if (splitThirdPlaceBoards) {
            const halfBoards = nbBoards / 2;
            assignedBoard = i < nbBoards ? i + 1 : ((i - nbBoards) % halfBoards) + 1;
          } else {
            assignedBoard = (i % nbBoards) + 1;
          }
        } else {
          assignedBoard = i + 1;
        }
        await storage.updateMatch(m.id, { boardNumber: assignedBoard } as any);
        if (!updatedQFIds.includes(m.id)) updatedQFIds.push(m.id);
      }
    }

    let refreshedKnockouts = refreshed
      .filter(m =>
        m.stage === 'KNOCKOUT' &&
        !isConsolationRound(m.roundKey) &&
        m.roundKey !== BRONZE_MEDAL_ROUND_KEY,
      )
      .sort((a: any, b: any) => a.order - b.order);
    const refreshedMainFirst = refreshedKnockouts.filter(m => m.roundKey === firstRoundKey);
    for (const byeMatch of refreshedMainFirst) {
      if (!byeMatch.winnerId || Boolean(byeMatch.playerAId) === Boolean(byeMatch.playerBId)) continue;
      const progression = getKnockoutProgressionUpdate(
        refreshedKnockouts as any,
        byeMatch.id,
        byeMatch.winnerId,
        false,
      );
      if (!progression) continue;
      const updated = await storage.updateMatch(progression.matchId, progression.updates as any);
      refreshedKnockouts = refreshedKnockouts.map(match =>
        match.id === updated.id ? { ...match, ...updated } : match,
      );
    }
  }

  if (completedGroupIdx < firstRoundMatches.length) {
    const lastPlacePlayerId = standings[standings.length - 1].id;
    const lastPlacePlayer = playersList.find(p => p.id === lastPlacePlayerId);
    if (lastPlacePlayer) {
      await storage.updateMatch(firstRoundMatches[completedGroupIdx].id, {
        scorerId: lastPlacePlayer.id,
        scorerName: lastPlacePlayer.name,
      } as any);
    }
  }

  const totalBoards = enableTp && hasValidBoardRotation ? nbBoards : groupsList.length;
  const allForBoardSchedule = await storage.getMatchesByTournamentId(tournamentId);
  const scheduledMainMatches = allForBoardSchedule
    .filter(m =>
      m.stage === 'KNOCKOUT' &&
      !isConsolationRound(m.roundKey),
    )
    .sort((a: any, b: any) => a.order - b.order);
  // Promotion/progression excludes BRONZE, but it still needs a scheduled board
  // so tablets can offer it before the already-assigned Main Final.
  for (const km of scheduledMainMatches) {
    if (km.roundKey === firstRoundKey) continue;
    if (km.boardNumber) continue;
    const roundMatches = scheduledMainMatches.filter(m => m.roundKey === km.roundKey);
    const idx = roundMatches.findIndex(m => m.id === km.id);
    const assignedBoard = enableT34
      ? getDefaultMatchBoardNumber(km as any, allForBoardSchedule as any, groupsList.length, settings)
      : (idx % totalBoards) + 1;
    await storage.updateMatch(km.id, { boardNumber: assignedBoard } as any);
  }

  await deduplicateRoundScorers(tournamentId, shareToken);

  try {
    const updatedKnockouts = await storage.getMatchesByTournamentId(tournamentId);
    const koMatches = updatedKnockouts.filter(m => m.stage === 'KNOCKOUT');
    const boardsToNotify = new Set<number>();
    for (const km of koMatches) {
      emitMatchUpdate(tournamentId, shareToken, km);
      if ((km as any).boardNumber) {
        boardsToNotify.add((km as any).boardNumber);
      }
    }
    // Always notify all boards when the entire group stage completes so waiting tablets
    // immediately transition into their unlocked knockout queues without a manual refresh.
    if (allGroupsDone) {
      const boardCount = getTournamentBoardCount(groupsList, settings, updatedKnockouts);
      for (let bn = 1; bn <= boardCount; bn++) {
        boardsToNotify.add(bn);
      }
      emitTournamentUpdate(tournamentId, shareToken);
    }
    Array.from(boardsToNotify).forEach(bn => {
      emitBoardMatchUpdate(tournamentId, bn, { type: 'knockout_update' });
    });
  } catch {}
}

async function pickKnockoutScorer(tournamentId: number, excludePlayerIds: number[], lastScorerMatchId: number | null, targetMatchId?: number): Promise<{ scorerId: number; scorerName: string } | null> {
  try {
    const playersList = await storage.getPlayersByTournamentId(tournamentId);
    const allMatches = await storage.getMatchesByTournamentId(tournamentId);
    const allKnockoutMatches = allMatches.filter(m => m.stage === 'KNOCKOUT');
    const knockoutMatches = allKnockoutMatches.filter(
      m => m.roundKey !== BRONZE_MEDAL_ROUND_KEY,
    );
    const targetMatch = targetMatchId
      ? allKnockoutMatches.find(m => m.id === targetMatchId) || null
      : null;

    const sorted = [...knockoutMatches].sort((a: any, b: any) => a.order - b.order);
    const roundKeys: string[] = [];
    for (const m of sorted) {
      if (!roundKeys.includes(m.roundKey)) roundKeys.push(m.roundKey);
    }

    const promotedIds = new Set<number>();
    for (const km of knockoutMatches) {
      if (km.playerAId) promotedIds.add(km.playerAId);
      if (km.playerBId) promotedIds.add(km.playerBId);
    }

    const sameRoundScorerIds = new Set<number>();
    if (targetMatch) {
      const sameRoundMatches = allKnockoutMatches.filter(m => m.roundKey === targetMatch.roundKey && m.id !== targetMatch.id);
      for (const m of sameRoundMatches) {
        if (m.scorerId) sameRoundScorerIds.add(m.scorerId);
      }
    }

    const isExcluded = (id: number) => excludePlayerIds.includes(id) || sameRoundScorerIds.has(id);

    let candidates: any[] = [];

    if (targetMatch) {
      const targetRoundIdx = roundKeys.indexOf(targetMatch.roundKey);

      if (targetRoundIdx === 0) {
        candidates = playersList.filter(p => !promotedIds.has(p.id) && !isExcluded(p.id));
      } else {
        const prevRoundKey = roundKeys[targetRoundIdx - 1];
        const prevRoundMatches = knockoutMatches.filter(m => m.roundKey === prevRoundKey);
        const prevRoundLoserIds = new Set<number>();
        for (const m of prevRoundMatches) {
          if (m.status === 'COMPLETED' && m.winnerId) {
            if (m.playerAId && m.playerAId !== m.winnerId) prevRoundLoserIds.add(m.playerAId);
            if (m.playerBId && m.playerBId !== m.winnerId) prevRoundLoserIds.add(m.playerBId);
          }
        }
        candidates = playersList.filter(p => prevRoundLoserIds.has(p.id) && !isExcluded(p.id));
      }
    }

    if (candidates.length === 0) {
      candidates = playersList.filter(p => !promotedIds.has(p.id) && !isExcluded(p.id));
    }

    if (candidates.length === 0) {
      const allEliminatedIds = new Set<number>();
      for (const km of knockoutMatches) {
        if (km.status === 'COMPLETED' && km.winnerId) {
          if (km.playerAId && km.playerAId !== km.winnerId) allEliminatedIds.add(km.playerAId);
          if (km.playerBId && km.playerBId !== km.winnerId) allEliminatedIds.add(km.playerBId);
        }
      }
      candidates = playersList.filter(p => allEliminatedIds.has(p.id) && !isExcluded(p.id));
    }

    if (candidates.length === 0) {
      candidates = playersList.filter(p => !excludePlayerIds.includes(p.id) && !sameRoundScorerIds.has(p.id));
    }

    if (candidates.length === 0) {
      candidates = playersList.filter(p => !excludePlayerIds.includes(p.id));
    }

    if (candidates.length === 0) return null;

    const chosen = candidates[Math.floor(Math.random() * candidates.length)];
    return { scorerId: chosen.id, scorerName: chosen.name };
  } catch {
    return null;
  }
}

async function advanceThirdPlaceMatch(
  tournamentId: number,
  matches: Array<any>,
  sourceMatchId: number,
  winnerId: number | null,
  shareToken: string | null,
): Promise<any | null> {
  const sourceMatch = matches.find(match => match.id === sourceMatchId);
  const progression = sourceMatch && isThirdFourthPlaceRound(sourceMatch.roundKey)
    ? getThirdFourthPlaceProgressionUpdate(matches, sourceMatchId, winnerId)
    : getThirdPlaceProgressionUpdate(matches, sourceMatchId, winnerId);
  if (!progression) return null;

  const target = matches.find(match => match.id === progression.matchId);
  if (!target) return null;
  const playerAId = progression.updates.playerAId !== undefined
    ? progression.updates.playerAId
    : target.playerAId;
  const playerBId = progression.updates.playerBId !== undefined
    ? progression.updates.playerBId
    : target.playerBId;

  let scorerId: number | null = null;
  let scorerName: string | null = null;
  if (playerAId || playerBId) {
    const scorer = await pickKnockoutScorer(
      tournamentId,
      [playerAId, playerBId].filter(Boolean) as number[],
      null,
      target.id,
    );
    scorerId = scorer?.scorerId ?? null;
    scorerName = scorer?.scorerName ?? null;
  }

  const updated = await storage.updateMatch(target.id, {
    ...progression.updates,
    scorerId,
    scorerName,
  } as any);
  emitMatchUpdate(tournamentId, shareToken, updated);
  if (updated.boardNumber) {
    emitBoardMatchUpdate(tournamentId, updated.boardNumber, updated);
  }
  // A corrected/reset earlier result also invalidates any dependent winner.
  await advanceThirdPlaceMatch(
    tournamentId,
    matches.map(match => match.id === updated.id ? { ...match, ...updated } : match),
    updated.id,
    null,
    shareToken,
  );
  return updated;
}

async function syncBronzeMedalMatch(
  tournamentId: number,
  settings: TournamentSettings | undefined,
  shareToken: string | null,
): Promise<any | null> {
  if (!settings?.enableBronzeMedalMatch) return null;
  const [groups, initialMatches] = await Promise.all([
    storage.getGroupsByTournamentId(tournamentId),
    storage.getMatchesByTournamentId(tournamentId),
  ]);
  const boardCount = getTournamentBoardCount(groups, settings, initialMatches);
  return withBoardOperationLocks(
    tournamentId,
    Array.from({ length: boardCount }, (_, index) => index + 1),
    async () => {
      const matches = await storage.getMatchesByTournamentId(tournamentId);
      const progression = getBronzeMedalMatchUpdate(matches as any);
      if (!progression || !matches.some(match => match.id === progression.matchId)) return null;

      const updated = await storage.updateMatch(progression.matchId, progression.updates as any);
      emitMatchUpdate(tournamentId, shareToken, updated);
      const refreshedMatches = await storage.getMatchesByTournamentId(tournamentId);
      const currentMatches = refreshedMatches.map(match =>
        match.id === updated.id ? updated : match,
      );
      const boardNumber = getEffectiveMatchBoardNumber(
        updated,
        currentMatches,
        groups,
        settings,
      );
      if (boardNumber) emitBoardMatchUpdate(tournamentId, boardNumber, updated);
      return updated;
    },
  );
}

async function deduplicateRoundScorers(tournamentId: number, shareToken: string | null) {
  try {
    const allMatches = await storage.getMatchesByTournamentId(tournamentId);
    const koMatches = allMatches.filter(m => m.stage === 'KNOCKOUT');
    const sorted = [...koMatches].sort((a: any, b: any) => a.order - b.order);
    const roundKeys: string[] = [];
    for (const m of sorted) {
      if (!roundKeys.includes(m.roundKey)) roundKeys.push(m.roundKey);
    }

    for (const roundKey of roundKeys) {
      const roundMatches = sorted.filter(m => m.roundKey === roundKey);
      if (roundMatches.length <= 1) continue;

      const usedScorerIds = new Set<number>();
      for (const rm of roundMatches) {
        if (rm.scorerId && usedScorerIds.has(rm.scorerId)) {
          const exclude: number[] = [rm.playerAId, rm.playerBId].filter(Boolean) as number[];
          const scorer = await pickKnockoutScorer(tournamentId, exclude, null, rm.id);
          if (scorer && !usedScorerIds.has(scorer.scorerId)) {
            await storage.updateMatch(rm.id, { scorerId: scorer.scorerId, scorerName: scorer.scorerName });
            usedScorerIds.add(scorer.scorerId);
            emitMatchUpdate(tournamentId, shareToken, { ...rm, scorerId: scorer.scorerId, scorerName: scorer.scorerName });
          } else {
            await storage.updateMatch(rm.id, { scorerId: null, scorerName: null });
            emitMatchUpdate(tournamentId, shareToken, { ...rm, scorerId: null, scorerName: null });
          }
        } else if (rm.scorerId) {
          usedScorerIds.add(rm.scorerId);
        }
      }
    }
  } catch (err) {
    console.error("Dedup round scorers error:", err);
  }
}

async function backfillKnockoutScorers() {
  try {
    const allTournaments = await storage.getAllTournaments();
    for (const tournament of allTournaments) {
      if (tournament.type !== 'MULTI_STAGE') continue;
      if (tournament.status !== 'IN_PROGRESS' && tournament.status !== 'COMPLETED') continue;

      const allMatches = await storage.getMatchesByTournamentId(tournament.id);
      const knockoutMatches = allMatches.filter(m => m.stage === 'KNOCKOUT');

      const groupsList = await storage.getGroupsByTournamentId(tournament.id);
      const playersList = await storage.getPlayersByTournamentId(tournament.id);
      const memberships = await storage.getGroupMembershipsByTournamentId(tournament.id);
      const groupMatches = allMatches.filter(m => m.stage === 'GROUP');
      const settings = (tournament.settings || {}) as any;
      const ptsWin = settings.pointsForWin ?? 2;
      const ptsLoss = settings.pointsForLoss ?? 0;

      const allQfMatches = knockoutMatches
        .filter(m => m.roundKey === 'QF')
        .sort((a: any, b: any) => a.order - b.order);

      for (let gi = 0; gi < groupsList.length && gi < allQfMatches.length; gi++) {
        const qf = allQfMatches[gi];
        if (qf.scorerId !== null) continue;
        if (!qf.playerAId && !qf.playerBId) continue;

        const group = groupsList[gi];
        const memberIds = memberships.filter(gm => gm.groupId === group.id).map(gm => gm.playerId);
        const gPlayers = playersList.filter(p => memberIds.includes(p.id));
        const gMatches = groupMatches.filter(m => m.groupId === group.id && m.status === 'COMPLETED');
        const stats = gPlayers.map(player => {
          const pMatches = gMatches.filter(m => m.playerAId === player.id || m.playerBId === player.id);
          let won = 0, legsFor = 0, legsAgainst = 0;
          pMatches.forEach(m => {
            const isA = m.playerAId === player.id;
            legsFor += isA ? (m.scoreA || 0) : (m.scoreB || 0);
            legsAgainst += isA ? (m.scoreB || 0) : (m.scoreA || 0);
            if (m.winnerId === player.id) won++;
          });
          return { id: player.id, name: player.name, pts: won * ptsWin, diff: legsFor - legsAgainst, legsFor };
        });
        stats.sort((a, b) => {
          if (b.pts !== a.pts) return b.pts - a.pts;
          if (b.diff !== a.diff) return b.diff - a.diff;
          if (b.legsFor !== a.legsFor) return b.legsFor - a.legsFor;
          return a.id - b.id;
        });
        if (stats.length === 0) continue;

        const lastPlace = stats[stats.length - 1];
        await storage.updateMatch(qf.id, { scorerId: lastPlace.id, scorerName: lastPlace.name } as any);
      }
      console.log(`Backfilled knockout scorers for tournament ${tournament.id} (${tournament.name})`);
    }
  } catch (err) {
    console.error("Backfill knockout scorers error:", err);
  }
}

async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const buf = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${buf.toString("hex")}.${salt}`;
}

async function comparePassword(supplied: string, stored: string) {
  const [hashed, salt] = stored.split(".");
  const hashedBuf = Buffer.from(hashed, "hex");
  const suppliedBuf = (await scryptAsync(supplied, salt, 64)) as Buffer;
  return timingSafeEqual(hashedBuf, suppliedBuf);
}

async function computePlayerExtras(
  leagueId: number | null,
  matchesList: Array<{ id: number; stage: string; status: string; playerAId: number | null; playerBId: number | null; winnerId: number | null; scoreA?: number | null; scoreB?: number | null }>,
): Promise<{
  playerWinningLegDarts: Record<number, number>;
  playerRecordedWinningLegs: Record<number, number>;
  tournamentsAttended: Record<string, number>;
}> {
  const playerWinningLegDarts: Record<number, number> = {};
  const playerRecordedWinningLegs: Record<number, number> = {};
  const completedGroupMatches = matchesList.filter(m => m.stage === 'GROUP' && m.status === 'COMPLETED');

  if (completedGroupMatches.length > 0) {
    const notes = await storage.getMatchNotesByMatchIds(completedGroupMatches.map(m => m.id));
    for (const match of completedGroupMatches) {
      const note = notes.find(n => n.matchId === match.id);
      if (!note) continue;

      const legHistory = note.legHistory as Array<{
        winner: 'A' | 'B';
        visits: Array<{ player: 'A' | 'B'; score: number }>;
        checkoutDartsUsed?: number;
      }> | null;

      if (legHistory && Array.isArray(legHistory) && legHistory.length > 0) {
        for (const leg of legHistory) {
          const winnerPlayerId = leg.winner === 'A' ? match.playerAId : match.playerBId;
          if (!winnerPlayerId) continue;
          const winnerVisits = leg.visits.filter(v => v.player === leg.winner);
          const darts = Math.max(1, (winnerVisits.length - 1) * 3 + (leg.checkoutDartsUsed ?? 3));
          playerWinningLegDarts[winnerPlayerId] = (playerWinningLegDarts[winnerPlayerId] || 0) + darts;
          playerRecordedWinningLegs[winnerPlayerId] = (playerRecordedWinningLegs[winnerPlayerId] || 0) + 1;
        }
      } else if (match.winnerId != null) {
        const isA = match.winnerId === match.playerAId;
        const winnerPlayerId = isA ? match.playerAId : match.playerBId;
        const totalVisits = isA ? note.totalVisitsA : note.totalVisitsB;
        const wonLegs = isA ? (match.scoreA || 0) : (match.scoreB || 0);
        if (winnerPlayerId && totalVisits != null && wonLegs > 0) {
          playerWinningLegDarts[winnerPlayerId] = (playerWinningLegDarts[winnerPlayerId] || 0) + totalVisits * 3;
          playerRecordedWinningLegs[winnerPlayerId] = (playerRecordedWinningLegs[winnerPlayerId] || 0) + wonLegs;
        }
      }
    }
  }

  const tournamentsAttended: Record<string, number> = {};
  if (leagueId) {
    try {
      const leagueTournaments = await storage.getTournamentsByLeagueId(leagueId);
      for (const t of leagueTournaments) {
        if (t.status === "NOT_STARTED") continue;
        const tPlayers = await storage.getPlayersByTournamentId(t.id);
        const seenInThisTournament = new Set<string>();
        for (const tp of tPlayers) {
          if (isByePlayer(tp)) continue;
          const key = tp.name.replace(/\s+/g, ' ').toLowerCase().trim();
          if (!seenInThisTournament.has(key)) {
            seenInThisTournament.add(key);
            tournamentsAttended[key] = (tournamentsAttended[key] || 0) + 1;
          }
        }
      }
    } catch {
      // tournamentsAttended is an optional tiebreaker — silently ignore errors
    }
  }

  return { playerWinningLegDarts, playerRecordedWinningLegs, tournamentsAttended };
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  
  // AUTH SETUP
  app.use(
    session({
      secret: process.env.SESSION_SECRET || "default_secret_change_me",
      resave: false,
      saveUninitialized: false,
      store: storage.sessionStore,
      cookie: {
        secure: process.env.NODE_ENV === "production",
        maxAge: 1000 * 60 * 60 * 24 * 7, // 1 week
      },
    })
  );

  app.use(passport.initialize());
  app.use(passport.session());

  passport.use(
    new LocalStrategy(async (username, password, done) => {
      try {
        const user = await storage.getUserByUsername(username);
        if (!user) return done(null, false, { message: "Invalid credentials" });
        if (user.deletedAt) return done(null, false, { message: "Account not found" });
        if (user.isLocked) return done(null, false, { message: "Your account has been locked. Please contact support." });
        
        const isValid = await comparePassword(password, user.password);
        if (!isValid) return done(null, false, { message: "Invalid credentials" });
        
        return done(null, user);
      } catch (err) {
        return done(err);
      }
    })
  );

  passport.serializeUser((user: any, done) => done(null, user.id));
  passport.deserializeUser(async (id: number, done) => {
    try {
      const user = await storage.getUser(id);
      done(null, user);
    } catch (err) {
      done(err);
    }
  });

  // HELPER: Auth Middleware
  const isAuthenticated = (req: any, res: any, next: any) => {
    if (req.isAuthenticated()) return next();
    res.status(401).json({ message: "Unauthorized" });
  };

  // === AUTH ROUTES ===
  app.get("/api/auth/signup-status", async (_req, res) => {
    try {
      const setting = await storage.getAdminSetting("invite_code");
      res.json({ inviteRequired: !!(setting?.enabled) });
    } catch {
      res.json({ inviteRequired: false });
    }
  });

  app.post(api.auth.signup.path, authLimiter, async (req, res) => {
    try {
      const input = api.auth.signup.input.parse(req.body);

      const inviteSetting = await storage.getAdminSetting("invite_code");
      if (inviteSetting?.enabled) {
        const provided = ((req.body as any).inviteCode || "").trim();
        if (!provided) {
          return res.status(400).json({ message: "Invitation code required." });
        }
        if (!inviteSetting.value) {
          return res.status(400).json({ message: "Invitation code required." });
        }
        const codeValid = await comparePassword(provided, inviteSetting.value);
        if (!codeValid) {
          await storage.appendAdminLog({ action: "SIGNUP_BLOCKED", targetEmail: input.email, detail: "Invalid invitation code" });
          return res.status(400).json({ message: "Invalid invitation code." });
        }
      }

      const existing = await storage.getUserByUsername(input.email);
      if (existing) {
        return res.status(400).json({ message: "Email already exists" });
      }
      
      const rawRecoveryKey = randomBytes(12).toString("hex").toUpperCase().match(/.{1,4}/g)!.join("-");
      const hashedRecoveryKey = await hashPassword(rawRecoveryKey.replace(/-/g, "").toLowerCase());
      const hashedPassword = await hashPassword(input.password);
      const user = await storage.createUser({ ...input, password: hashedPassword, recoveryKey: hashedRecoveryKey });
      
      req.login(user, (err) => {
        if (err) return res.status(500).json({ message: "Login failed after signup" });
        const { password, memorableWord, recoveryKey, ...safeUser } = user;
        res.status(201).json({ ...safeUser, recoveryKey: rawRecoveryKey, hasMemorableWord: false });
      });
    } catch (err) {
       if (err instanceof z.ZodError) {
        res.status(400).json({
          message: err.errors[0].message,
          field: err.errors[0].path.join('.'),
        });
      } else {
        res.status(500).json({ message: "Internal server error" });
      }
    }
  });

  const resetAttempts = new Map<string, { count: number; lastAttempt: number }>();

  app.post("/api/auth/reset-password", authLimiter, async (req, res) => {
    try {
      const { email, memorableWord, recoveryKey, newPassword } = req.body;
      if (!email || (!memorableWord && !recoveryKey) || !newPassword) {
        return res.status(400).json({ message: "Email, verification method, and new password are required" });
      }
      if (newPassword.length < 6) {
        return res.status(400).json({ message: "Password must be at least 6 characters" });
      }

      const now = Date.now();
      const attempt = resetAttempts.get(email);
      if (attempt && attempt.count >= 5 && now - attempt.lastAttempt < 15 * 60 * 1000) {
        return res.status(429).json({ message: "Too many attempts. Please try again in 15 minutes." });
      }
      resetAttempts.set(email, {
        count: (attempt && now - attempt.lastAttempt < 15 * 60 * 1000) ? attempt.count + 1 : 1,
        lastAttempt: now,
      });

      const user = await storage.getUserByUsername(email);
      if (!user) {
        return res.status(400).json({ message: "The details you entered don't match our records. Please try again." });
      }

      let verified = false;
      if (recoveryKey) {
        if (user.recoveryKey) {
          const keyNormalized = recoveryKey.replace(/-/g, "").toLowerCase();
          verified = await comparePassword(keyNormalized, user.recoveryKey);
        }
      } else if (memorableWord) {
        if (user.memorableWord) {
          verified = await comparePassword(memorableWord.toLowerCase().trim(), user.memorableWord);
        }
      }

      if (!verified) {
        return res.status(400).json({ message: "The details you entered don't match our records. Please try again." });
      }
      const hashedPassword = await hashPassword(newPassword);
      await storage.updateUserPassword(email, hashedPassword);
      res.json({ message: "Password has been reset successfully." });
    } catch (err) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post(api.auth.login.path, authLimiter, (req, res, next) => {
    passport.authenticate("local", (err: any, user: any, info: any) => {
      if (err) {
        console.error("LOGIN ERROR FULL:", err);
        return res.status(500).json({ message: "Internal server error" });
      }
      if (!user) return res.status(401).json({ message: info?.message || "Invalid credentials" });
      req.login(user, (loginErr) => {
        if (loginErr) {
          console.error("LOGIN SESSION ERROR FULL:", loginErr);
          return res.status(500).json({ message: "Login failed" });
        }
        if (req.body.rememberMe) {
          req.session.cookie.maxAge = 1000 * 60 * 60 * 24 * 30;
        } else {
          req.session.cookie.maxAge = 1000 * 60 * 60 * 24;
        }
        const { password, memorableWord, recoveryKey, ...safeUser } = user;
        res.json({ ...safeUser, hasMemorableWord: !!memorableWord });
      });
    })(req, res, next);
  });

  app.post(api.auth.logout.path, (req, res) => {
    req.logout((err) => {
      if (err) return res.status(500).json({ message: "Logout failed" });
      res.sendStatus(200);
    });
  });

  app.get(api.auth.me.path, isAuthenticated, (req, res) => {
    const user = req.user as any;
    const { password, memorableWord, recoveryKey, ...safeUser } = user;
    res.json({ ...safeUser, hasMemorableWord: !!memorableWord, isSuperUser: !!user.isSuperUser });
  });

  // === ADMIN / SUPERUSER ===
  const isSuperUser = (req: any, res: any, next: any) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Not authenticated" });
    if (!(req.user as any).isSuperUser) return res.status(403).json({ message: "Forbidden" });
    next();
  };

  app.get("/api/admin/feedback", isSuperUser, async (_req, res) => {
    try {
      const feedback = await storage.getAllBetaFeedback();
      res.json(feedback);
    } catch (err) {
      console.error("Admin feedback error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get("/api/admin/stats", isSuperUser, async (_req, res) => {
    try {
      const stats = await storage.getAdminStats();
      res.json(stats);
    } catch (err) {
      console.error("Admin stats error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get("/api/admin/live-stats", isSuperUser, async (_req, res) => {
    try {
      const { getConnectedCount } = await import("./socket");
      res.json({ connectedUsers: getConnectedCount() });
    } catch (err) {
      res.json({ connectedUsers: 0 });
    }
  });

  app.get("/api/admin/connected-users", isSuperUser, async (_req, res) => {
    try {
      const { getConnectedUsers } = await import("./socket");
      res.json(getConnectedUsers());
    } catch (err) {
      res.json([]);
    }
  });

  app.get("/api/admin/users", isSuperUser, async (_req, res) => {
    try {
      const users = await storage.getAllUsersAdmin();
      res.json(users);
    } catch (err) {
      console.error("Admin users error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get("/api/admin/live-tournaments", isSuperUser, async (_req, res) => {
    try {
      const liveTournaments = await storage.getLiveTournaments();
      const result = await Promise.all(liveTournaments.map(async (t) => {
        const owner = await storage.getUser(t.userId);
        const allMatches = await storage.getMatchesByTournamentId(t.id);
        const playersList = await storage.getPlayersByTournamentId(t.id);
        return {
          id: t.id,
          name: t.name,
          type: t.type,
          ownerName: owner?.name || 'Unknown',
          playerCount: playersList.length,
          totalMatches: allMatches.length,
          completedMatches: allMatches.filter(m => m.status === 'COMPLETED').length,
          shareEnabled: t.shareEnabled,
          shareToken: t.shareEnabled ? t.shareToken : null,
        };
      }));
      res.json(result);
    } catch (err) {
      console.error("Admin live tournaments error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // === BETA FEEDBACK ===
  app.post("/api/beta-feedback", isAuthenticated, async (req, res) => {
    try {
      const user = req.user as any;
      const { category, message, page } = req.body;
      if (!category || !message) {
        return res.status(400).json({ message: "Category and message are required" });
      }
      const feedback = await storage.createBetaFeedback({
        userId: user.id,
        category,
        message,
        page: page || null,
      });
      res.json(feedback);
    } catch (err) {
      console.error("Beta feedback error:", err);
      res.status(500).json({ message: "Failed to submit feedback" });
    }
  });

  app.patch("/api/admin/feedback/:id", isSuperUser, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const { status, severity, adminNote } = req.body;
      const updated = await storage.updateFeedback(id, {
        ...(status !== undefined ? { status } : {}),
        ...(severity !== undefined ? { severity: severity || null } : {}),
        ...(adminNote !== undefined ? { adminNote: adminNote || null } : {}),
      });
      res.json(updated);
    } catch (err) {
      console.error("Feedback update error:", err);
      res.status(500).json({ message: "Failed to update feedback" });
    }
  });

  app.post("/api/admin/feedback/:id/notify", isSuperUser, async (req, res) => {
    try {
      const feedbackId = parseInt(req.params.id);
      const { notificationType, customMessage } = req.body;
      if (!notificationType) return res.status(400).json({ message: "notificationType required" });

      const allFeedback = await storage.getAllBetaFeedback();
      const feedback = allFeedback.find(f => f.id === feedbackId);
      if (!feedback || !feedback.userId) {
        return res.status(400).json({ message: "Feedback has no associated user to notify" });
      }

      const notif = await storage.createFeedbackNotification({
        feedbackId,
        userId: feedback.userId,
        notificationType,
        customMessage: customMessage || null,
      });
      res.json(notif);
    } catch (err) {
      console.error("Notify user error:", err);
      res.status(500).json({ message: "Failed to send notification" });
    }
  });

  app.patch("/api/admin/users/:id/lock", isSuperUser, async (req, res) => {
    try {
      const targetId = parseInt(req.params.id);
      const currentUser = req.user as any;
      if (targetId === currentUser.id) {
        return res.status(403).json({ message: "You cannot lock your own account." });
      }
      const { locked } = req.body;
      if (typeof locked !== "boolean") {
        return res.status(400).json({ message: "locked (boolean) is required" });
      }
      const target = await storage.getUser(targetId);
      if (!target) return res.status(404).json({ message: "User not found" });
      if (target.deletedAt) return res.status(400).json({ message: "User is deleted" });
      await storage.lockUser(targetId, locked);
      await storage.appendAdminLog({
        adminId: currentUser.id,
        adminEmail: currentUser.email,
        targetEmail: target.email,
        action: locked ? "LOCK_USER" : "UNLOCK_USER",
        detail: locked ? `Locked ${target.email}` : `Unlocked ${target.email}`,
      });
      res.json({ message: locked ? "User locked" : "User unlocked" });
    } catch (err) {
      console.error("Lock user error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.delete("/api/admin/users/:id", isSuperUser, async (req, res) => {
    try {
      const targetId = parseInt(req.params.id);
      const currentUser = req.user as any;
      if (targetId === currentUser.id) {
        return res.status(403).json({ message: "You cannot delete your own account." });
      }
      const target = await storage.getUser(targetId);
      if (!target) return res.status(404).json({ message: "User not found" });
      if (target.isSuperUser) return res.status(403).json({ message: "Cannot delete a superuser account." });
      await storage.softDeleteUser(targetId);
      await storage.appendAdminLog({
        adminId: currentUser.id,
        adminEmail: currentUser.email,
        targetEmail: target.email,
        action: "DELETE_USER",
        detail: `Soft-deleted ${target.email}`,
      });
      res.json({ message: "User deleted" });
    } catch (err) {
      console.error("Delete user error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get("/api/admin/users/:id/tournaments", isSuperUser, async (req, res) => {
    try {
      const targetId = parseInt(req.params.id);
      const ts = await storage.getTournamentsByUserId(targetId);
      res.json(ts);
    } catch (err) {
      console.error("Admin user tournaments error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get("/api/admin/invite-code", isSuperUser, async (_req, res) => {
    try {
      const setting = await storage.getAdminSetting("invite_code");
      res.json({ enabled: setting?.enabled ?? false, codeSet: !!(setting?.value) });
    } catch (err) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/admin/invite-code", isSuperUser, async (req, res) => {
    try {
      const currentUser = req.user as any;
      const { code, enabled } = req.body;
      if (typeof enabled !== "boolean") {
        return res.status(400).json({ message: "enabled (boolean) is required" });
      }
      let hashedCode: string | null = null;
      const existingSetting = await storage.getAdminSetting("invite_code");
      if (code !== undefined && String(code).trim() !== "") {
        hashedCode = await hashPassword(String(code).trim());
      } else {
        hashedCode = existingSetting?.value ?? null;
      }
      await storage.setAdminSetting("invite_code", hashedCode, enabled, currentUser.id);
      await storage.appendAdminLog({
        adminId: currentUser.id,
        adminEmail: currentUser.email,
        action: "INVITE_CODE_UPDATED",
        detail: enabled ? (code ? "Code set and enabled" : "Enabled (code unchanged)") : "Disabled",
      });
      res.json({ message: "Invite code updated", enabled, codeSet: !!(hashedCode) });
    } catch (err) {
      console.error("Set invite code error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.patch("/api/admin/invite-code/toggle", isSuperUser, async (req, res) => {
    try {
      const currentUser = req.user as any;
      const { enabled } = req.body;
      if (typeof enabled !== "boolean") {
        return res.status(400).json({ message: "enabled (boolean) is required" });
      }
      const existingSetting = await storage.getAdminSetting("invite_code");
      await storage.setAdminSetting("invite_code", existingSetting?.value ?? null, enabled, currentUser.id);
      await storage.appendAdminLog({
        adminId: currentUser.id,
        adminEmail: currentUser.email,
        action: "INVITE_CODE_UPDATED",
        detail: enabled ? "Enabled invite code requirement" : "Disabled invite code requirement",
      });
      res.json({ message: enabled ? "Invite code enabled" : "Invite code disabled", enabled });
    } catch (err) {
      console.error("Toggle invite code error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get("/api/admin/logs", isSuperUser, async (_req, res) => {
    try {
      const logs = await storage.getAdminLogs(200);
      res.json(logs);
    } catch (err) {
      console.error("Admin logs error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // === NOTIFICATION ROUTES ===
  app.get("/api/notifications", isAuthenticated, async (req, res) => {
    try {
      const userId = (req.user as any).id;
      const notifications = await storage.getUserNotifications(userId);
      res.json(notifications);
    } catch (err) {
      res.status(500).json({ message: "Failed to fetch notifications" });
    }
  });

  app.patch("/api/notifications/:id/read", isAuthenticated, async (req, res) => {
    try {
      const userId = (req.user as any).id;
      const id = parseInt(req.params.id);
      await storage.markNotificationRead(id, userId);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ message: "Failed to mark notification as read" });
    }
  });

  app.post("/api/notifications/mark-all-read", isAuthenticated, async (req, res) => {
    try {
      const userId = (req.user as any).id;
      await storage.markAllNotificationsRead(userId);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ message: "Failed to mark notifications as read" });
    }
  });

  // === ACCOUNT ROUTES ===
  app.put(api.account.updateProfile.path, isAuthenticated, async (req, res) => {
    try {
      const user = req.user as any;
      const input = api.account.updateProfile.input.parse(req.body);
      const updateData: any = {};
      if (input.name !== undefined) updateData.name = input.name;
      if (input.dateOfBirth !== undefined) updateData.dateOfBirth = input.dateOfBirth;
      if (input.phone !== undefined) updateData.phone = input.phone;
      if (input.billingAddress !== undefined) updateData.billingAddress = input.billingAddress;
      const updated = await storage.updateUser(user.id, updateData);
      const { password, memorableWord, recoveryKey, ...safeUser } = updated;
      res.json({ ...safeUser, hasMemorableWord: !!memorableWord });
    } catch {
      res.status(500).json({ message: "Failed to update profile" });
    }
  });

  app.put(api.account.updateEmail.path, isAuthenticated, async (req, res) => {
    try {
      const user = req.user as any;
      const input = api.account.updateEmail.input.parse(req.body);
      const isValid = await comparePassword(input.currentPassword, user.password);
      if (!isValid) return res.status(400).json({ message: "Current password is incorrect" });
      const existing = await storage.getUserByUsername(input.email);
      if (existing && existing.id !== user.id) return res.status(400).json({ message: "Email already in use" });
      const updated = await storage.updateUser(user.id, { email: input.email });
      const { password, memorableWord, recoveryKey, ...safeUser } = updated;
      res.json({ ...safeUser, hasMemorableWord: !!memorableWord });
    } catch {
      res.status(500).json({ message: "Failed to update email" });
    }
  });

  app.put(api.account.updatePassword.path, isAuthenticated, async (req, res) => {
    try {
      const user = req.user as any;
      const input = api.account.updatePassword.input.parse(req.body);
      const isValid = await comparePassword(input.currentPassword, user.password);
      if (!isValid) return res.status(400).json({ message: "Current password is incorrect" });
      if (input.newPassword.length < 6) return res.status(400).json({ message: "Password must be at least 6 characters" });
      const hashed = await hashPassword(input.newPassword);
      await storage.updateUserPassword(user.email, hashed);
      res.json({ message: "Password updated" });
    } catch {
      res.status(500).json({ message: "Failed to update password" });
    }
  });

  app.put(api.account.setMemorableWord.path, isAuthenticated, async (req, res) => {
    try {
      const user = req.user as any;
      const input = api.account.setMemorableWord.input.parse(req.body);
      const isValid = await comparePassword(input.currentPassword, user.password);
      if (!isValid) return res.status(400).json({ message: "Current password is incorrect" });
      if (input.memorableWord.length < 3) return res.status(400).json({ message: "Memorable word must be at least 3 characters" });
      const hashed = await hashPassword(input.memorableWord.toLowerCase().trim());
      await storage.updateUser(user.id, { memorableWord: hashed });
      res.json({ message: "Memorable word set" });
    } catch {
      res.status(500).json({ message: "Failed to set memorable word" });
    }
  });

  app.post(api.account.regenerateRecoveryKey.path, isAuthenticated, async (req, res) => {
    try {
      const user = req.user as any;
      const input = api.account.regenerateRecoveryKey.input.parse(req.body);
      const isValid = await comparePassword(input.currentPassword, user.password);
      if (!isValid) return res.status(400).json({ message: "Password is incorrect" });
      const rawRecoveryKey = randomBytes(12).toString("hex").toUpperCase().match(/.{1,4}/g)!.join("-");
      const hashedRecoveryKey = await hashPassword(rawRecoveryKey.replace(/-/g, "").toLowerCase());
      await storage.updateUser(user.id, { recoveryKey: hashedRecoveryKey });
      res.json({ recoveryKey: rawRecoveryKey });
    } catch {
      res.status(500).json({ message: "Failed to regenerate recovery key" });
    }
  });

  app.delete(api.account.delete.path, isAuthenticated, async (req, res) => {
    try {
      const user = req.user as any;
      const input = api.account.delete.input.parse(req.body);
      if (input.confirmationPhrase !== "DELETE") {
        return res.status(400).json({ message: "Please type DELETE to confirm" });
      }
      const isValid = await comparePassword(input.password, user.password);
      if (!isValid) return res.status(400).json({ message: "Password is incorrect" });
      await storage.deleteUser(user.id);
      req.logout((err) => {
        if (err) return res.status(500).json({ message: "Account deleted but logout failed" });
        res.sendStatus(204);
      });
    } catch {
      res.status(500).json({ message: "Failed to delete account" });
    }
  });

  // === TOURNAMENT AUTH HELPER ===
  async function isAuthorizedForTournament(tournament: { id: number; userId: number }, userId: number, isSuperUser = false): Promise<boolean> {
    if (tournament.userId === userId) return true;
    if (isSuperUser) return true;
    return storage.isTournamentCollaborator(tournament.id, userId);
  }

  // === TOURNAMENT ROUTES ===
  const startingTournaments = new Set<number>();

  app.post("/api/tournaments/:id/players", isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) {
        return res.status(401).json({ message: "Unauthorized" });
      }
      if (tournament.status !== "NOT_STARTED" && !tournament.isLegacy) {
        return res.status(400).json({ message: "Players can only be added before the tournament starts." });
      }
      const rawName = typeof req.body?.name === "string" ? req.body.name.trim() : "";
      if (!rawName) return res.status(400).json({ message: "Player name is required." });

      const existingPlayers = await storage.getPlayersByTournamentId(id);
      const realPlayers = existingPlayers.filter(p => !isByePlayer(p));
      const capacity = getEffectiveTournamentCapacity(tournament, realPlayers.length);
      if (!tournament.isLegacy && realPlayers.length >= capacity) {
        return res.status(400).json({
          message: `Tournament is at full capacity (${capacity} players). Increase capacity in Settings to add more players.`,
        });
      }

      const maxSeed = realPlayers.reduce((max, p) => Math.max(max, p.seed ?? 0), 0);
      const seed = typeof req.body?.seed === "number" && Number.isInteger(req.body.seed)
        ? req.body.seed
        : maxSeed + 1;

      const created = await storage.createPlayer({
        tournamentId: id,
        name: rawName,
        seed,
        isBye: false,
      });
      emitTournamentUpdate(id, tournament.shareToken || null, tournament);
      res.status(201).json(created);
    } catch (err) {
      res.status(500).json({ message: "Internal Server Error" });
    }
  });

  app.post(api.tournaments.bulkPlayers.path, isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });

      const { players: rawPlayerList, replace } = api.tournaments.bulkPlayers.input.parse(req.body);
      const playerList = rawPlayerList
        .map(p => ({ name: p.name.trim(), seed: p.seed }))
        .filter(p => p.name.length > 0);

      const existingPlayers = await storage.getPlayersByTournamentId(id);
      const existingRealPlayers = existingPlayers.filter(p => !isByePlayer(p));
      const capacity = getEffectiveTournamentCapacity(tournament, existingRealPlayers.length);

      if (replace) {
        const maxAllowed = tournament.status === "NOT_STARTED" ? capacity : existingRealPlayers.length;
        if (playerList.length > maxAllowed) {
          return res.status(400).json({
            message: `Cannot exceed ${maxAllowed} players (tournament capacity).`,
          });
        }
        const resultPlayers = [];

        for (let i = 0; i < playerList.length; i++) {
          if (i < existingRealPlayers.length) {
            const updated = await storage.updatePlayer(existingRealPlayers[i].id, {
              name: playerList[i].name,
              ...(playerList[i].seed !== undefined ? { seed: playerList[i].seed } : {}),
            });
            resultPlayers.push(updated);
          } else {
            const newPlayer = await storage.createPlayer({
              name: playerList[i].name,
              tournamentId: id,
              seed: playerList[i].seed ?? i + 1,
              isBye: false,
            });
            resultPlayers.push(newPlayer);
          }
        }

        for (let i = playerList.length; i < existingRealPlayers.length; i++) {
          await storage.deletePlayer(existingRealPlayers[i].id);
        }

        emitTournamentUpdate(id, tournament.shareToken || null, tournament);
        return res.json(resultPlayers);
      }

      if (tournament.status !== "NOT_STARTED" && !tournament.isLegacy) {
        return res.status(400).json({ message: "Players can only be added before the tournament starts." });
      }
      if (!tournament.isLegacy && existingRealPlayers.length + playerList.length > capacity) {
        const remaining = Math.max(0, capacity - existingRealPlayers.length);
        return res.status(400).json({
          message: `Cannot exceed tournament capacity (${capacity}). Only ${remaining} open position${remaining === 1 ? "" : "s"} remaining.`,
        });
      }

      const maxSeed = existingRealPlayers.reduce((max, p) => Math.max(max, p.seed ?? 0), 0);
      const createdPlayers = [];
      for (let i = 0; i < playerList.length; i++) {
        const p = playerList[i];
        const newPlayer = await storage.createPlayer({
          name: p.name,
          tournamentId: id,
          seed: p.seed ?? (maxSeed + i + 1),
          isBye: false,
        });
        createdPlayers.push(newPlayer);
      }

      emitTournamentUpdate(id, tournament.shareToken || null, tournament);
      res.json(createdPlayers);
    } catch (err) {
      res.status(500).json({ message: "Internal Server Error" });
    }
  });

  app.patch("/api/tournaments/:id/players/:playerId", isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const playerId = parseInt(req.params.playerId);
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });
      const tournamentPlayers = await storage.getPlayersByTournamentId(id);
      const playerExists = tournamentPlayers.find(p => p.id === playerId);
      if (!playerExists) return res.status(404).json({ message: "Player not found in this tournament" });
      if (isByePlayer(playerExists)) return res.status(400).json({ message: "BYE placeholders cannot be edited." });
      const { name, seed } = req.body;
      const patch: { name?: string; seed?: number | null } = {};
      if (name !== undefined) {
        if (typeof name !== "string" || !name.trim()) return res.status(400).json({ message: "Name is required" });
        patch.name = name.trim();
      }
      if (seed !== undefined) {
        if (seed !== null && (!Number.isInteger(seed) || seed < 1)) {
          return res.status(400).json({ message: "Seed must be a positive integer." });
        }
        patch.seed = seed;
      }
      if (Object.keys(patch).length === 0) {
        return res.status(400).json({ message: "Name or seed is required" });
      }
      const updated = await storage.updatePlayer(playerId, patch);
      emitTournamentUpdate(id, tournament.shareToken || null, tournament);
      res.json(updated);
    } catch (err) {
      res.status(500).json({ message: "Internal Server Error" });
    }
  });

  app.delete("/api/tournaments/:id/players/:playerId", isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const playerId = parseInt(req.params.playerId);
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });
      if (tournament.status !== "NOT_STARTED" && !tournament.isLegacy) {
        return res.status(400).json({ message: "Players can only be removed before the tournament starts." });
      }
      const tournamentPlayers = await storage.getPlayersByTournamentId(id);
      const target = tournamentPlayers.find(p => p.id === playerId);
      if (!target) return res.status(404).json({ message: "Player not found in this tournament" });
      if (isByePlayer(target)) return res.status(400).json({ message: "BYE placeholders cannot be deleted manually." });
      await storage.deletePlayer(playerId);
      emitTournamentUpdate(id, tournament.shareToken || null, tournament);
      res.json({ message: "Player deleted" });
    } catch (err) {
      res.status(500).json({ message: "Internal Server Error" });
    }
  });

  app.patch("/api/tournaments/:id/players/:playerId/group", isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const playerId = parseInt(req.params.playerId);
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });
      if (!tournament.isLegacy) return res.status(400).json({ message: "Group reassignment is only available for legacy tournaments" });
      const tournamentPlayers = await storage.getPlayersByTournamentId(id);
      if (!tournamentPlayers.find(p => p.id === playerId)) return res.status(404).json({ message: "Player not found in this tournament" });
      const { groupId } = req.body;
      if (!groupId || typeof groupId !== "number") return res.status(400).json({ message: "groupId is required" });
      const tournamentGroups = await storage.getGroupsByTournamentId(id);
      const targetGroup = tournamentGroups.find(g => g.id === groupId);
      if (!targetGroup) return res.status(404).json({ message: "Group not found in this tournament" });
      await storage.deleteGroupMembershipsByPlayerId(playerId);
      const membership = await storage.createGroupMembership({ groupId, playerId });
      res.json(membership);
    } catch (err) {
      res.status(500).json({ message: "Internal Server Error" });
    }
  });

  app.post("/api/tournaments/:id/matches/manual", isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });
      if (!tournament.isLegacy) return res.status(400).json({ message: "Manual match creation is only available for legacy tournaments" });
      const { playerAId, playerBId, stage, roundKey, groupId, bestOf } = req.body;
      if (!playerAId || !playerBId) return res.status(400).json({ message: "Both players are required" });
      if (playerAId === playerBId) return res.status(400).json({ message: "Cannot match a player against themselves" });
      const tournamentPlayers = await storage.getPlayersByTournamentId(id);
      const playerIds = tournamentPlayers.map(p => p.id);
      if (!playerIds.includes(playerAId) || !playerIds.includes(playerBId)) {
        return res.status(400).json({ message: "Players must belong to this tournament" });
      }
      if (groupId) {
        const tournamentGroups = await storage.getGroupsByTournamentId(id);
        if (!tournamentGroups.find(g => g.id === groupId)) {
          return res.status(400).json({ message: "Group not found in this tournament" });
        }
      }
      const existingMatches = await storage.getMatchesByTournamentId(id);
      const maxOrder = existingMatches.length > 0 ? Math.max(...existingMatches.map(m => m.order)) : 0;
      const match = await storage.createMatch({
        tournamentId: id,
        stage: stage || "GROUP",
        roundKey: roundKey || "group",
        groupId: groupId || null,
        playerAId,
        playerBId,
        scoreA: 0,
        scoreB: 0,
        bestOf: bestOf || (tournament.settings as any)?.matchFormat || 3,
        status: "PENDING",
        winnerId: null,
        order: maxOrder + 1,
        boardNumber: null,
        scorerId: null,
        scorerName: null,
      });
      res.json(match);
    } catch (err) {
      res.status(500).json({ message: "Internal Server Error" });
    }
  });

  app.delete("/api/tournaments/:id/matches/:matchId", isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const matchId = parseInt(req.params.matchId);
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });
      if (!tournament.isLegacy) return res.status(400).json({ message: "Match deletion is only available for legacy tournaments" });
      const existingMatches = await storage.getMatchesByTournamentId(id);
      if (!existingMatches.find(m => m.id === matchId)) {
        return res.status(404).json({ message: "Match not found in this tournament" });
      }
      await storage.deleteMatch(matchId);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ message: "Internal Server Error" });
    }
  });

  app.patch("/api/tournaments/:id/matches/:matchId/players", isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const matchId = parseInt(req.params.matchId);
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });
      if (!tournament.isLegacy) return res.status(400).json({ message: "Only available for legacy tournaments" });
      const existingMatches = await storage.getMatchesByTournamentId(id);
      const match = existingMatches.find(m => m.id === matchId);
      if (!match) return res.status(404).json({ message: "Match not found in this tournament" });
      const { playerAId, playerBId } = req.body;
      if (playerAId !== undefined && playerAId !== null) {
        const tournamentPlayers = await storage.getPlayersByTournamentId(id);
        if (!tournamentPlayers.find(p => p.id === playerAId)) {
          return res.status(400).json({ message: "Player A not found in tournament" });
        }
      }
      if (playerBId !== undefined && playerBId !== null) {
        const tournamentPlayers = await storage.getPlayersByTournamentId(id);
        if (!tournamentPlayers.find(p => p.id === playerBId)) {
          return res.status(400).json({ message: "Player B not found in tournament" });
        }
      }
      const updateData: any = {};
      if (playerAId !== undefined) updateData.playerAId = playerAId;
      if (playerBId !== undefined) updateData.playerBId = playerBId;
      const updated = await storage.updateMatch(matchId, updateData);
      res.json(updated);
    } catch (err) {
      res.status(500).json({ message: "Internal Server Error" });
    }
  });

  app.post("/api/tournaments/:id/matches/recalculate", isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });
      if (!tournament.isLegacy) return res.status(400).json({ message: "Recalculate is only available for legacy tournaments" });
      const settings = (tournament.settings || {}) as TournamentSettings;
      await regenerateGroupMatchesFromMemberships(id, settings);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ message: "Internal Server Error" });
    }
  });

  app.get(api.tournaments.list.path, isAuthenticated, async (req, res) => {
    const userId = (req.user as any).id;
    const owned = await storage.getTournamentsByUserId(userId);
    const collaborated = await storage.getCollaboratedTournamentsByUserId(userId);
    const allTournamentIds = [...owned.map(t => t.id), ...collaborated.map(t => t.id)];
    const collaboratorCounts = await storage.getCollaboratorCountsForTournaments(allTournamentIds);
    const ownerUser = await storage.getUser(userId);
    const ownerName = ownerUser?.name || '';
    const ownerNamesByTournament = await storage.getOwnerNamesForTournaments(collaborated.map(t => t.id), collaborated.map(t => t.userId));
    const ownedWithFlag = owned.map(t => ({ ...t, isOwner: true, isCollaborator: false, ownerName, collaboratorCount: collaboratorCounts[t.id] || 0 }));
    const collabWithFlag = collaborated.map(t => ({ ...t, isOwner: false, isCollaborator: true, ownerName: ownerNamesByTournament[t.userId] || '', collaboratorCount: collaboratorCounts[t.id] || 0 }));
    const all = [...ownedWithFlag, ...collabWithFlag].sort((a, b) => {
      const aTime = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
      const bTime = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
      return bTime - aTime;
    });
    res.json(all);
  });

  app.get(api.tournaments.get.path, isAuthenticated, async (req, res) => {
    const id = parseInt(req.params.id);
    const tournament = await storage.getTournament(id);
    const currentUserId = (req.user as any).id;
    
    if (!tournament) return res.status(404).json({ message: "Not found" });
    if (!(await isAuthorizedForTournament(tournament, currentUserId, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });
    
    const players = await storage.getPlayersByTournamentId(id);
    const groups = await storage.getGroupsByTournamentId(id);
    let matches = await storage.getMatchesByTournamentId(id);
    const groupMemberships = await storage.getGroupMembershipsByTournamentId(id);
    const ownerUser = await storage.getUser(tournament.userId);
    const currentIsSuperUser = !!(req.user as any).isSuperUser;
    const isOwner = tournament.userId === currentUserId;
    const isSuperUserViewing = currentIsSuperUser && !isOwner;
    const isCollaborator = !isOwner && !isSuperUserViewing;

    // Auto-repair TP_QF slots if TP is enabled and any are still unpopulated.
    // Route-level guard uses already-loaded data to avoid extra DB reads when no repair needed.
    try {
      const tSettings = tournament.settings as TournamentSettings | undefined;
      const tpEnabled = !!tSettings?.enableThirdPlaceBracket;
      const tpNeedsRepair = tpEnabled && matches.some(m =>
        m.stage === 'KNOCKOUT' && m.roundKey.startsWith('TP_') && (!m.playerAId || !m.playerBId)
      );
      if (tpNeedsRepair) {
        const repaired = await repairTpBracket(id, tSettings);
        if (repaired) {
          matches = await storage.getMatchesByTournamentId(id);
        }
      }
      const t34Enabled = !!tSettings?.enableThirdAndFourthPlaceBracket;
      const t34NeedsRepair = t34Enabled &&
        matches.some(m => m.stage === "GROUP" && m.status === "COMPLETED") &&
        matches.some(m =>
          m.stage === "KNOCKOUT" &&
          isThirdFourthPlaceRound(m.roundKey) &&
          m.status !== "COMPLETED" &&
          (!m.playerAId || !m.playerBId),
        );
      if (t34NeedsRepair) {
        const repaired = await repairThirdFourthPlaceBracket(id, tSettings);
        if (repaired) matches = await storage.getMatchesByTournamentId(id);
      }
    } catch (err) {
      console.error('[TP repair] Failed to repair TP bracket on tournament load:', err);
    }

    const byePlayerIds = new Set(players.filter(p => isByePlayer(p)).map(p => p.id));
    const { playerWinningLegDarts, playerRecordedWinningLegs, tournamentsAttended } = await computePlayerExtras(
      (tournament as any).leagueId ?? null,
      matches,
    );
    const matchesWithBoards = matches.map(match => ({
      ...match,
      effectiveBoardNumber: getEffectiveMatchBoardNumber(
        match,
        matches,
        groups,
        tournament.settings as TournamentSettings | undefined,
        byePlayerIds,
      ),
    }));

    const hasBegun = hasTournamentBegun(tournament, matches, byePlayerIds);
    res.json({
      tournament,
      players,
      groups,
      matches: matchesWithBoards,
      groupMemberships,
      ownerName: ownerUser?.name || '',
      isOwner,
      isCollaborator,
      isSuperUserViewing,
      playerWinningLegDarts,
      playerRecordedWinningLegs,
      tournamentsAttended,
      hasBegun,
    });
  });

  app.get('/api/tournaments/:id/template', isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (isNaN(id)) return res.status(400).json({ message: "Invalid tournament id" });
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      const userId = (req.user as any).id;
      const isSuperUser = !!(req.user as any).isSuperUser;
      const authorized = await isAuthorizedForTournament(tournament, userId, isSuperUser);
      if (!authorized) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      let availableLeagueId: number | null = null;
      if (tournament.leagueId) {
        const league = await storage.getLeague(tournament.leagueId);
        if (league && league.userId === userId) {
          availableLeagueId = league.id;
        }
      }

      const existingPlayers = await storage.getPlayersByTournamentId(id);
      const fallbackCapacity = existingPlayers.length >= 2 ? existingPlayers.length : undefined;

      res.json(extractReusableTournamentConfig(tournament, availableLeagueId, fallbackCapacity));
    } catch (err) {
      console.error("Failed to fetch tournament template:", err);
      res.status(500).json({ message: "Failed to load tournament settings" });
    }
  });

  app.post(api.tournaments.create.path, isAuthenticated, async (req, res) => {
    try {
      const input = api.tournaments.create.input.parse(req.body);
      const userId = (req.user as any).id;
      
      if (input.leagueId) {
        const league = await storage.getLeague(input.leagueId);
        if (!league || league.userId !== userId) {
          return res.status(400).json({ message: "League not found" });
        }
      }

      const rawSettings = {
        ...((input.settings && typeof input.settings === "object") ? input.settings : {}),
        randomizeSeeds: input.randomize,
      } as TournamentSettings;

      const validatedConfig = validateAndNormalizeTournamentConfig(
        input.type,
        rawSettings,
        input.playerNames.length,
      );
      if (!validatedConfig.ok) {
        return res.status(400).json({ message: validatedConfig.message });
      }
      const persistedSettings = validatedConfig.settings;

      const tournament = await storage.createTournament({
        name: input.name,
        type: input.type,
        userId,
        settings: persistedSettings,
        status: "NOT_STARTED",
        leagueId: input.leagueId || null,
        isLegacy: input.isLegacy || false,
        eventDate: input.eventDate || null,
      });

      // Live tournaments created without initial players remain in NOT_STARTED
      // pre-start state until the organiser registers players and clicks Start.
      if (!input.isLegacy && input.playerNames.length === 0) {
        return res.status(201).json(tournament);
      }

      const playerInputs = input.playerNames.map((name, index) => ({
        name,
        tournamentId: tournament.id,
        seed: input.randomize ? undefined : index + 1,
        isBye: false,
      }));

      if (input.randomize) {
        for (let i = playerInputs.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [playerInputs[i], playerInputs[j]] = [playerInputs[j], playerInputs[i]];
        }
      }

      const createdPlayers = [];
      for (const p of playerInputs) {
        const created = await storage.createPlayer(p);
        createdPlayers.push(created);
      }

      const targetCapacity = persistedSettings.targetCapacity ?? createdPlayers.length;
      const requiredByes = !input.isLegacy ? Math.max(0, targetCapacity - createdPlayers.length) : 0;
      for (let b = 0; b < requiredByes; b++) {
        const byePlayer = await storage.createPlayer({
          name: "BYE",
          tournamentId: tournament.id,
          seed: null,
          isBye: true,
        });
        createdPlayers.push(byePlayer);
      }

      await generateMatches(tournament.id, createdPlayers, input.type, persistedSettings);
      const startedTournament = await storage.updateTournament(tournament.id, { status: "IN_PROGRESS" });

      res.status(201).json(startedTournament || tournament);
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({ message: err.errors[0].message });
      } else {
        res.status(500).json({ message: "Internal Server Error" });
      }
    }
  });

  app.post('/api/tournaments/:id/start', isAuthenticated, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ message: "Invalid tournament id" });
    if (startingTournaments.has(id)) {
      return res.status(409).json({ message: "Tournament start is already in progress." });
    }

    startingTournaments.add(id);
    const createdByes: any[] = [];
    let originalSeeds: Array<{ id: number; seed: number | null }> | null = null;
    let generationStarted = false;
    try {
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const [existingPlayers, existingMatches, existingGroups] = await Promise.all([
        storage.getPlayersByTournamentId(id),
        storage.getMatchesByTournamentId(id),
        storage.getGroupsByTournamentId(id),
      ]);
      const realPlayers = existingPlayers.filter(p => !isByePlayer(p));
      const existingByes = existingPlayers.filter(p => isByePlayer(p));

      // Idempotent guard: if already started with matches, do not duplicate results.
      if (tournament.status !== "NOT_STARTED" && existingMatches.length > 0) {
        return res.json({
          tournament,
          alreadyStarted: true,
          realPlayerCount: realPlayers.length,
          byeCount: existingByes.length,
        });
      }

      const settings = (tournament.settings || {}) as TournamentSettings;
      const capacity = getEffectiveTournamentCapacity(tournament, realPlayers.length);
      const attendanceCheck = validateAttendanceForStart(
        tournament.type,
        settings,
        realPlayers.length,
        capacity,
      );
      if (!attendanceCheck.ok) {
        return res.status(400).json({ message: attendanceCheck.message });
      }

      // Clean up any stale pre-start groups/matches/BYEs before generating atomically.
      // Preserve paired board_sessions and overlay settings created during pre-start setup!
      clearLiveScoringForTournament(id);
      if (existingMatches.length > 0 || existingGroups.length > 0) {
        if (typeof (storage as any).clearTournamentFixtures === "function") {
          await (storage as any).clearTournamentFixtures(id);
        } else {
          await storage.resetTournamentData(id);
        }
      }
      for (const staleBye of existingByes) {
        await storage.deletePlayer(staleBye.id);
      }

      const shouldRandomize = req.body?.randomize !== undefined
        ? Boolean(req.body.randomize)
        : Boolean(settings.randomizeSeeds);

      const orderedRealPlayers = [...realPlayers].sort((a, b) => {
        const seedA = a.seed ?? Number.MAX_SAFE_INTEGER;
        const seedB = b.seed ?? Number.MAX_SAFE_INTEGER;
        if (seedA !== seedB) return seedA - seedB;
        return a.id - b.id;
      });

      generationStarted = true;

      if (shouldRandomize) {
        originalSeeds = orderedRealPlayers.map(p => ({ id: p.id, seed: p.seed ?? null }));
        for (let i = orderedRealPlayers.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [orderedRealPlayers[i], orderedRealPlayers[j]] = [orderedRealPlayers[j], orderedRealPlayers[i]];
        }
        for (let i = 0; i < orderedRealPlayers.length; i++) {
          await storage.updatePlayer(orderedRealPlayers[i].id, { seed: i + 1 });
          orderedRealPlayers[i] = { ...orderedRealPlayers[i], seed: i + 1 };
        }
      }

      for (let b = 0; b < attendanceCheck.byeCount; b++) {
        const byePlayer = await storage.createPlayer({
          name: "BYE",
          tournamentId: id,
          seed: null,
          isBye: true,
        });
        createdByes.push(byePlayer);
      }

      const allParticipants = [...orderedRealPlayers, ...createdByes];
      await generateMatches(id, allParticipants, tournament.type, {
        ...settings,
        targetCapacity: capacity,
      });

      const updatedTournament = await storage.updateTournament(id, {
        status: "IN_PROGRESS",
        settings: { ...settings, targetCapacity: capacity },
      });

      const [startedGroups, startedMatches] = await Promise.all([
        storage.getGroupsByTournamentId(id),
        storage.getMatchesByTournamentId(id),
      ]);
      const startedBoardCount = getTournamentBoardCount(
        startedGroups,
        { ...settings, targetCapacity: capacity },
        startedMatches,
      );

      emitTournamentUpdate(id, updatedTournament?.shareToken || null, updatedTournament);
      for (let bn = 1; bn <= startedBoardCount; bn++) {
        emitBoardMatchUpdate(id, bn, { type: "tournament_started", tournamentId: id, boardNumber: bn });
      }
      res.json({
        tournament: updatedTournament,
        alreadyStarted: false,
        realPlayerCount: orderedRealPlayers.length,
        byeCount: createdByes.length,
      });
    } catch (err) {
      console.error("Failed to start tournament:", err);
      if (generationStarted) {
        try {
          if (typeof (storage as any).clearTournamentFixtures === "function") {
            await (storage as any).clearTournamentFixtures(id);
          } else {
            await storage.resetTournamentData(id);
          }
          for (const bye of createdByes) {
            await storage.deletePlayer(bye.id);
          }
          if (originalSeeds) {
            for (const orig of originalSeeds) {
              await storage.updatePlayer(orig.id, { seed: orig.seed });
            }
          }
          await storage.updateTournament(id, { status: "NOT_STARTED" });
        } catch (rollbackErr) {
          console.error("Failed to roll back partial tournament start:", rollbackErr);
        }
      }
      res.status(500).json({ message: "Failed to start tournament" });
    } finally {
      startingTournaments.delete(id);
    }
  });

  app.put(api.tournaments.update.path, isAuthenticated, async (req, res) => {
     const id = parseInt(req.params.id);
     const tournament = await storage.getTournament(id);
     if (!tournament) return res.status(404).json({ message: "Not found" });
     if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });

     const updated = await storage.updateTournament(id, req.body);
     res.json(updated);
  });

  app.put('/api/tournaments/:id/configuration', isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (isNaN(id)) return res.status(400).json({ message: "Invalid tournament id" });
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      const userId = (req.user as any).id;
      if (tournament.userId !== userId) {
        return res.status(401).json({ message: "Only the tournament owner can edit tournament configuration" });
      }

      const [existingPlayers, existingMatches] = await Promise.all([
        storage.getPlayersByTournamentId(id),
        storage.getMatchesByTournamentId(id),
      ]);
      const realPlayers = existingPlayers.filter(p => !isByePlayer(p));
      const existingByes = existingPlayers.filter(p => isByePlayer(p));
      const byePlayerIds = new Set(existingByes.map(p => p.id));

      if (hasTournamentBegun(tournament, existingMatches, byePlayerIds)) {
        return res.status(400).json({
          message: "Tournament configuration cannot be changed after matches have begun.",
        });
      }

      const nextType = typeof req.body?.type === "string" ? req.body.type : tournament.type;
      const rawSettings = (req.body?.settings && typeof req.body.settings === "object")
        ? (req.body.settings as TournamentSettings)
        : ((tournament.settings || {}) as TournamentSettings);

      const validated = validateAndNormalizeTournamentConfig(
        nextType,
        rawSettings,
        realPlayers.length,
      );
      if (!validated.ok) {
        return res.status(400).json({ message: validated.message });
      }

      const updatePayload: Record<string, any> = {
        type: nextType,
        settings: validated.settings,
      };
      if (typeof req.body?.name === "string" && req.body.name.trim()) {
        updatePayload.name = req.body.name.trim();
      }
      if (req.body?.eventDate !== undefined) {
        updatePayload.eventDate = req.body.eventDate || null;
      }
      if (req.body?.leagueId !== undefined) {
        if (req.body.leagueId === null) {
          updatePayload.leagueId = null;
        } else {
          const league = await storage.getLeague(Number(req.body.leagueId));
          if (!league || league.userId !== userId) {
            return res.status(400).json({ message: "League not found" });
          }
          updatePayload.leagueId = league.id;
        }
      }

      await storage.updateTournament(id, updatePayload);
      clearLiveScoringForTournament(id);

      // If still in pre-start NOT_STARTED state, retain all registered real players
      // without generating matches or BYEs yet.
      if (tournament.status === "NOT_STARTED") {
        const finalTournament = await storage.getTournament(id);
        emitTournamentUpdate(id, finalTournament?.shareToken || null, finalTournament);
        return res.json({ tournament: finalTournament, hasBegun: false });
      }

      await storage.resetTournamentData(id);
      for (const oldBye of existingByes) {
        await storage.deletePlayer(oldBye.id);
      }

      const orderedRealPlayers = [...realPlayers].sort((a, b) => {
        const seedA = a.seed ?? Number.MAX_SAFE_INTEGER;
        const seedB = b.seed ?? Number.MAX_SAFE_INTEGER;
        if (seedA !== seedB) return seedA - seedB;
        return a.id - b.id;
      });
      const targetCapacity = validated.settings.targetCapacity ?? orderedRealPlayers.length;
      const requiredByes = !tournament.isLegacy
        ? Math.max(0, targetCapacity - orderedRealPlayers.length)
        : 0;
      const newByes = [];
      for (let b = 0; b < requiredByes; b++) {
        newByes.push(await storage.createPlayer({
          name: "BYE",
          tournamentId: id,
          seed: null,
          isBye: true,
        }));
      }

      await generateMatches(id, [...orderedRealPlayers, ...newByes], nextType, validated.settings);

      const finalTournament = await storage.getTournament(id);
      emitTournamentUpdate(id, finalTournament?.shareToken || null, finalTournament);
      res.json({ tournament: finalTournament, hasBegun: false });
    } catch (err) {
      console.error("Pre-start tournament configuration update error:", err);
      res.status(500).json({ message: "Failed to update tournament configuration" });
    }
  });

  app.post('/api/tournaments/:id/reset', isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Not found" });
      if (tournament.userId !== (req.user as any).id) return res.status(401).json({ message: "Only the tournament owner can reset the tournament" });

      const { name, settings, eventDate } = req.body;

      await storage.updateTournament(id, {
        ...(name ? { name } : {}),
        ...(settings ? { settings } : {}),
        ...(eventDate !== undefined ? { eventDate: eventDate || null } : {}),
      });

      const updatedTournament = await storage.getTournament(id);

      clearLiveScoringForTournament(id);

      await storage.resetTournamentData(id);

      const existingPlayers = await storage.getPlayersByTournamentId(id);

      for (let i = existingPlayers.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [existingPlayers[i], existingPlayers[j]] = [existingPlayers[j], existingPlayers[i]];
      }

      await generateMatches(id, existingPlayers, updatedTournament!.type, (updatedTournament!.settings || {}) as TournamentSettings);

      await storage.updateTournament(id, { status: "IN_PROGRESS" });

      const finalTournament = await storage.getTournament(id);
      emitTournamentUpdate(id, finalTournament?.shareToken || null, finalTournament);

      res.json({ success: true });
    } catch (err) {
      console.error("Tournament reset error:", err);
      res.status(500).json({ message: "Failed to reset tournament" });
    }
  });

  app.delete(api.tournaments.delete.path, isAuthenticated, async (req, res) => {
     const id = parseInt(req.params.id);
     const tournament = await storage.getTournament(id);
     if (!tournament) return res.status(404).json({ message: "Not found" });
     if (tournament.userId !== (req.user as any).id) return res.status(401).json({ message: "Unauthorized" });

     await storage.deleteTournament(id);
     res.sendStatus(204);
  });

  // === TOURNAMENT COLLABORATORS ===
  app.get('/api/tournaments/:id/collaborators', isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });
      const collaborators = await storage.getTournamentCollaborators(id);
      res.json(collaborators);
    } catch {
      res.status(500).json({ message: "Failed to get collaborators" });
    }
  });

  app.post('/api/tournaments/:id/collaborators', isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const currentUserId = (req.user as any).id;
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Not found" });
      if (tournament.userId !== currentUserId) return res.status(401).json({ message: "Only the tournament owner can add co-admins" });

      const { email } = req.body;
      if (!email) return res.status(400).json({ message: "Email is required" });

      const targetUser = await storage.getUserByUsername(email.trim().toLowerCase());
      if (!targetUser) return res.status(404).json({ message: "No TKO account found with that email address" });
      if (targetUser.id === currentUserId) return res.status(400).json({ message: "You cannot add yourself as a co-admin" });

      const alreadyCollaborator = await storage.isTournamentCollaborator(id, targetUser.id);
      if (alreadyCollaborator) return res.status(400).json({ message: "This user is already a co-admin on this tournament" });

      await storage.addTournamentCollaborator(id, targetUser.id, currentUserId);
      const collaborators = await storage.getTournamentCollaborators(id);
      res.json(collaborators);
    } catch {
      res.status(500).json({ message: "Failed to add collaborator" });
    }
  });

  app.delete('/api/tournaments/:id/collaborators/:userId', isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const targetUserId = parseInt(req.params.userId);
      const currentUserId = (req.user as any).id;
      const tournament = await storage.getTournament(id);
      if (!tournament) return res.status(404).json({ message: "Not found" });
      if (tournament.userId !== currentUserId) return res.status(401).json({ message: "Only the tournament owner can remove co-admins" });
      await storage.removeTournamentCollaborator(id, targetUserId);
      const collaborators = await storage.getTournamentCollaborators(id);
      res.json(collaborators);
    } catch {
      res.status(500).json({ message: "Failed to remove collaborator" });
    }
  });

  // === MATCH NOTES (admin) ===
  app.get('/api/matches/:matchId/notes', isAuthenticated, async (req, res) => {
    try {
      const matchId = parseInt(req.params.matchId);
      const match = await storage.getMatch(matchId);
      if (!match) return res.status(404).json({ message: "Match not found" });
      const tournament = await storage.getTournament(match.tournamentId);
      if (!tournament || !(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });
      const note = await storage.getMatchNote(matchId);
      res.json(note || null);
    } catch (err) {
      console.error("Match notes error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // === MATCH SCORER UPDATE ===
  app.patch('/api/matches/:id/scorer', isAuthenticated, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const match = await storage.getMatch(id);
      if (!match) return res.status(404).json({ message: "Not found" });

      const tournament = await storage.getTournament(match.tournamentId);
      if (!tournament || !(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });

      const { scorerName } = req.body;
      const updatedMatch = await storage.updateMatch(id, {
        scorerName: typeof scorerName === 'string' ? scorerName.trim() || null : null,
      });
      res.json(updatedMatch);
    } catch (err) {
      console.error("Update scorer error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.patch('/api/tournaments/:id/matches/:matchId/board', isAuthenticated, async (req, res) => {
    try {
      const tournamentId = parseInt(req.params.id);
      const matchId = parseInt(req.params.matchId);
      const tournament = await storage.getTournament(tournamentId);
      if (!tournament || !(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const match = await storage.getMatch(matchId);
      if (!match || match.tournamentId !== tournamentId) {
        return res.status(404).json({ message: "Match not found" });
      }

      const { boardNumber } = req.body;
      const isClearRequest = boardNumber === 0 || boardNumber === null;
      if (!isClearRequest && (typeof boardNumber !== 'number' || !Number.isInteger(boardNumber))) {
        return res.status(400).json({ message: "Board number must be an integer, or null/0 to restore the default" });
      }

      const [groups, allMatches] = await Promise.all([
        storage.getGroupsByTournamentId(tournamentId),
        storage.getMatchesByTournamentId(tournamentId),
      ]);
      const settings = (tournament.settings || {}) as TournamentSettings;
      const maxBoard = getTournamentBoardCount(groups, settings, allMatches);
      if (!isClearRequest && (boardNumber < 1 || boardNumber > maxBoard)) {
        return res.status(400).json({ message: `Board number must be between 1 and ${maxBoard}, or null/0 to restore the default` });
      }

      const oldBoardNumber = getEffectiveMatchBoardNumber(match, allMatches, groups, settings);
      const requestedBoardNumber = isClearRequest ? null : boardNumber as number;
      const targetBoardNumber = requestedBoardNumber ?? (
        match.stage !== 'GROUP'
          ? getDefaultMatchBoardNumber(match, allMatches, groups.length, settings)
          : getEffectiveMatchBoardNumber({ ...match, boardNumber: null }, allMatches, groups, settings)
      );
      if (!targetBoardNumber || targetBoardNumber > maxBoard) {
        return res.status(400).json({ message: "This match has no valid default board assignment" });
      }

      type AssignmentResult =
        | { error: { status: number; message: string } }
        | { retryWithBoard: number }
        | { updated: NonNullable<typeof match>; targetBoard: number; oldBoard: number | null };
      let assignment: AssignmentResult | null = null;
      let oldBoardForLock = oldBoardNumber || targetBoardNumber;

      // If another admin changed this match while this request was waiting for
      // its board lock, retry with the new source board locked as well.
      for (let attempt = 0; attempt < 3; attempt++) {
        assignment = await withBoardOperationLocks(
          tournamentId,
          [oldBoardForLock, targetBoardNumber],
          async (): Promise<AssignmentResult> => {
            const currentMatch = await storage.getMatch(matchId);
            if (!currentMatch || currentMatch.tournamentId !== tournamentId) {
              return { error: { status: 404, message: "Match not found" } };
            }
            if (currentMatch.status !== 'PENDING') {
              return { error: { status: 400, message: "Only PENDING matches can be reassigned" } };
            }
            if (!currentMatch.playerAId || !currentMatch.playerBId) {
              return { error: { status: 400, message: "Cannot assign board until both players are determined" } };
            }

            const currentMatches = await storage.getMatchesByTournamentId(tournamentId);
            if (
              currentMatch.stage === 'KNOCKOUT' &&
              currentMatch.roundKey === 'F' &&
              isMainFinalBlockedByBronze(
                currentMatches as any,
                !!settings.enableBronzeMedalMatch,
              )
            ) {
              return {
                error: {
                  status: 409,
                  message: "Complete the Bronze Medal Match before assigning the Main Final",
                },
              };
            }
            const currentBoard = getEffectiveMatchBoardNumber(currentMatch, currentMatches, groups, settings);
            if (currentBoard !== oldBoardForLock) {
              return { retryWithBoard: currentBoard || targetBoardNumber };
            }
            const targetBoard = requestedBoardNumber ?? (
              currentMatch.stage !== 'GROUP'
                ? getDefaultMatchBoardNumber(currentMatch, currentMatches, groups.length, settings)
                : getEffectiveMatchBoardNumber(
                    { ...currentMatch, boardNumber: null },
                    currentMatches,
                    groups,
                    settings,
                  )
            );
            if (!targetBoard || targetBoard > maxBoard) {
              return { error: { status: 400, message: "This match has no valid default board assignment" } };
            }

            if (
              currentMatch.stage !== 'GROUP' &&
              !areAllGroupMatchesComplete(currentMatches as any)
            ) {
              return {
                error: {
                  status: 409,
                  message: "All group-stage matches must be completed before assigning knockout matches",
                },
              };
            }

            if (
              currentMatch.stage !== 'GROUP' &&
              hasIncompleteKnockoutFeeders(currentMatch as any, currentMatches as any)
            ) {
              return {
                error: {
                  status: 400,
                  message: "Complete the qualifying knockout matches before assigning this match",
                },
              };
            }

            const activeMatch = currentMatches.find(item =>
              item.id !== matchId &&
              item.status === 'IN_PROGRESS' &&
              getEffectiveMatchBoardNumber(item, currentMatches, groups, settings) === targetBoard,
            );
            if (activeMatch) {
              return {
                error: {
                  status: 409,
                  message: `Board ${targetBoard} already has a match in progress`,
                },
              };
            }

            const updated = await storage.updateMatch(matchId, {
              boardNumber: currentMatch.stage !== 'GROUP'
                ? targetBoard
                : requestedBoardNumber,
            });
            return { updated, targetBoard, oldBoard: currentBoard };
          },
        );
        if (!("retryWithBoard" in assignment)) break;
        oldBoardForLock = assignment.retryWithBoard;
      }

      if (!assignment || "retryWithBoard" in assignment) {
        return res.status(409).json({ message: "Board assignment changed while this request was being processed; please retry" });
      }
      if ("error" in assignment) {
        return res.status(assignment.error.status).json({ message: assignment.error.message });
      }
      const updatedMatch = {
        ...assignment.updated,
        effectiveBoardNumber: assignment.targetBoard,
      };

      const shareToken = tournament.shareToken || null;
      emitMatchUpdate(tournamentId, shareToken, updatedMatch);
      const affectedBoards = new Set(
        [assignment.oldBoard, assignment.targetBoard].filter((value): value is number => Boolean(value)),
      );
      affectedBoards.forEach(affectedBoard => {
        emitBoardMatchUpdate(tournamentId, affectedBoard, { type: 'board_reassign' });
      });

      res.json(updatedMatch);
    } catch (err) {
      console.error("Update match board error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // === MATCHES ===
  app.put(api.matches.update.path, isAuthenticated, async (req, res) => {
    const id = parseInt(req.params.id);
    const match = await storage.getMatch(id);
    if (!match) return res.status(404).json({ message: "Not found" });
    
    // Check ownership via tournament
    const tournament = await storage.getTournament(match.tournamentId);
    if (!tournament || !(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });
    
    const input = api.matches.update.input.parse(req.body);
    const isReset = input.scoreA === 0 && input.scoreB === 0;
    if (match.stage !== 'GROUP' && !isReset && !tournament.isLegacy) {
      const allTournamentMatches = await storage.getMatchesByTournamentId(match.tournamentId);
      if (!areAllGroupMatchesComplete(allTournamentMatches as any)) {
        return res.status(409).json({
          message: "All group-stage matches must be completed before recording knockout results",
        });
      }
      if (
        match.stage === 'KNOCKOUT' &&
        match.roundKey === 'F' &&
        isMainFinalBlockedByBronze(
          allTournamentMatches as any,
          !!(tournament.settings as any)?.enableBronzeMedalMatch,
        )
      ) {
        return res.status(409).json({ message: "Complete the Bronze Medal Match before recording the Main Final" });
      }
    }

    let winnerId: number | null = null;
    if (!isReset) {
      if (input.scoreA > input.scoreB && match.playerAId) {
        winnerId = match.playerAId;
      } else if (input.scoreB > input.scoreA && match.playerBId) {
        winnerId = match.playerBId;
      }
    }

    const updatedMatch = await storage.updateMatch(id, {
      scoreA: input.scoreA,
      scoreB: input.scoreB,
      winnerId,
      status: isReset ? "PENDING" : "COMPLETED"
    });
    clearLiveScoringCache(id);

    if (input.notes) {
      const noteValues = Object.fromEntries(
        Object.entries(input.notes).filter(([, v]) => v !== undefined)
      );
      if (Object.keys(noteValues).length > 0) {
        await storage.updateMatchNote(id, noteValues);
      }
    }

    // === AUTO-PROGRESSION & REACTIVE TOURNAMENT LOGIC ===
    try {
      const allMatches = await storage.getMatchesByTournamentId(match.tournamentId);
      const tournamentData = await storage.getTournament(match.tournamentId);
      const settings = (tournamentData?.settings || {}) as any;
      const ptsWin = settings.pointsForWin ?? 2;
      const ptsLoss = settings.pointsForLoss ?? 0;

      if (match.stage === 'GROUP' && match.groupId) {
        await promoteGroupToKnockout({
          tournamentId: match.tournamentId,
          completedGroupId: match.groupId,
          currentMatchId: id,
          currentMatchWinnerId: winnerId,
          ptsWin,
          ptsLoss,
          shareToken: tournamentData?.shareToken || null,
          settings: tournamentData?.settings as TournamentSettings | undefined,
        });
      } else if (match.stage === 'KNOCKOUT') {
        if (isReset) {
          await storage.updateTournament(match.tournamentId, { status: "IN_PROGRESS" });
        }

        const knockoutMatches = await storage.getMatchesByTournamentId(match.tournamentId);
        const koOnly = knockoutMatches.filter(m => m.stage === 'KNOCKOUT');
        const isConsolationMatch = isConsolationRound(match.roundKey);
        const isBronzeMatch = isBronzeMedalMatch(match as any);
        const relevantKo = isThirdFourthPlaceRound(match.roundKey)
          ? koOnly.filter(m => isThirdFourthPlaceRound(m.roundKey))
          : match.roundKey.startsWith('TP_')
            ? koOnly.filter(m => m.roundKey.startsWith('TP_'))
            : koOnly.filter(m =>
                !isConsolationRound(m.roundKey) && m.roundKey !== BRONZE_MEDAL_ROUND_KEY,
              );
        const sorted = [...relevantKo].sort((a: any, b: any) => a.order - b.order);
        const roundKeys: string[] = [];
        for (const m of sorted) {
          if (!roundKeys.includes(m.roundKey)) roundKeys.push(m.roundKey);
        }

        if (isConsolationMatch) {
          await advanceThirdPlaceMatch(
            match.tournamentId,
            koOnly,
            match.id,
            winnerId,
            tournamentData?.shareToken || null,
          );
        } else if (!isBronzeMatch) {
          for (let r = 0; r < roundKeys.length - 1; r++) {
            const currentRKey = roundKeys[r];
            const nextRKey = roundKeys[r + 1];
            const currentRMatches = sorted.filter(m => m.roundKey === currentRKey);
            const nextRMatches = sorted.filter(m => m.roundKey === nextRKey);

            for (let i = 0; i < currentRMatches.length; i++) {
              const m = currentRMatches[i];
              const mWinnerId = m.winnerId;
              const nextMatchIdx = Math.floor(i / 2);
              const isTop = i % 2 === 0;

              if (nextMatchIdx < nextRMatches.length) {
                const nm = nextRMatches[nextMatchIdx];
                const currentVal = isTop ? nm.playerAId : nm.playerBId;

                if (currentVal !== mWinnerId) {
                  const nmUpdate: any = isTop ? { playerAId: mWinnerId || null } : { playerBId: mWinnerId || null };
                  nmUpdate.winnerId = null;
                  nmUpdate.status = 'PENDING';
                  nmUpdate.scoreA = 0;
                  nmUpdate.scoreB = 0;

                  const otherPId = isTop ? nm.playerBId : nm.playerAId;
                  if (!mWinnerId && !otherPId) {
                    nmUpdate.scorerId = null;
                    nmUpdate.scorerName = null;
                  } else {
                    const exclude = [mWinnerId, otherPId].filter(Boolean) as number[];
                    const scorer = await pickKnockoutScorer(match.tournamentId, exclude, null, nm.id);
                    if (scorer) {
                      nmUpdate.scorerId = scorer.scorerId;
                      nmUpdate.scorerName = scorer.scorerName;
                    } else {
                      nmUpdate.scorerId = null;
                      nmUpdate.scorerName = null;
                    }
                  }

                  const updatedNm = await storage.updateMatch(nm.id, nmUpdate);
                  const sIdx = sorted.findIndex(match => match.id === nm.id);
                  if (sIdx !== -1) sorted[sIdx] = updatedNm;

                  emitMatchUpdate(match.tournamentId, tournamentData?.shareToken || null, updatedNm);
                  if ((updatedNm as any).boardNumber) {
                    emitBoardMatchUpdate(match.tournamentId, (updatedNm as any).boardNumber, updatedNm);
                  }
                }
              }
            }
          }
        }
        if (!isConsolationMatch) {
          await syncBronzeMedalMatch(
            match.tournamentId,
            tournamentData?.settings as TournamentSettings | undefined,
            tournamentData?.shareToken || null,
          );
        }

        await deduplicateRoundScorers(match.tournamentId, tournamentData?.shareToken || null);
      }
    } catch (progressionError) {
      console.error("Progression error:", progressionError);
    }

    // Auto-complete tournament when final match has a winner
    try {
      if (winnerId && !isReset) {
        const allMatchesForComplete = await storage.getMatchesByTournamentId(match.tournamentId);
        if (shouldCompleteTournament(
          allMatchesForComplete as any,
          !!(tournament.settings as any)?.enableThirdPlaceBracket,
          !!(tournament.settings as any)?.enableBronzeMedalMatch,
          !!(tournament.settings as any)?.enableThirdAndFourthPlaceBracket,
        )) {
          await storage.updateTournament(match.tournamentId, { status: "COMPLETED" });
        } else if (isConsolationRound(match.roundKey) && tournament.status === "COMPLETED") {
          await storage.updateTournament(match.tournamentId, { status: "IN_PROGRESS" });
        }
      }
    } catch (completeError) {
      console.error("Auto-complete error (non-fatal):", completeError);
    }

    // Emit real-time updates AFTER all progression/DB writes are complete
    try {
      const tournamentForEmit = await storage.getTournament(match.tournamentId);
      emitMatchUpdate(match.tournamentId, tournamentForEmit?.shareToken || null, updatedMatch);
      const allGroups = await storage.getGroupsByTournamentId(match.tournamentId);
      if (updatedMatch.status === 'COMPLETED') {
        for (let b = 1; b <= allGroups.length; b++) {
          emitBoardMatchUpdate(match.tournamentId, b, updatedMatch);
        }
      } else {
        if (match.groupId) {
          const sortedGroups = allGroups.sort((a, b) => a.name.localeCompare(b.name));
          const boardIdx = sortedGroups.findIndex(g => g.id === match.groupId);
          if (boardIdx >= 0) {
            emitBoardMatchUpdate(match.tournamentId, boardIdx + 1, updatedMatch);
          }
        } else if ((updatedMatch as any).boardNumber) {
          emitBoardMatchUpdate(match.tournamentId, (updatedMatch as any).boardNumber, updatedMatch);
        }
      }
    } catch (emitError) {
      console.error("WebSocket emit error (non-fatal):", emitError);
    }
    
    res.json(updatedMatch);
  });

  // === SHARE ===
  app.post(api.tournaments.share.enable.path, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Not authenticated" });
    const id = Number(req.params.id);
    const tournament = await storage.getTournament(id);
    if (!tournament || !(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(404).json({ message: "Not found" });

    const shareToken = tournament.shareToken || randomBytes(16).toString("hex");
    const updated = await storage.updateTournament(id, {
      shareEnabled: true,
      shareToken,
    } as any);
    res.json(updated);
  });

  app.post(api.tournaments.share.disable.path, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Not authenticated" });
    const id = Number(req.params.id);
    const tournament = await storage.getTournament(id);
    if (!tournament || !(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(404).json({ message: "Not found" });

    const updated = await storage.updateTournament(id, {
      shareEnabled: false,
    } as any);
    res.json(updated);
  });

  app.post(api.tournaments.share.regenerate.path, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Not authenticated" });
    const id = Number(req.params.id);
    const tournament = await storage.getTournament(id);
    if (!tournament || !(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(404).json({ message: "Not found" });

    const newToken = randomBytes(16).toString("hex");
    const updated = await storage.updateTournament(id, {
      shareEnabled: true,
      shareToken: newToken,
    } as any);
    res.json(updated);
  });

  // === PUBLIC ===
  app.get(api.public.get.path, async (req, res) => {
    const t0 = Date.now();
    const { shareToken } = req.params;
    console.log(`[perf] GET /api/public/t/${shareToken} start`);
    const tournament = await storage.getTournamentByShareToken(shareToken);
    if (!tournament) return res.status(404).json({ message: "Tournament not found" });

    const [playersList, groupsList, matchesList] = await Promise.all([
      storage.getPlayersByTournamentId(tournament.id),
      storage.getGroupsByTournamentId(tournament.id),
      storage.getMatchesByTournamentId(tournament.id),
    ]);

    const { playerWinningLegDarts, playerRecordedWinningLegs, tournamentsAttended } = await computePlayerExtras(
      (tournament as any).leagueId ?? null,
      matchesList,
    );

    console.log(`[perf] GET /api/public/t/${shareToken} total=${Date.now() - t0}ms`);

    res.json({
      tournament,
      players: playersList,
      groups: groupsList,
      matches: matchesList,
      playerWinningLegDarts,
      playerRecordedWinningLegs,
      tournamentsAttended,
    });
  });

  // === BOARD SESSION ROUTES ===
  app.post('/api/tournaments/:id/board-sessions', isAuthenticated, async (req, res) => {
    try {
      const tournamentId = parseInt(req.params.id);
      const tournament = await storage.getTournament(tournamentId);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });

      const { boardNumber } = req.body;
      if (!boardNumber || typeof boardNumber !== 'number' || !Number.isInteger(boardNumber) || boardNumber < 1) {
        return res.status(400).json({ message: "Valid boardNumber is required" });
      }

      const [groupsList, matchesList] = await Promise.all([
        storage.getGroupsByTournamentId(tournamentId),
        storage.getMatchesByTournamentId(tournamentId),
      ]);
      const totalBoards = getTournamentBoardCount(groupsList, tournament.settings as TournamentSettings, matchesList);
      if (boardNumber > totalBoards) {
        return res.status(400).json({ message: `Board ${boardNumber} exceeds configured boards (${totalBoards}).` });
      }

      const existingSessions = await storage.getBoardSessionsByTournamentId(tournamentId);
      const existing = existingSessions.find(s => s.boardNumber === boardNumber);
      if (existing) {
        await storage.deleteBoardSession(existing.id);
      }

      const pairingToken = randomBytes(32).toString("hex");
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

      const session = await storage.createBoardSession({
        tournamentId,
        boardNumber,
        pairingToken,
        expiresAt,
        accessToken: null,
        pairedAt: null,
      });

      res.json({ session, pairingToken });
    } catch (err) {
      console.error("Create board session error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get('/api/tournaments/:id/board-sessions', isAuthenticated, async (req, res) => {
    try {
      const tournamentId = parseInt(req.params.id);
      const tournament = await storage.getTournament(tournamentId);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });

      const sessions = await storage.getBoardSessionsByTournamentId(tournamentId);
      res.json(sessions);
    } catch (err) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.delete('/api/board-sessions/:id', isAuthenticated, async (req, res) => {
    try {
      const sessionId = parseInt(req.params.id);
      await storage.deleteBoardSession(sessionId);
      res.sendStatus(204);
    } catch (err) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // === PAIRING ENDPOINT ===
  app.get('/pair', async (req, res) => {
    try {
      const token = req.query.token as string;
      if (!token) {
        return res.status(400).send("Missing pairing token");
      }

      const boardSession = await storage.getBoardSessionByToken(token);
      if (!boardSession) {
        return res.status(404).send("Invalid or expired pairing token");
      }

      if (boardSession.expiresAt && new Date() > boardSession.expiresAt) {
        return res.status(410).send("Pairing token has expired");
      }

      const accessToken = randomBytes(32).toString("hex");
      await storage.markBoardSessionPaired(boardSession.id, accessToken);

      res.cookie("boardAccessToken", accessToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        maxAge: 1000 * 60 * 60 * 24,
        path: "/",
      });

      res.redirect(`/scorer/${boardSession.tournamentId}/${boardSession.boardNumber}`);
    } catch (err) {
      console.error("Pairing error:", err);
      res.status(500).send("Pairing failed");
    }
  });

  // === SCORER API (board-authenticated) ===
  const isBoardAuthenticated = async (req: any, res: any, next: any) => {
    const accessToken = req.cookies?.boardAccessToken;
    if (!accessToken) return res.status(401).json({ message: "No board access token" });

    const boardSession = await storage.getBoardSessionByAccessToken(accessToken);
    if (!boardSession || !boardSession.pairedAt) {
      return res.status(401).json({ message: "Invalid board session" });
    }
    if (boardSession.expiresAt && new Date() > boardSession.expiresAt) {
      return res.status(401).json({ message: "Board session has expired" });
    }
    req.boardSession = boardSession;
    next();
  };

  app.get('/api/scorer/board-data', isBoardAuthenticated, async (req: any, res) => {
    try {
      const { tournamentId, boardNumber } = req.boardSession;
      const tournament = await storage.getTournament(tournamentId);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      const [playersList, groupsList, matchesRaw, allMemberships] = await Promise.all([
        storage.getPlayersByTournamentId(tournamentId),
        storage.getGroupsByTournamentId(tournamentId),
        storage.getMatchesByTournamentId(tournamentId),
        storage.getGroupMembershipsByTournamentId(tournamentId),
      ]);

      // Auto-repair TP_QF slots if TP is enabled and any are still unpopulated.
      // Route-level guard uses already-loaded matches to skip extra DB calls when repair isn't needed.
      let allMatches = matchesRaw;
      try {
        const tSettings = tournament.settings as TournamentSettings | undefined;
        const tpEnabled = !!tSettings?.enableThirdPlaceBracket;
        const tpNeedsRepair = tpEnabled && allMatches.some(m =>
          m.stage === 'KNOCKOUT' && m.roundKey.startsWith('TP_') && (!m.playerAId || !m.playerBId)
        );
        if (tpNeedsRepair) {
          const repaired = await repairTpBracket(tournamentId, tSettings);
          if (repaired) {
            allMatches = await storage.getMatchesByTournamentId(tournamentId);
          }
        }
        const t34Enabled = !!tSettings?.enableThirdAndFourthPlaceBracket;
        const t34NeedsRepair = t34Enabled &&
          allMatches.some(m => m.stage === 'GROUP' && m.status === 'COMPLETED') &&
          allMatches.some(m =>
            m.stage === 'KNOCKOUT' &&
            isThirdFourthPlaceRound(m.roundKey) &&
            m.status !== 'COMPLETED' &&
            (!m.playerAId || !m.playerBId),
          );
        if (t34NeedsRepair) {
          const repaired = await repairThirdFourthPlaceBracket(tournamentId, tSettings);
          if (repaired) allMatches = await storage.getMatchesByTournamentId(tournamentId);
        }
      } catch (err) {
        console.error('[TP repair] Failed to repair TP bracket on board-data load:', err);
      }

      const sortedGroups = groupsList.sort((a, b) => a.name.localeCompare(b.name));
      const boardSettings = (tournament.settings as any) || {};
      const totalBoards = getTournamentBoardCount(sortedGroups, boardSettings, allMatches);

      if (boardNumber < 1 || boardNumber > totalBoards) {
        return res.status(404).json({
          message: `Board ${boardNumber} is no longer active for this tournament (${totalBoards} board${totalBoards === 1 ? "" : "s"} configured).`,
          boardRemoved: true,
        });
      }

      if (tournament.status === 'NOT_STARTED') {
        const preStartBoardRotation =
          boardSettings.groupScheduleMode === 'board_rotation' &&
          Number.isInteger(boardSettings.numberOfBoards) &&
          boardSettings.numberOfBoards > 0;
        let preStartGroupName = `Board ${boardNumber}`;
        if (tournament.type === 'MULTI_STAGE' || tournament.type === 'ROUND_ROBIN') {
          if (preStartBoardRotation) {
            const letterA = String.fromCharCode(65 + (boardNumber - 1) * 2);
            const letterB = String.fromCharCode(65 + (boardNumber - 1) * 2 + 1);
            preStartGroupName = `Groups ${letterA} & ${letterB}`;
          } else {
            const letter = String.fromCharCode(65 + (boardNumber - 1));
            preStartGroupName = `Group ${letter}`;
          }
        }
        return res.json({
          tournament,
          group: { id: 0, name: preStartGroupName },
          boardNumber,
          totalBoards,
          groupStageProgress: { total: 0, completed: 0, remaining: 0, isComplete: false },
          players: [],
          matches: [],
          accessToken: req.boardSession.accessToken,
        });
      }

      const isKnockoutOnly = sortedGroups.length === 0;
      const isBoardRotation = !isKnockoutOnly &&
        boardSettings.groupScheduleMode === 'board_rotation' &&
        boardSettings.numberOfBoards > 0 &&
        sortedGroups.length === boardSettings.numberOfBoards * 2;

      // Determine the primary group for this board.
      // Board rotation: two groups per board, Board K → groups[2K-2] and groups[2K-1].
      // Standard / knockout-only: one group per board (or synthetic group for KO-only).
      let group: { id: number; name: string };
      if (isKnockoutOnly) {
        group = { id: 0, name: `Board ${boardNumber}` };
      } else if (isBoardRotation) {
        const firstIdx = (boardNumber - 1) * 2;
        const g = sortedGroups[firstIdx];
        if (!g) return res.status(404).json({ message: "Board not found" });
        group = g;
      } else {
        const g = sortedGroups[boardNumber - 1];
        if (!g) return res.status(404).json({ message: "Board not found" });
        group = g;
      }

      // Determine which group-stage matches belong to this board.
      // Board rotation: all GROUP matches explicitly assigned boardNumber K.
      // Standard: matches for the primary group (with optional boardNumber override).
      let groupMatches: typeof allMatches;
      let guestGroupMatches: typeof allMatches;

      if (isBoardRotation) {
        groupMatches = allMatches.filter(
          match =>
            match.stage === 'GROUP' &&
            getEffectiveMatchBoardNumber(match, allMatches, sortedGroups, boardSettings) === boardNumber,
        );
        guestGroupMatches = [];
      } else {
        groupMatches = group.id !== 0
          ? allMatches.filter(m => m.groupId === group.id && (m.boardNumber === null || m.boardNumber === boardNumber))
          : [];
        guestGroupMatches = group.id !== 0
          ? allMatches.filter(m => m.stage === 'GROUP' && m.groupId !== group.id && m.boardNumber === boardNumber)
          : [];
      }

      const groupStageProgress = getGroupStageProgress(allMatches as any);
      const bronzeBlocksMainFinal = isMainFinalBlockedByBronze(
        allMatches as any,
        !!boardSettings.enableBronzeMedalMatch,
      );
      const knockoutBoardMatches = groupStageProgress.isComplete
        ? allMatches.filter(
            match =>
              match.stage !== 'GROUP' &&
              !(
                match.stage === 'KNOCKOUT' &&
                match.roundKey === 'F' &&
                match.status === 'PENDING' &&
                bronzeBlocksMainFinal
              ) &&
              getEffectiveMatchBoardNumber(match, allMatches, sortedGroups, boardSettings) === boardNumber,
          )
        : [];

      const boardMatches = [...groupMatches, ...guestGroupMatches, ...knockoutBoardMatches]
        .map(match => {
          if (match.stage === 'GROUP') {
            const isManualBoardOverride =
              !isBoardRotation &&
              group.id !== 0 &&
              match.groupId !== group.id &&
              match.boardNumber === boardNumber;
            return { ...match, isManualBoardOverride };
          }
          const defaultBoard = getDefaultMatchBoardNumber(
            match,
            allMatches,
            sortedGroups.length,
            boardSettings,
          );
          const effectiveBoard = match.boardNumber ?? getEffectiveMatchBoardNumber(
            match,
            allMatches,
            sortedGroups,
            boardSettings,
          );
          return {
            ...match,
            boardNumber: effectiveBoard,
            isManualBoardOverride: match.boardNumber != null && match.boardNumber !== defaultBoard,
          };
        });

      let groupMembershipPlayerIds: number[];
      if (isBoardRotation) {
        const firstIdx = (boardNumber - 1) * 2;
        const groupAId = sortedGroups[firstIdx]?.id;
        const groupBId = sortedGroups[firstIdx + 1]?.id;
        groupMembershipPlayerIds = allMemberships
          .filter(m => m.groupId === groupAId || m.groupId === groupBId)
          .map(m => m.playerId);
      } else {
        groupMembershipPlayerIds = group.id !== 0
          ? allMemberships.filter(m => m.groupId === group.id).map(m => m.playerId)
          : [];
      }
      const knockoutPlayerIds = knockoutBoardMatches
        .flatMap(m => [m.playerAId, m.playerBId].filter(Boolean)) as number[];
      const guestPlayerIds = guestGroupMatches
        .flatMap(m => [m.playerAId, m.playerBId].filter(Boolean)) as number[];
      const allRelevantPlayerIds = new Set([...groupMembershipPlayerIds, ...knockoutPlayerIds, ...guestPlayerIds]);
      const boardPlayers = playersList.filter(p => allRelevantPlayerIds.has(p.id));

      res.json({
        tournament,
        group,
        boardNumber,
        totalBoards,
        groupStageProgress,
        players: boardPlayers,
        matches: boardMatches,
        accessToken: req.cookies?.boardAccessToken,
      });
    } catch (err) {
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post('/api/scorer/matches/:matchId/start', isBoardAuthenticated, async (req: any, res) => {
    try {
      const matchId = parseInt(req.params.matchId);
      const { tournamentId, boardNumber } = req.boardSession;
      const result = await withBoardOperationLocks(tournamentId, [boardNumber], async () => {
        const [match, allMatches, groups, tournament] = await Promise.all([
          storage.getMatch(matchId),
          storage.getMatchesByTournamentId(tournamentId),
          storage.getGroupsByTournamentId(tournamentId),
          storage.getTournament(tournamentId),
        ]);
        if (!tournament || tournament.status === 'NOT_STARTED') {
          return { error: { status: 409, message: "Tournament has not started yet" } };
        }
        const totalBoardsForStart = getTournamentBoardCount(groups, tournament.settings as TournamentSettings, allMatches);
        if (boardNumber < 1 || boardNumber > totalBoardsForStart) {
          return { error: { status: 403, message: "This board is no longer configured for this tournament" } };
        }
        if (!match) return { error: { status: 404, message: "Match not found" } };
        if (match.tournamentId !== tournamentId) {
          return { error: { status: 403, message: "Match does not belong to this tournament" } };
        }
        if (match.status !== 'PENDING') {
          return { error: { status: 400, message: "Match is not in PENDING status" } };
        }
        if (!match.playerAId || !match.playerBId) {
          return { error: { status: 400, message: "Both players must be determined before starting the match" } };
        }

        if (match.stage !== 'GROUP' && !areAllGroupMatchesComplete(allMatches as any)) {
          return {
            error: {
              status: 409,
              message: "All group-stage matches must be completed before starting knockout matches",
            },
          };
        }

        const settings = (tournament?.settings || {}) as TournamentSettings;
        if (
          match.stage === 'KNOCKOUT' &&
          match.roundKey === 'F' &&
          isMainFinalBlockedByBronze(allMatches as any, !!settings.enableBronzeMedalMatch)
        ) {
          return {
            error: {
              status: 409,
              message: "Complete the Bronze Medal Match before starting the Main Final",
            },
          };
        }
        const effectiveBoard = getEffectiveMatchBoardNumber(match, allMatches, groups, settings);
        if (effectiveBoard !== boardNumber) {
          return { error: { status: 403, message: "Match is not assigned to this board" } };
        }

        if (
          match.stage !== 'GROUP' &&
          hasIncompleteKnockoutFeeders(match as any, allMatches as any)
        ) {
          return {
            error: {
              status: 400,
              message: "Complete the qualifying knockout matches before starting this match",
            },
          };
        }

        const activeMatch = allMatches.find(item =>
          item.id !== matchId &&
          item.status === 'IN_PROGRESS' &&
          getEffectiveMatchBoardNumber(item, allMatches, groups, settings) === boardNumber,
        );
        if (activeMatch) {
          return {
            error: {
              status: 409,
              message: "Another match is already in progress on this board",
            },
          };
        }

        const matchPlayerIds = new Set([match.playerAId, match.playerBId].filter(Boolean));
        const activePlayerConflict = allMatches.find(item =>
          item.id !== matchId &&
          item.status === 'IN_PROGRESS' &&
          ((item.playerAId !== null && matchPlayerIds.has(item.playerAId)) ||
            (item.playerBId !== null && matchPlayerIds.has(item.playerBId))),
        );
        if (activePlayerConflict) {
          return {
            error: {
              status: 409,
              message: "One of the players is already playing another match in progress",
            },
          };
        }

        const updated = await storage.updateMatch(matchId, {
          status: "IN_PROGRESS",
          scoreA: 0,
          scoreB: 0,
        });
        return { updated, tournament };
      });

      if (result.error) {
        return res.status(result.error.status).json({ message: result.error.message });
      }
      const updatedMatch = result.updated;
      const tournament = result.tournament;
      emitMatchUpdate(tournamentId, tournament?.shareToken || null, updatedMatch);
      emitBoardMatchUpdate(tournamentId, boardNumber, updatedMatch);

      res.json(updatedMatch);
    } catch (err) {
      console.error("Scorer match start error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post('/api/scorer/matches/:matchId/restart', isBoardAuthenticated, async (req: any, res) => {
    try {
      const matchId = parseInt(req.params.matchId);
      const match = await storage.getMatch(matchId);
      if (!match) return res.status(404).json({ message: "Match not found" });

      const { tournamentId, boardNumber } = req.boardSession;
      if (match.tournamentId !== tournamentId) {
        return res.status(403).json({ message: "Match does not belong to this tournament" });
      }

      if (match.status !== 'IN_PROGRESS') {
        return res.status(400).json({ message: "Only IN_PROGRESS matches can be restarted" });
      }

      const [allMatches, boardGroups, startTournament] = await Promise.all([
        storage.getMatchesByTournamentId(tournamentId),
        storage.getGroupsByTournamentId(tournamentId),
        storage.getTournament(tournamentId),
      ]);
      const sortedGroups = boardGroups.sort((a, b) => a.name.localeCompare(b.name));
      const boardGroup = sortedGroups.length > 0 ? sortedGroups[boardNumber - 1] : null;

      const isReassignedAway = match.stage === 'GROUP' && match.boardNumber !== null && match.boardNumber !== boardNumber;
      const isGroupMatch = boardGroup ? (match.groupId === boardGroup.id && !isReassignedAway) : false;
      const isGuestGroupMatch = match.stage === 'GROUP' &&
        !isGroupMatch &&
        getEffectiveMatchBoardNumber(
          match,
          allMatches,
          boardGroups,
          startTournament?.settings as TournamentSettings | undefined,
        ) === boardNumber;
      const isKnockoutOnBoard = match.stage !== 'GROUP' &&
        getEffectiveMatchBoardNumber(match, allMatches, boardGroups, startTournament?.settings as TournamentSettings | undefined) === boardNumber;

      if (!isGroupMatch && !isGuestGroupMatch && !isKnockoutOnBoard) {
        return res.status(403).json({ message: "Match is not assigned to this board" });
      }

      const updatedMatch = await storage.updateMatch(matchId, {
        status: "PENDING",
        scoreA: 0,
        scoreB: 0,
      });

      const tournament = await storage.getTournament(tournamentId);
      if (match.stage === 'KNOCKOUT' && match.roundKey === 'SF') {
        await syncBronzeMedalMatch(
          tournamentId,
          tournament?.settings as TournamentSettings | undefined,
          tournament?.shareToken || null,
        );
      }
      emitMatchUpdate(tournamentId, tournament?.shareToken || null, updatedMatch);
      emitBoardMatchUpdate(tournamentId, boardNumber, updatedMatch);

      res.json(updatedMatch);
    } catch (err) {
      console.error("Scorer match restart error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.put('/api/scorer/matches/:matchId', isBoardAuthenticated, async (req: any, res) => {
    try {
      const matchId = parseInt(req.params.matchId);
      const match = await storage.getMatch(matchId);
      if (!match) return res.status(404).json({ message: "Match not found" });

      const { tournamentId, boardNumber } = req.boardSession;
      if (match.tournamentId !== tournamentId) {
        return res.status(403).json({ message: "Match does not belong to this tournament" });
      }

      const scoreTournament = await storage.getTournament(tournamentId);
      if (match.stage !== 'GROUP') {
        const allScoreMatches = await storage.getMatchesByTournamentId(tournamentId);
        if (!areAllGroupMatchesComplete(allScoreMatches as any)) {
          return res.status(409).json({
            message: "All group-stage matches must be completed before scoring knockout matches",
          });
        }
        if (
          match.stage === 'KNOCKOUT' &&
          match.roundKey === 'F' &&
          isMainFinalBlockedByBronze(
            allScoreMatches as any,
            !!(scoreTournament?.settings as any)?.enableBronzeMedalMatch,
          )
        ) {
          return res.status(409).json({ message: "Complete the Bronze Medal Match before scoring the Main Final" });
        }
      }

      const { scoreA, scoreB } = req.body;
      if (typeof scoreA !== 'number' || typeof scoreB !== 'number') {
        return res.status(400).json({ message: "scoreA and scoreB are required" });
      }

      if (scoreA < (match.scoreA ?? 0) || scoreB < (match.scoreB ?? 0)) {
        return res.json(match);
      }

      if (match.status !== 'IN_PROGRESS') {
        if (match.status === 'COMPLETED' && match.scoreA === scoreA && match.scoreB === scoreB) {
          if (req.body.notes) {
            try {
              const noteValues = Object.fromEntries(
                Object.entries(req.body.notes).filter(([, v]: [string, any]) => v !== undefined)
              );
              if (Object.keys(noteValues).length > 0) {
                await storage.updateMatchNote(matchId, noteValues);
                console.log(`[NOTES] Saved notes for already-completed match ${matchId} on idempotent retry`);
              }
            } catch (noteError) {
              console.error(`[NOTES ERROR] Failed to save notes for match ${matchId} on idempotent retry:`, noteError);
            }
          }
          return res.json(match);
        }
        return res.status(400).json({ message: "Match must be IN_PROGRESS to update scores" });
      }

      const matchBestOf = match.bestOf || 3;
      const legsToWin = Math.ceil(matchBestOf / 2);
      const isFinished = scoreA >= legsToWin || scoreB >= legsToWin;

      let winnerId: number | null = null;
      let status: string = "IN_PROGRESS";
      if (isFinished) {
        status = "COMPLETED";
        if (scoreA > scoreB && match.playerAId) winnerId = match.playerAId;
        else if (scoreB > scoreA && match.playerBId) winnerId = match.playerBId;
      }

      const updatedMatch = await storage.updateMatch(matchId, {
        scoreA,
        scoreB,
        winnerId,
        status,
      });
      if (status === "COMPLETED") {
        clearLiveScoringCache(matchId);
      }

      if (req.body.notes) {
        try {
          const noteValues = Object.fromEntries(
            Object.entries(req.body.notes).filter(([, v]: [string, any]) => v !== undefined)
          );
          if (Object.keys(noteValues).length > 0) {
            await storage.updateMatchNote(matchId, noteValues);
            console.log(`[NOTES] Saved notes for match ${matchId} (status: ${status})`);
          }
        } catch (noteError) {
          console.error(`[NOTES ERROR] Failed to save notes for match ${matchId}:`, noteError);
        }
      }

      const tournament = await storage.getTournament(tournamentId);

      // === REACTIVE TOURNAMENT LOGIC ===
      if (status === "COMPLETED") {
        try {
          const allMatches = await storage.getMatchesByTournamentId(tournamentId);
          const settings = (tournament?.settings || {}) as any;
          const ptsWin = settings.pointsForWin ?? 2;
          const ptsLoss = settings.pointsForLoss ?? 0;

          if (match.stage === 'GROUP' && match.groupId) {
            const thisGroupMatches = allMatches.filter(m => m.stage === 'GROUP' && m.groupId === match.groupId);
            const thisGroupDone = thisGroupMatches.every(m => m.status === 'COMPLETED' || m.id === matchId);
            if (thisGroupDone) {
              await promoteGroupToKnockout({
                tournamentId,
                completedGroupId: match.groupId,
                currentMatchId: matchId,
                currentMatchWinnerId: winnerId,
                ptsWin,
                ptsLoss,
                shareToken: tournament?.shareToken || null,
                settings: tournament?.settings as TournamentSettings | undefined,
              });
            }
          } else if (match.stage === 'KNOCKOUT') {
            const knockoutMatches = await storage.getMatchesByTournamentId(tournamentId);
            const koOnly = knockoutMatches.filter(m => m.stage === 'KNOCKOUT');
            const isConsolationMatch = isConsolationRound(match.roundKey);
            const isBronzeMatch = isBronzeMedalMatch(match as any);
            const relevantKo = isThirdFourthPlaceRound(match.roundKey)
              ? koOnly.filter(m => isThirdFourthPlaceRound(m.roundKey))
              : match.roundKey.startsWith('TP_')
                ? koOnly.filter(m => m.roundKey.startsWith('TP_'))
                : koOnly.filter(m =>
                    !isConsolationRound(m.roundKey) && m.roundKey !== BRONZE_MEDAL_ROUND_KEY,
                  );
            const sorted = [...relevantKo].sort((a: any, b: any) => a.order - b.order);
            const roundKeys: string[] = [];
            for (const m of sorted) {
              if (!roundKeys.includes(m.roundKey)) roundKeys.push(m.roundKey);
            }

            if (isConsolationMatch) {
              await advanceThirdPlaceMatch(
                tournamentId,
                koOnly,
                matchId,
                winnerId,
                tournament?.shareToken || null,
              );
            } else if (!isBronzeMatch) {
              for (let r = 0; r < roundKeys.length - 1; r++) {
                const currentRKey = roundKeys[r];
                const nextRKey = roundKeys[r + 1];
                const currentRMatches = sorted.filter(m => m.roundKey === currentRKey);
                const nextRMatches = sorted.filter(m => m.roundKey === nextRKey);

                for (let i = 0; i < currentRMatches.length; i++) {
                  const m = currentRMatches[i];
                  const mWinnerId = m.winnerId;
                  const nextMatchIdx = Math.floor(i / 2);
                  const isTop = i % 2 === 0;

                  if (nextMatchIdx < nextRMatches.length) {
                    const nm = nextRMatches[nextMatchIdx];
                    const currentVal = isTop ? nm.playerAId : nm.playerBId;

                    if (currentVal !== mWinnerId) {
                      const nmUpdate: any = isTop ? { playerAId: mWinnerId || null } : { playerBId: mWinnerId || null };
                      nmUpdate.winnerId = null;
                      nmUpdate.status = 'PENDING';
                      nmUpdate.scoreA = 0;
                      nmUpdate.scoreB = 0;

                      const otherPId = isTop ? nm.playerBId : nm.playerAId;
                      if (!mWinnerId && !otherPId) {
                        nmUpdate.scorerId = null;
                        nmUpdate.scorerName = null;
                      } else {
                        const exclude = [mWinnerId, otherPId].filter(Boolean) as number[];
                        const scorer = await pickKnockoutScorer(tournamentId, exclude, null, nm.id);
                        if (scorer) {
                          nmUpdate.scorerId = scorer.scorerId;
                          nmUpdate.scorerName = scorer.scorerName;
                        } else {
                          nmUpdate.scorerId = null;
                          nmUpdate.scorerName = null;
                        }
                      }

                      const updatedNm = await storage.updateMatch(nm.id, nmUpdate);
                      const sIdx = sorted.findIndex(match => match.id === nm.id);
                      if (sIdx !== -1) sorted[sIdx] = updatedNm;

                      emitMatchUpdate(tournamentId, tournament?.shareToken || null, updatedNm);
                      if ((updatedNm as any).boardNumber) {
                        emitBoardMatchUpdate(tournamentId, (updatedNm as any).boardNumber, updatedNm);
                      }
                    }
                  }
                }
              }
            }
            if (!isConsolationMatch) {
              await syncBronzeMedalMatch(
                tournamentId,
                tournament?.settings as TournamentSettings | undefined,
                tournament?.shareToken || null,
              );
            }
          }

          await deduplicateRoundScorers(tournamentId, tournament?.shareToken || null);
        } catch (progressionError) {
          console.error("Progression error:", progressionError);
        }
      }

      // Auto-complete tournament when final match has a winner
      if (status === "COMPLETED" && winnerId) {
        try {
          const allMatchesCheck = await storage.getMatchesByTournamentId(tournamentId);
          const settings = (tournament?.settings || {}) as any;
          if (shouldCompleteTournament(
            allMatchesCheck as any,
            !!settings.enableThirdPlaceBracket,
            !!settings.enableBronzeMedalMatch,
            !!settings.enableThirdAndFourthPlaceBracket,
          )) {
            await storage.updateTournament(tournamentId, { status: "COMPLETED" });
          } else if (isConsolationRound(match.roundKey) && tournament?.status === "COMPLETED") {
            await storage.updateTournament(tournamentId, { status: "IN_PROGRESS" });
          }
        } catch (completeError) {
          console.error("Scorer auto-complete error (non-fatal):", completeError);
        }
      }

      // Emit AFTER all progression/DB writes are complete — broadcast to ALL boards
      emitMatchUpdate(tournamentId, tournament?.shareToken || null, updatedMatch);
      if (status === "COMPLETED") {
        const allGroups = await storage.getGroupsByTournamentId(tournamentId);
        for (let b = 1; b <= allGroups.length; b++) {
          emitBoardMatchUpdate(tournamentId, b, updatedMatch);
        }
      } else {
        emitBoardMatchUpdate(tournamentId, boardNumber, updatedMatch);
      }

      res.json(updatedMatch);
    } catch (err) {
      console.error("Scorer match update error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post('/api/scorer/matches/:matchId/leg-scoring', isBoardAuthenticated, async (req: any, res) => {
    try {
      const matchId = parseInt(req.params.matchId);
      const match = await storage.getMatch(matchId);
      if (!match) return res.status(404).json({ message: "Match not found" });

      const { tournamentId, boardNumber } = req.boardSession;
      if (match.tournamentId !== tournamentId) {
        return res.status(403).json({ message: "Match does not belong to this tournament" });
      }

      const tournament = await storage.getTournament(tournamentId);
      emitLegScoring(tournamentId, boardNumber, tournament?.shareToken || null, {
        matchId,
        ...req.body,
      });

      res.json({ success: true });
    } catch (err) {
      console.error("Scorer leg scoring error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get('/api/public/t/:shareToken/match/:matchId/notes', async (req, res) => {
    try {
      const { shareToken, matchId } = req.params;
      const mid = parseInt(matchId, 10);
      if (isNaN(mid)) return res.status(400).json({ message: "Invalid match ID" });

      const tournament = await storage.getTournamentByShareToken(shareToken);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      const match = await storage.getMatch(mid);
      if (!match || match.tournamentId !== tournament.id) return res.status(404).json({ message: "Match not found" });

      const note = await storage.getMatchNote(mid);
      res.json(note || null);
    } catch (err) {
      console.error("Public match notes error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // Board-specific public endpoint: returns data for a single group/board
  app.get('/api/public/t/:shareToken/board/:boardNumber', async (req, res) => {
    const { shareToken, boardNumber } = req.params;
    const boardNum = parseInt(boardNumber, 10);
    if (isNaN(boardNum) || boardNum < 1) return res.status(400).json({ message: "Invalid board number" });

    const tournament = await storage.getTournamentByShareToken(shareToken);
    if (!tournament) return res.status(404).json({ message: "Tournament not found" });

    const [playersList, groupsList, allMatches, allMemberships] = await Promise.all([
      storage.getPlayersByTournamentId(tournament.id),
      storage.getGroupsByTournamentId(tournament.id),
      storage.getMatchesByTournamentId(tournament.id),
      storage.getGroupMembershipsByTournamentId(tournament.id),
    ]);

    const sortedGroups = groupsList.sort((a, b) => a.name.localeCompare(b.name));
    const settings = (tournament.settings || {}) as TournamentSettings;
    const totalBoards = getTournamentBoardCount(sortedGroups, settings, allMatches);
    if (boardNum > totalBoards) {
      return res.status(404).json({ message: `Board ${boardNum} not found. This tournament has ${totalBoards} board(s).` });
    }
    const boardGroups = sortedGroups.filter(group =>
      getEffectiveMatchBoardNumber(
        { id: -1, stage: 'GROUP', roundKey: '', order: -1, groupId: group.id, boardNumber: null },
        allMatches,
        sortedGroups,
        settings,
      ) === boardNum,
    );
    const group = boardGroups[0] || { id: 0, name: `Board ${boardNum}` };
    const groupMatches = allMatches.filter(
      match =>
        match.stage === 'GROUP' &&
        getEffectiveMatchBoardNumber(match, allMatches, sortedGroups, settings) === boardNum,
    );
    const groupStageProgress = getGroupStageProgress(allMatches as any);
    const knockoutBoardMatches = groupStageProgress.isComplete
      ? allMatches.filter(
          match =>
            match.stage !== 'GROUP' &&
            getEffectiveMatchBoardNumber(match, allMatches, sortedGroups, settings) === boardNum,
        )
      : [];
    const boardMatches = [...groupMatches, ...knockoutBoardMatches];

    const boardGroupIds = new Set(boardGroups.map(boardGroup => boardGroup.id));
    const groupMembershipPlayerIds = allMemberships
      .filter(m => boardGroupIds.has(m.groupId))
      .map(m => m.playerId);
    const knockoutPlayerIds = knockoutBoardMatches.flatMap(m => [m.playerAId, m.playerBId].filter(Boolean)) as number[];
    const groupMatchPlayerIds = groupMatches.flatMap(match =>
      [match.playerAId, match.playerBId].filter(Boolean),
    ) as number[];
    const allRelevantPlayerIds = new Set([
      ...groupMembershipPlayerIds,
      ...groupMatchPlayerIds,
      ...knockoutPlayerIds,
    ]);
    const boardPlayers = playersList.filter(p => allRelevantPlayerIds.has(p.id));

    res.json({
      tournament,
      group,
      boardNumber: boardNum,
      totalBoards,
      groupStageProgress,
      players: boardPlayers,
      matches: boardMatches,
    });
  });

  // === LEAGUE ROUTES ===

  app.get("/api/leagues", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const leaguesList = await storage.getLeaguesByUserId(userId);
    res.json(leaguesList);
  });

  app.post("/api/leagues", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const { name, startDate, endDate } = req.body;
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ message: "League name is required" });
    }
    const shareToken = randomBytes(16).toString('hex');
    const league = await storage.createLeague({
      userId,
      name: name.trim(),
      startDate: startDate || null,
      endDate: endDate || null,
      shareToken,
    });
    res.json(league);
  });

  app.put("/api/leagues/:id", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const leagueId = parseInt(req.params.id);
    const league = await storage.getLeague(leagueId);
    if (!league || league.userId !== userId) return res.status(404).json({ message: "League not found" });
    const { name, startDate, endDate, promotionCount, relegationCount } = req.body;
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ message: "League name is required" });
    }
    const updateData: any = { name: name.trim() };
    if (startDate !== undefined) updateData.startDate = startDate || null;
    if (endDate !== undefined) updateData.endDate = endDate || null;
    if (promotionCount !== undefined) updateData.promotionCount = Math.max(0, parseInt(promotionCount) || 0);
    if (relegationCount !== undefined) updateData.relegationCount = Math.max(0, parseInt(relegationCount) || 0);
    const updated = await storage.updateLeague(leagueId, updateData);
    res.json(updated);
  });

  app.delete("/api/leagues/:id", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const leagueId = parseInt(req.params.id);
    const league = await storage.getLeague(leagueId);
    if (!league || league.userId !== userId) return res.status(404).json({ message: "League not found" });
    await storage.deleteLeague(leagueId);
    res.json({ success: true });
  });

  app.get("/api/leagues/:id/standings", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const leagueId = parseInt(req.params.id);
    const league = await storage.getLeague(leagueId);
    if (!league || league.userId !== userId) return res.status(404).json({ message: "League not found" });

    const leagueTournaments = await storage.getTournamentsByLeagueId(leagueId);

    const playerAgg: Record<string, { name: string; points: number; legsWon: number; legsLost: number; tournaments: number; wins: number }> = {};

    for (const t of leagueTournaments) {
      if (t.status === "NOT_STARTED") continue;
      const allMatches = await storage.getMatchesByTournamentId(t.id);
      const playersList = await storage.getPlayersByTournamentId(t.id);
      const byePlayerIds = new Set(playersList.filter(p => isByePlayer(p)).map(p => p.id));
      const completedMatches = allMatches.filter(m => m.status === 'COMPLETED');
      const finalMatch = completedMatches.find(m => m.roundKey === 'F' || m.stage === 'GRAND_FINAL');

      for (const player of playersList) {
        if (isByePlayer(player)) continue;
        const playerMatches = completedMatches.filter(m => m.playerAId === player.id || m.playerBId === player.id);
        const realPlayerMatches = playerMatches.filter(match =>
          match.playerAId !== null &&
          match.playerBId !== null &&
          !byePlayerIds.has(match.playerAId) &&
          !byePlayerIds.has(match.playerBId),
        );

        if (realPlayerMatches.length === 0) continue;

        const key = player.name.replace(/\s+/g, ' ').toLowerCase().trim();
        if (!playerAgg[key]) {
          playerAgg[key] = { name: player.name, points: 0, legsWon: 0, legsLost: 0, tournaments: 0, wins: 0 };
        }

        // Bronze determines placement, not league table tie-break totals.
        // Skip bye matches so automatically awarded BYE legs never feed into annual league totals.
        realPlayerMatches
          .filter(match => match.roundKey !== BRONZE_MEDAL_ROUND_KEY)
          .forEach(m => {
            const isA = m.playerAId === player.id;
            playerAgg[key].legsWon += isA ? (m.scoreA || 0) : (m.scoreB || 0);
            playerAgg[key].legsLost += isA ? (m.scoreB || 0) : (m.scoreA || 0);
          });

        playerAgg[key].points += getTournamentLeaguePoints(
          player.id,
          allMatches,
          !!(t.settings as any)?.enableBronzeMedalMatch,
          (t.settings as any)?.consolationPointsPolicy ?? "legacy",
        );
        playerAgg[key].tournaments += 1;
        if (finalMatch?.winnerId === player.id) playerAgg[key].wins += 1;
      }
    }

    const manualResults = await storage.getLeagueManualResults(leagueId);
    const manualTournamentsByPlayer: Record<string, Set<string>> = {};
    for (const mr of manualResults) {
      const key = mr.playerName.replace(/\s+/g, ' ').toLowerCase().trim();
      if (!playerAgg[key]) {
        playerAgg[key] = { name: mr.playerName, points: 0, legsWon: 0, legsLost: 0, tournaments: 0, wins: 0 };
      }
      playerAgg[key].points += mr.points;
      playerAgg[key].legsWon += mr.legsWon;
      playerAgg[key].legsLost += mr.legsLost;
      if (!manualTournamentsByPlayer[key]) manualTournamentsByPlayer[key] = new Set();
      manualTournamentsByPlayer[key].add(mr.tournamentLabel.toLowerCase().trim());
    }
    for (const [key, labels] of Object.entries(manualTournamentsByPlayer)) {
      if (playerAgg[key]) playerAgg[key].tournaments += labels.size;
    }

    const standings = Object.values(playerAgg).sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      if (b.legsWon !== a.legsWon) return b.legsWon - a.legsWon;
      const diffA = a.legsWon - a.legsLost;
      const diffB = b.legsWon - b.legsLost;
      if (diffB !== diffA) return diffB - diffA;
      return b.tournaments - a.tournaments;
    });

    const hasConsolationPoints = leagueTournaments.some(
      t => (t.settings as any)?.consolationPointsPolicy === "v2",
    );
    const hasHistoricalLegacyTournaments = leagueTournaments.some(
      t => (t.settings as any)?.consolationPointsPolicy !== "v2",
    );

    res.json({
      league,
      tournaments: leagueTournaments.map(t => ({ id: t.id, name: t.name, status: t.status })),
      pointsSummary: {
        hasConsolationPoints,
        hasHistoricalLegacyTournaments,
      },
      standings: standings.map((s, i) => ({
        position: i + 1,
        name: s.name,
        wins: s.wins,
        points: s.points,
        legsWon: s.legsWon,
        legsLost: s.legsLost,
        legDifference: s.legsWon - s.legsLost,
        tournaments: s.tournaments,
      })),
      shareToken: league.shareToken,
    });
  });

  app.get("/api/leagues/:id/manual-results", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const leagueId = parseInt(req.params.id);
    const league = await storage.getLeague(leagueId);
    if (!league || league.userId !== userId) return res.status(404).json({ message: "League not found" });
    const results = await storage.getLeagueManualResults(leagueId);
    res.json(results);
  });

  app.post("/api/leagues/:id/manual-results", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const leagueId = parseInt(req.params.id);
    const league = await storage.getLeague(leagueId);
    if (!league || league.userId !== userId) return res.status(404).json({ message: "League not found" });

    const { playerName, tournamentLabel, points, legsWon, legsLost } = req.body;
    if (!playerName || !tournamentLabel) return res.status(400).json({ message: "Player name and tournament label are required" });

    const result = await storage.createLeagueManualResult({
      leagueId,
      playerName: String(playerName).trim(),
      tournamentLabel: String(tournamentLabel).trim(),
      points: Math.max(0, parseInt(points) || 0),
      legsWon: Math.max(0, parseInt(legsWon) || 0),
      legsLost: Math.max(0, parseInt(legsLost) || 0),
    });
    res.json(result);
  });

  app.delete("/api/leagues/:id/manual-results/:resultId", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const leagueId = parseInt(req.params.id);
    const league = await storage.getLeague(leagueId);
    if (!league || league.userId !== userId) return res.status(404).json({ message: "League not found" });
    const allResults = await storage.getLeagueManualResults(leagueId);
    const resultId = parseInt(req.params.resultId);
    const result = allResults.find(r => r.id === resultId);
    if (!result) return res.status(404).json({ message: "Result not found" });
    await storage.deleteLeagueManualResult(resultId);
    res.json({ success: true });
  });

  app.put("/api/tournaments/:id/league", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const tournamentId = parseInt(req.params.id);
    const tournament = await storage.getTournament(tournamentId);
    if (!tournament || tournament.userId !== userId) return res.status(404).json({ message: "Tournament not found" });

    const { leagueId } = req.body;
    if (leagueId !== null && leagueId !== undefined) {
      const league = await storage.getLeague(leagueId);
      if (!league || league.userId !== userId) return res.status(400).json({ message: "League not found" });
    }

    const updated = await storage.updateTournament(tournamentId, { leagueId: leagueId || null });
    res.json(updated);
  });

  app.get("/api/leagues/:id/player-matches", isAuthenticated, async (req, res) => {
    const userId = (req.user as any).id;
    const leagueId = parseInt(req.params.id);
    const league = await storage.getLeague(leagueId);
    if (!league || league.userId !== userId) return res.status(404).json({ message: "League not found" });

    const leagueTournaments = await storage.getTournamentsByLeagueId(leagueId);
    const playerMatches: Record<string, Array<{
      tournamentName: string;
      tournamentId: number;
      eventDate: string | null;
      opponent: string;
      scoreFor: number;
      scoreAgainst: number;
      won: boolean;
      stage: string;
      roundKey: string;
      bestOf: number;
      stats: {
        threeDartAvg: string | null;
        checkoutPct: string | null;
        highestFinish: number | null;
        highestVisit: number | null;
        ton80s: number | null;
        ton40s: number | null;
        tons: number | null;
      } | null;
    }>> = {};

    for (const t of leagueTournaments) {
      const allMatches = await storage.getMatchesByTournamentId(t.id);
      const playersList = await storage.getPlayersByTournamentId(t.id);
      const completedMatches = allMatches.filter(m => m.status === 'COMPLETED');

      const matchNoteMap: Record<number, any> = {};
      for (const m of completedMatches) {
        const note = await storage.getMatchNote(m.id);
        if (note) matchNoteMap[m.id] = note;
      }

      for (const player of playersList) {
        const key = player.name.replace(/\s+/g, ' ').toLowerCase().trim();
        if (!playerMatches[key]) playerMatches[key] = [];

        const pMatches = completedMatches.filter(m => m.playerAId === player.id || m.playerBId === player.id);

        pMatches.forEach(m => {
          const isA = m.playerAId === player.id;
          const opponent = isA ? m.playerB : m.playerA;
          const note = matchNoteMap[m.id];
          let stats = null;
          if (note) {
            const totalVisits = isA ? note.totalVisitsA : note.totalVisitsB;
            const totalScored = isA ? note.totalScoredA : note.totalScoredB;
            const checkoutAttempts = isA ? note.checkoutAttemptsA : note.checkoutAttemptsB;
            const checkoutSuccess = isA ? note.checkoutSuccessA : note.checkoutSuccessB;
            stats = {
              // 3-dart avg = totalScored / totalVisits (each visit = 3 darts, so no extra *3 needed)
              threeDartAvg: totalVisits > 0 ? (totalScored / totalVisits).toFixed(1) : null,
              checkoutPct: checkoutAttempts > 0 ? ((checkoutSuccess / checkoutAttempts) * 100).toFixed(1) : null,
              highestFinish: isA ? note.highestFinishA : note.highestFinishB,
              highestVisit: isA ? note.highestVisitA : note.highestVisitB,
              ton80s: isA ? note.ton80sA : note.ton80sB,
              ton40s: isA ? note.ton40sA : note.ton40sB,
              tons: isA ? note.tonsA : note.tonsB,
            };
          }

          playerMatches[key].push({
            tournamentName: t.name,
            tournamentId: t.id,
            eventDate: t.eventDate || null,
            opponent: opponent?.name || 'Unknown',
            scoreFor: isA ? (m.scoreA || 0) : (m.scoreB || 0),
            scoreAgainst: isA ? (m.scoreB || 0) : (m.scoreA || 0),
            won: m.winnerId === player.id,
            stage: m.stage,
            roundKey: m.roundKey,
            bestOf: m.bestOf,
            stats,
          });
        });
      }
    }

    res.json(playerMatches);
  });

  // === PUBLIC LEAGUE ENDPOINT ===
  app.get("/api/public/league/:shareToken", async (req, res) => {
    const t0 = Date.now();
    const { shareToken } = req.params;
    const league = await storage.getLeagueByShareToken(shareToken);
    if (!league) return res.status(404).json({ message: "League not found" });

    const leagueTournaments = await storage.getTournamentsByLeagueId(league.id);

    const playerAgg: Record<string, { name: string; points: number; legsWon: number; legsLost: number; tournaments: number; wins: number }> = {};
    const playerMatches: Record<string, Array<{
      tournamentName: string;
      tournamentId: number;
      eventDate: string | null;
      opponent: string;
      scoreFor: number;
      scoreAgainst: number;
      won: boolean;
      stage: string;
      roundKey: string;
      bestOf: number;
      stats: {
        threeDartAvg: string | null;
        checkoutPct: string | null;
        highestFinish: number | null;
        highestVisit: number | null;
        ton80s: number | null;
        ton40s: number | null;
        tons: number | null;
      } | null;
    }>> = {};

    for (const t of leagueTournaments) {
      if (t.status === "NOT_STARTED") continue;
      const tT = Date.now();
      const [allMatches, playersList] = await Promise.all([
        storage.getMatchesByTournamentId(t.id),
        storage.getPlayersByTournamentId(t.id),
      ]);
      const byePlayerIds = new Set(playersList.filter(p => isByePlayer(p)).map(p => p.id));
      const completedMatches = allMatches.filter(m => m.status === 'COMPLETED');
      const finalMatch = completedMatches.find(m => m.roundKey === 'F' || m.stage === 'GRAND_FINAL');

      const tNotes = Date.now();
      const notesList = await storage.getMatchNotesByMatchIds(completedMatches.map(m => m.id));
      const matchNoteMap: Record<number, any> = {};
      for (const note of notesList) {
        matchNoteMap[note.matchId] = note;
      }
      console.log(`[perf] league ${league.id} tournament ${t.id} fetch=${Date.now() - tT}ms notes(${completedMatches.length})=${Date.now() - tNotes}ms`);

      for (const player of playersList) {
        if (isByePlayer(player)) continue;
        const pMatches = completedMatches.filter(m =>
          (m.playerAId === player.id || m.playerBId === player.id) &&
          m.playerAId !== null &&
          m.playerBId !== null &&
          !byePlayerIds.has(m.playerAId) &&
          !byePlayerIds.has(m.playerBId),
        );

        if (pMatches.length === 0) continue;

        const key = player.name.replace(/\s+/g, ' ').toLowerCase().trim();
        if (!playerAgg[key]) {
          playerAgg[key] = { name: player.name, points: 0, legsWon: 0, legsLost: 0, tournaments: 0, wins: 0 };
        }
        if (!playerMatches[key]) playerMatches[key] = [];

        pMatches.forEach(m => {
          if (m.playerAId === null || m.playerBId === null) return;
          const isA = m.playerAId === player.id;
          // Keep the match visible in history while excluding it from league rankings.
          if (m.roundKey !== BRONZE_MEDAL_ROUND_KEY) {
            playerAgg[key].legsWon += isA ? (m.scoreA || 0) : (m.scoreB || 0);
            playerAgg[key].legsLost += isA ? (m.scoreB || 0) : (m.scoreA || 0);
          }

          const opponent = isA ? m.playerB : m.playerA;
          const note = matchNoteMap[m.id];
          let stats = null;
          if (note) {
            const totalVisits = isA ? note.totalVisitsA : note.totalVisitsB;
            const totalScored = isA ? note.totalScoredA : note.totalScoredB;
            const checkoutAttempts = isA ? note.checkoutAttemptsA : note.checkoutAttemptsB;
            const checkoutSuccess = isA ? note.checkoutSuccessA : note.checkoutSuccessB;
            stats = {
              // 3-dart avg = totalScored / totalVisits (each visit = 3 darts, so no extra *3 needed)
              threeDartAvg: totalVisits > 0 ? (totalScored / totalVisits).toFixed(1) : null,
              checkoutPct: checkoutAttempts > 0 ? ((checkoutSuccess / checkoutAttempts) * 100).toFixed(1) : null,
              highestFinish: isA ? note.highestFinishA : note.highestFinishB,
              highestVisit: isA ? note.highestVisitA : note.highestVisitB,
              ton80s: isA ? note.ton80sA : note.ton80sB,
              ton40s: isA ? note.ton40sA : note.ton40sB,
              tons: isA ? note.tonsA : note.tonsB,
            };
          }

          playerMatches[key].push({
            tournamentName: t.name,
            tournamentId: t.id,
            eventDate: t.eventDate || null,
            opponent: opponent?.name || 'Unknown',
            scoreFor: isA ? (m.scoreA || 0) : (m.scoreB || 0),
            scoreAgainst: isA ? (m.scoreB || 0) : (m.scoreA || 0),
            won: m.winnerId === player.id,
            stage: m.stage,
            roundKey: m.roundKey,
            bestOf: m.bestOf,
            stats,
          });
        });

        playerAgg[key].points += getTournamentLeaguePoints(
          player.id,
          allMatches,
          !!(t.settings as any)?.enableBronzeMedalMatch,
          (t.settings as any)?.consolationPointsPolicy ?? "legacy",
        );
        playerAgg[key].tournaments += 1;
        if (finalMatch?.winnerId === player.id) playerAgg[key].wins += 1;
      }
    }
    console.log(`[perf] league ${league.id} tournament loop done=${Date.now() - t0}ms`);

    const manualResults = await storage.getLeagueManualResults(league.id);
    const manualTournamentsByPlayer: Record<string, Set<string>> = {};
    for (const mr of manualResults) {
      const key = mr.playerName.replace(/\s+/g, ' ').toLowerCase().trim();
      if (!playerAgg[key]) {
        playerAgg[key] = { name: mr.playerName, points: 0, legsWon: 0, legsLost: 0, tournaments: 0, wins: 0 };
      }
      playerAgg[key].points += mr.points;
      playerAgg[key].legsWon += mr.legsWon;
      playerAgg[key].legsLost += mr.legsLost;
      if (!manualTournamentsByPlayer[key]) manualTournamentsByPlayer[key] = new Set();
      manualTournamentsByPlayer[key].add(mr.tournamentLabel.toLowerCase().trim());
    }
    for (const [key, labels] of Object.entries(manualTournamentsByPlayer)) {
      if (playerAgg[key]) playerAgg[key].tournaments += labels.size;
    }
    console.log(`[perf] league ${league.id} manual results applied=${Date.now() - t0}ms`);

    const standings = Object.values(playerAgg).sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      if (b.legsWon !== a.legsWon) return b.legsWon - a.legsWon;
      const diffA = a.legsWon - a.legsLost;
      const diffB = b.legsWon - b.legsLost;
      if (diffB !== diffA) return diffB - diffA;
      return b.tournaments - a.tournaments;
    });

    console.log(`[perf] GET /api/public/league/${shareToken} total=${Date.now() - t0}ms tournaments=${leagueTournaments.length}`);

    const hasConsolationPoints = leagueTournaments.some(
      t => (t.settings as any)?.consolationPointsPolicy === "v2",
    );
    const hasHistoricalLegacyTournaments = leagueTournaments.some(
      t => (t.settings as any)?.consolationPointsPolicy !== "v2",
    );

    res.json({
      league: {
        name: league.name,
        startDate: league.startDate,
        endDate: league.endDate,
        promotionCount: league.promotionCount,
        relegationCount: league.relegationCount,
      },
      tournaments: leagueTournaments.map(t => ({ id: t.id, name: t.name, status: t.status, eventDate: t.eventDate })),
      pointsSummary: {
        hasConsolationPoints,
        hasHistoricalLegacyTournaments,
      },
      standings: standings.map((s, i) => ({
        position: i + 1,
        name: s.name,
        wins: s.wins,
        points: s.points,
        legsWon: s.legsWon,
        legsLost: s.legsLost,
        legDifference: s.legsWon - s.legsLost,
        tournaments: s.tournaments,
      })),
      playerMatches,
    });
  });

  function getRoundLabel(roundKey: string): string {
    const labels: Record<string, string> = {
      QF: "Quarter Final",
      SF: "Semi Final",
      BRONZE: "Bronze Medal Match",
      F: "Final",
      GF: "Grand Final",
      group: "Group Stage",
      R64: "Round of 64",
      R32: "Round of 32",
      R16: "Round of 16",
      TP_QF: "3rd Place Quarter Final",
      TP_SF: "3rd Place Semi Final",
      TP_F: "3rd Place Final",
      T34_R16: "3rd & 4th Place Round of 16",
      T34_QF: "3rd & 4th Place Quarter Final",
      T34_SF: "3rd & 4th Place Semi Final",
      T34_F: "3rd & 4th Place Final",
    };
    return labels[roundKey] || roundKey;
  }

  function getFormatLabel(bestOf: number | null | undefined): string {
    if (!bestOf) return "Match";
    return `First to ${Math.ceil(bestOf / 2)}`;
  }

  app.get('/api/matches/:matchId/live', async (req, res) => {
    try {
      const matchId = parseInt(req.params.matchId, 10);
      if (isNaN(matchId)) return res.status(400).json({ message: "Invalid match ID" });

      const match = await storage.getMatch(matchId);
      if (!match) return res.status(404).json({ message: "Match not found" });

      const tournament = await storage.getTournament(match.tournamentId);
      const players = await storage.getPlayersByTournamentId(match.tournamentId);

      const playerA = match.playerAId ? players.find(p => p.id === match.playerAId) || null : null;
      const playerB = match.playerBId ? players.find(p => p.id === match.playerBId) || null : null;

      const liveData = liveScoringCache.get(matchId) || null;

      const allTournamentMatches = await storage.getMatchesByTournamentId(match.tournamentId);
      const roundMatches = allTournamentMatches
        .filter(m => m.roundKey === match.roundKey)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      const matchNumber = roundMatches.findIndex(m => m.id === match.id) + 1;

      const nextMatchId = match.status === 'COMPLETED'
        ? (allTournamentMatches.find(m => m.status === 'IN_PROGRESS')?.id ?? null)
        : null;

      res.json({
        matchId: match.id,
        status: match.status,
        tournamentName: tournament?.name || "Tournament",
        roundLabel: getRoundLabel(match.roundKey || ""),
        formatLabel: getFormatLabel(match.bestOf),
        bestOf: match.bestOf,
        matchNumber,
        useSets: !!(tournament?.settings as any)?.useSets,
        winnerId: match.winnerId ?? null,
        nextMatchId,
        playerA: playerA ? { id: playerA.id, name: playerA.name } : null,
        playerB: playerB ? { id: playerB.id, name: playerB.name } : null,
        scoreA: match.scoreA || 0,
        scoreB: match.scoreB || 0,
        live: liveData ? {
          remainingA: liveData.remainingA,
          remainingB: liveData.remainingB,
          currentThrower: liveData.currentThrower,
          legStartingThrower: liveData.legStartingThrower ?? null,
          legsWonA: liveData.legsWonA,
          legsWonB: liveData.legsWonB,
          avgA: liveData.avgA,
          avgB: liveData.avgB,
          lastScoreA: liveData.lastScoreA ?? null,
          lastScoreB: liveData.lastScoreB ?? null,
          dartsA: liveData.dartsA,
          dartsB: liveData.dartsB,
        } : null,
      });
    } catch (err) {
      console.error("Live overlay error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // Board-stable public live overlay endpoint — works before tournament starts (WAITING/idle)
  // and automatically tracks the live / most recently completed match on this board.
  app.get('/api/tournaments/:id/boards/:boardNumber/live', async (req, res) => {
    try {
      const tournamentId = parseInt(req.params.id, 10);
      const boardNumber = parseInt(req.params.boardNumber, 10);
      if (isNaN(tournamentId) || isNaN(boardNumber) || boardNumber < 1) {
        return res.status(400).json({ message: "Invalid tournament or board number" });
      }

      const tournament = await storage.getTournament(tournamentId);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      const [playersList, groupsList, allMatches] = await Promise.all([
        storage.getPlayersByTournamentId(tournamentId),
        storage.getGroupsByTournamentId(tournamentId),
        storage.getMatchesByTournamentId(tournamentId),
      ]);

      const sortedGroups = groupsList.sort((a, b) => a.name.localeCompare(b.name));
      const settings = (tournament.settings || {}) as TournamentSettings;
      const totalBoards = getTournamentBoardCount(sortedGroups, settings, allMatches);

      if (tournament.status === "NOT_STARTED" || allMatches.length === 0) {
        return res.json({
          matchId: null,
          status: "WAITING",
          tournamentStatus: tournament.status,
          tournamentName: tournament.name,
          boardNumber,
          totalBoards,
          roundLabel: `Board ${boardNumber}`,
          formatLabel: "Waiting for tournament to start",
          bestOf: 0,
          matchNumber: 0,
          useSets: !!(settings as any)?.useSets,
          winnerId: null,
          nextMatchId: null,
          playerA: null,
          playerB: null,
          scoreA: 0,
          scoreB: 0,
          live: null,
        });
      }

      const boardMatches = allMatches.filter(
        m => getEffectiveMatchBoardNumber(m, allMatches, sortedGroups, settings) === boardNumber,
      );

      // Priority:
      // 1. Active IN_PROGRESS match on this board (prefer one with live scoring cache)
      // 2. Most recently COMPLETED match on this board (for winner panel)
      // 3. Otherwise WAITING (transparent idle state)
      const inProgressMatches = boardMatches.filter(m => m.status === "IN_PROGRESS");
      const activeMatch =
        inProgressMatches.find(m => liveScoringCache.has(m.id)) ||
        inProgressMatches[0] ||
        null;

      let targetMatch = activeMatch;
      if (!targetMatch) {
        const completedOnBoard = boardMatches
          .filter(m => m.status === "COMPLETED" && m.playerAId && m.playerBId)
          .filter(m => {
            const pA = playersList.find(p => p.id === m.playerAId);
            const pB = playersList.find(p => p.id === m.playerBId);
            return !isByePlayer(pA) && !isByePlayer(pB);
          })
          .sort((a, b) => (b.order ?? 0) - (a.order ?? 0) || b.id - a.id);
        targetMatch = completedOnBoard[0] || null;
      }

      if (!targetMatch) {
        return res.json({
          matchId: null,
          status: "WAITING",
          tournamentStatus: tournament.status,
          tournamentName: tournament.name,
          boardNumber,
          totalBoards,
          roundLabel: `Board ${boardNumber}`,
          formatLabel: "Match",
          bestOf: 0,
          matchNumber: 0,
          useSets: !!(settings as any)?.useSets,
          winnerId: null,
          nextMatchId: null,
          playerA: null,
          playerB: null,
          scoreA: 0,
          scoreB: 0,
          live: null,
        });
      }

      const playerA = targetMatch.playerAId ? playersList.find(p => p.id === targetMatch.playerAId) || null : null;
      const playerB = targetMatch.playerBId ? playersList.find(p => p.id === targetMatch.playerBId) || null : null;
      const liveData = liveScoringCache.get(targetMatch.id) || null;

      const roundMatches = allMatches
        .filter(m => m.roundKey === targetMatch.roundKey)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      const matchNumber = roundMatches.findIndex(m => m.id === targetMatch.id) + 1;

      res.json({
        matchId: targetMatch.id,
        status: targetMatch.status,
        tournamentStatus: tournament.status,
        tournamentName: tournament.name,
        boardNumber,
        totalBoards,
        roundLabel: getRoundLabel(targetMatch.roundKey || ""),
        formatLabel: getFormatLabel(targetMatch.bestOf),
        bestOf: targetMatch.bestOf,
        matchNumber,
        useSets: !!(settings as any)?.useSets,
        winnerId: targetMatch.winnerId ?? null,
        nextMatchId: null,
        playerA: playerA ? { id: playerA.id, name: playerA.name } : null,
        playerB: playerB ? { id: playerB.id, name: playerB.name } : null,
        scoreA: targetMatch.scoreA || 0,
        scoreB: targetMatch.scoreB || 0,
        live: liveData ? {
          remainingA: liveData.remainingA,
          remainingB: liveData.remainingB,
          currentThrower: liveData.currentThrower,
          legStartingThrower: liveData.legStartingThrower ?? null,
          legsWonA: liveData.legsWonA,
          legsWonB: liveData.legsWonB,
          avgA: liveData.avgA,
          avgB: liveData.avgB,
          lastScoreA: liveData.lastScoreA ?? null,
          lastScoreB: liveData.lastScoreB ?? null,
          dartsA: liveData.dartsA,
          dartsB: liveData.dartsB,
        } : null,
      });
    } catch (err) {
      console.error("Board live overlay error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // === BOARD OVERLAY SETTINGS ===

  app.get('/api/tournaments/:id/board-overlay-settings/:boardNumber', async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const tournamentId = parseInt(req.params.id, 10);
      const boardNumber = parseInt(req.params.boardNumber, 10);
      if (isNaN(tournamentId) || isNaN(boardNumber)) return res.status(400).json({ message: "Invalid parameters" });
      const tournament = await storage.getTournament(tournamentId);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });
      const row = await storage.getBoardOverlaySettings(tournamentId, boardNumber);
      res.json(row?.settings ?? {});
    } catch (err) {
      console.error("GET board overlay settings error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  app.put('/api/tournaments/:id/board-overlay-settings/:boardNumber', async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const tournamentId = parseInt(req.params.id, 10);
      const boardNumber = parseInt(req.params.boardNumber, 10);
      if (isNaN(tournamentId) || isNaN(boardNumber)) return res.status(400).json({ message: "Invalid parameters" });
      const tournament = await storage.getTournament(tournamentId);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });
      if (!(await isAuthorizedForTournament(tournament, (req.user as any).id, !!(req.user as any).isSuperUser))) return res.status(401).json({ message: "Unauthorized" });
      const settings = req.body;
      if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) {
        return res.status(400).json({ message: "Settings must be an object" });
      }
      const row = await storage.upsertBoardOverlaySettings(tournamentId, boardNumber, settings);
      res.json(row.settings);
    } catch (err) {
      console.error("PUT board overlay settings error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // Public endpoint — no auth required (used by OBS browser source)
  app.get('/api/tournaments/:id/boards/:boardNumber/last-completed-match', async (req, res) => {
    try {
      const tournamentId = parseInt(req.params.id, 10);
      const boardNumber = parseInt(req.params.boardNumber, 10);
      if (isNaN(tournamentId) || isNaN(boardNumber)) return res.status(400).json({ message: "Invalid parameters" });

      const tournament = await storage.getTournament(tournamentId);
      if (!tournament) return res.status(404).json({ message: "Tournament not found" });

      const allMatches = await storage.getMatchesByTournamentId(tournamentId);
      const completedMatches = allMatches.filter(m => m.status === 'COMPLETED');

      // Try direct boardNumber field first (covers board_rotation group matches + knockout)
      let candidates = completedMatches.filter(m => (m as any).boardNumber === boardNumber);

      // Fallback: group-based assignment (non-board-rotation: group at index boardNumber-1)
      if (candidates.length === 0) {
        const groups = await storage.getGroupsByTournamentId(tournamentId);
        const sortedGroups = [...groups].sort((a, b) => a.name.localeCompare(b.name));
        const group = sortedGroups[boardNumber - 1];
        if (group) {
          candidates = completedMatches.filter(m => m.groupId === group.id);
        }
      }

      // Most recently completed = highest id
      candidates.sort((a, b) => b.id - a.id);
      const match = candidates[0] ?? null;

      if (!match) {
        const settingsRow = await storage.getBoardOverlaySettings(tournamentId, boardNumber);
        return res.json({ match: null, playerA: null, playerB: null, stats: null, settings: settingsRow?.settings ?? {} });
      }

      const players = await storage.getPlayersByTournamentId(tournamentId);
      const playerA = (match as any).playerA ?? players.find(p => p.id === match.playerAId) ?? null;
      const playerB = (match as any).playerB ?? players.find(p => p.id === match.playerBId) ?? null;

      const note = await storage.getMatchNote(match.id);

      let avgA: number | null = null;
      let avgB: number | null = null;
      if (note?.totalVisitsA && note.totalVisitsA > 0 && note.totalScoredA != null) {
        avgA = Math.round((note.totalScoredA / note.totalVisitsA) * 10) / 10;
      }
      if (note?.totalVisitsB && note.totalVisitsB > 0 && note.totalScoredB != null) {
        avgB = Math.round((note.totalScoredB / note.totalVisitsB) * 10) / 10;
      }

      const checkoutPctA = note?.checkoutAttemptsA && note.checkoutAttemptsA > 0 && note.checkoutSuccessA != null
        ? Math.round((note.checkoutSuccessA / note.checkoutAttemptsA) * 1000) / 10
        : null;
      const checkoutPctB = note?.checkoutAttemptsB && note.checkoutAttemptsB > 0 && note.checkoutSuccessB != null
        ? Math.round((note.checkoutSuccessB / note.checkoutAttemptsB) * 1000) / 10
        : null;

      // Best leg: fewest darts to win a leg, computed from legHistory
      let bestLegA: number | null = null;
      let bestLegB: number | null = null;
      if (Array.isArray(note?.legHistory)) {
        for (const leg of note.legHistory as any[]) {
          if (!leg || !Array.isArray(leg.visits) || !leg.winner || !leg.checkoutDartsUsed) continue;
          const winnerVisits = leg.visits.filter((v: any) => v.player === leg.winner);
          if (winnerVisits.length === 0) continue;
          const darts = (winnerVisits.length - 1) * 3 + leg.checkoutDartsUsed;
          if (leg.winner === 'A') {
            if (bestLegA === null || darts < bestLegA) bestLegA = darts;
          } else {
            if (bestLegB === null || darts < bestLegB) bestLegB = darts;
          }
        }
      }

      const settingsRow = await storage.getBoardOverlaySettings(tournamentId, boardNumber);

      res.json({
        match: {
          id: match.id,
          playerAId: match.playerAId,
          playerBId: match.playerBId,
          scoreA: match.scoreA ?? 0,
          scoreB: match.scoreB ?? 0,
          winnerId: match.winnerId ?? null,
          bestOf: match.bestOf,
          roundKey: match.roundKey,
        },
        playerA: playerA ? { id: playerA.id, name: playerA.name } : null,
        playerB: playerB ? { id: playerB.id, name: playerB.name } : null,
        tournamentName: tournament.name,
        stats: {
          avgA,
          avgB,
          ton80sA: note?.ton80sA ?? null,
          ton80sB: note?.ton80sB ?? null,
          ton40sA: note?.ton40sA ?? null,
          ton40sB: note?.ton40sB ?? null,
          tonsA: note?.tonsA ?? null,
          tonsB: note?.tonsB ?? null,
          checkoutPctA,
          checkoutPctB,
          highestFinishA: note?.highestFinishA ?? null,
          highestFinishB: note?.highestFinishB ?? null,
          bestLegA,
          bestLegB,
        },
        settings: settingsRow?.settings ?? {},
      });
    } catch (err) {
      console.error("Last completed match error:", err);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // Allow development verification without touching saved scorer assignments.
  if (!process.argv.includes("--skip-startup-scorer-backfill")) {
    backfillKnockoutScorers();
  }

  return httpServer;
}
