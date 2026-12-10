import type { Player, TournamentSettings } from "@shared/schema";
import {
  distributePlayersAndByesAcrossGroups,
  getLegsToWin,
  isByePlayer,
} from "@shared/bye-utils";
import { storage } from "./storage";
import {
  getThirdPlaceBracketRounds,
  getThirdPlaceBoardNumber,
  usesThirdPlaceBoardSplit,
} from "./third-place-bracket";
import { BRONZE_MEDAL_ROUND_KEY } from "./bronze-medal-match";
import { getThirdFourthPlaceBoardNumber, getThirdFourthPlaceRounds } from "@shared/third-fourth-place-bracket";

function groupLabel(index: number): string {
  return `Group ${String.fromCharCode(65 + index)}`;
}

function getRoundKey(totalSlots: number, currentRound: number): string {
  const matchesInRound = totalSlots / Math.pow(2, currentRound + 1);
  if (matchesInRound === 1) return "F";
  if (matchesInRound === 2) return "SF";
  if (matchesInRound === 4) return "QF";
  if (matchesInRound === 8) return "R16";
  if (matchesInRound === 16) return "R32";
  return `R${currentRound + 1}`;
}

function getBestOfForRound(roundKey: string, settings: TournamentSettings): number {
  if (settings.knockoutBestOfByRound) {
    if (roundKey === "R16" && settings.knockoutBestOfByRound.lastSixteen) return settings.knockoutBestOfByRound.lastSixteen;
    if (roundKey === "QF" && settings.knockoutBestOfByRound.quarterFinal) return settings.knockoutBestOfByRound.quarterFinal;
    if (roundKey === "SF" && settings.knockoutBestOfByRound.semiFinal) return settings.knockoutBestOfByRound.semiFinal;
    if (roundKey === "F" && settings.knockoutBestOfByRound.final) return settings.knockoutBestOfByRound.final;
  }
  return settings.knockoutBestOf || 3;
}

function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

type ScheduledMatch = { playerA: Player; playerB: Player; round: number };

function assignScorersToMatches(
  scheduled: ScheduledMatch[],
  groupPlayers: Player[]
): (number | null)[] {
  const realGroupPlayers = groupPlayers.filter(p => !isByePlayer(p));
  if (realGroupPlayers.length < 3) {
    return new Array(scheduled.length).fill(null);
  }

  const scorerCounts = new Map<number, number>();
  for (const p of realGroupPlayers) {
    scorerCounts.set(p.id, 0);
  }

  const scorerIds: (number | null)[] = new Array(scheduled.length).fill(null);

  let previousScorerId: number | null = null;

  for (let i = 0; i < scheduled.length; i++) {
    const current = scheduled[i];
    if (isByePlayer(current.playerA) || isByePlayer(current.playerB)) {
      scorerIds[i] = null;
      continue;
    }

    const ineligible = new Set<number>();
    ineligible.add(current.playerA.id);
    ineligible.add(current.playerB.id);

    let nextRealMatch: ScheduledMatch | null = null;
    for (let j = i + 1; j < scheduled.length; j++) {
      if (!isByePlayer(scheduled[j].playerA) && !isByePlayer(scheduled[j].playerB)) {
        nextRealMatch = scheduled[j];
        break;
      }
    }
    if (nextRealMatch) {
      ineligible.add(nextRealMatch.playerA.id);
      ineligible.add(nextRealMatch.playerB.id);
    }

    if (previousScorerId !== null) {
      ineligible.add(previousScorerId);
    }

    let eligible = realGroupPlayers.filter(p => !ineligible.has(p.id));

    if (eligible.length === 0) {
      eligible = realGroupPlayers.filter(
        p => p.id !== current.playerA.id && p.id !== current.playerB.id
      );
    }

    if (eligible.length === 0) continue;

    const minCount = Math.min(...eligible.map(p => scorerCounts.get(p.id)!));
    const candidates = eligible.filter(p => scorerCounts.get(p.id)! === minCount);
    const chosen = candidates[Math.floor(Math.random() * candidates.length)];
    scorerIds[i] = chosen.id;
    scorerCounts.set(chosen.id, scorerCounts.get(chosen.id)! + 1);
    previousScorerId = chosen.id;
  }

  return scorerIds;
}

function buildGroupMatchPayload(
  tournamentId: number,
  groupId: number,
  sm: ScheduledMatch,
  bestOf: number,
  order: number,
  scorerId: number | null,
  scorerName: string | null,
) {
  const aIsBye = isByePlayer(sm.playerA);
  const bIsBye = isByePlayer(sm.playerB);

  if (aIsBye && bIsBye) {
    return {
      tournamentId,
      stage: "GROUP",
      roundKey: `R${sm.round}`,
      groupId,
      playerAId: sm.playerA.id,
      playerBId: sm.playerB.id,
      scoreA: 0,
      scoreB: 0,
      bestOf,
      status: "COMPLETED",
      winnerId: null,
      order,
      boardNumber: null,
      scorerId: null,
      scorerName: null,
    };
  }

  if (aIsBye || bIsBye) {
    const legsToWin = getLegsToWin(bestOf);
    const realPlayer = aIsBye ? sm.playerB : sm.playerA;
    return {
      tournamentId,
      stage: "GROUP",
      roundKey: `R${sm.round}`,
      groupId,
      playerAId: sm.playerA.id,
      playerBId: sm.playerB.id,
      scoreA: aIsBye ? 0 : legsToWin,
      scoreB: bIsBye ? 0 : legsToWin,
      bestOf,
      status: "COMPLETED",
      winnerId: realPlayer.id,
      order,
      boardNumber: null,
      scorerId: null,
      scorerName: null,
    };
  }

  return {
    tournamentId,
    stage: "GROUP",
    roundKey: `R${sm.round}`,
    groupId,
    playerAId: sm.playerA.id,
    playerBId: sm.playerB.id,
    scoreA: 0,
    scoreB: 0,
    bestOf,
    status: "PENDING",
    winnerId: null,
    order,
    scorerId,
    scorerName,
  };
}

function generateRoundRobinSchedule(players: Player[]): ScheduledMatch[] {
  if (players.length < 2) return [];

  const list: (Player | null)[] = [...players];
  if (list.length % 2 !== 0) list.push(null);

  const n = list.length;
  const rounds: { playerA: Player; playerB: Player; origRound: number }[][] = [];

  const fixed = list[0];
  const rotating = list.slice(1);

  for (let r = 0; r < n - 1; r++) {
    const round: { playerA: Player; playerB: Player; origRound: number }[] = [];
    const current = [fixed, ...rotating];

    for (let i = 0; i < n / 2; i++) {
      const a = current[i];
      const b = current[n - 1 - i];
      if (a && b) round.push({ playerA: a, playerB: b, origRound: r });
    }
    rounds.push(round);

    rotating.push(rotating.shift()!);
  }

  const allMatches = rounds.flat();
  return scheduleNoBackToBack(allMatches);
}

function scheduleNoBackToBack(
  allMatches: { playerA: Player; playerB: Player; origRound: number }[]
): ScheduledMatch[] {
  const used: boolean[] = new Array(allMatches.length).fill(false);
  const scheduled: ScheduledMatch[] = [];
  let lastPlayerA = -1;
  let lastPlayerB = -1;
  let usedCount = 0;

  const totalRounds = Math.max(...allMatches.map(m => m.origRound)) + 1;
  const matchesPerRound = allMatches.filter(m => m.origRound === 0).length;
  let currentScheduledRound = 1;
  let matchesInCurrentRound = 0;

  while (usedCount < allMatches.length) {
    let bestIdx = -1;
    let bestOverlap = Infinity;

    for (let idx = 0; idx < allMatches.length; idx++) {
      if (used[idx]) continue;
      const m = allMatches[idx];
      const overlap =
        (m.playerA.id === lastPlayerA || m.playerA.id === lastPlayerB ? 1 : 0) +
        (m.playerB.id === lastPlayerA || m.playerB.id === lastPlayerB ? 1 : 0);
      if (overlap < bestOverlap) {
        bestOverlap = overlap;
        bestIdx = idx;
        if (overlap === 0) break;
      }
    }

    used[bestIdx] = true;
    usedCount++;
    const match = allMatches[bestIdx];
    scheduled.push({ playerA: match.playerA, playerB: match.playerB, round: currentScheduledRound });
    lastPlayerA = match.playerA.id;
    lastPlayerB = match.playerB.id;

    matchesInCurrentRound++;
    if (matchesInCurrentRound >= matchesPerRound) {
      matchesInCurrentRound = 0;
      currentScheduledRound++;
    }
  }

  return scheduled;
}

function createSeededOrder(players: Player[]): (Player | null)[] {
  const sorted = [...players].sort((a, b) => (a.seed || 999) - (b.seed || 999));
  const totalSlots = nextPowerOfTwo(sorted.length);
  const bracket: (Player | null)[] = new Array(totalSlots).fill(null);

  for (let i = 0; i < sorted.length; i++) {
    bracket[i] = sorted[i];
  }

  if (totalSlots <= 2) return bracket;

  const seeded: (Player | null)[] = new Array(totalSlots).fill(null);
  const positions = getSeededPositions(totalSlots);
  for (let i = 0; i < totalSlots; i++) {
    seeded[positions[i]] = bracket[i];
  }
  return seeded;
}

function getSeededPositions(size: number): number[] {
  if (size === 1) return [0];
  if (size === 2) return [0, 1];

  const half = getSeededPositions(size / 2);
  const result: number[] = [];
  for (const pos of half) {
    result.push(pos * 2);
    result.push(size - 1 - pos * 2);
  }
  return result;
}

export async function generateRoundRobinMatches(
  tournamentId: number,
  players: Player[],
  settings: TournamentSettings
): Promise<void> {
  const groupCount = settings.groupCount || 1;
  const bestOf = settings.groupBestOf || 3;

  const realPlayers = players.filter(p => !isByePlayer(p));
  const byePlayers = players.filter(p => isByePlayer(p));
  const groupArrays = distributePlayersAndByesAcrossGroups(realPlayers, byePlayers, groupCount);

  let matchOrder = 0;

  for (let g = 0; g < groupArrays.length; g++) {
    const groupPlayers = groupArrays[g];
    if (groupPlayers.length === 0) continue;

    const group = await storage.createGroup({
      tournamentId,
      name: groupLabel(g),
    });

    for (const player of groupPlayers) {
      await storage.createGroupMembership({
        groupId: group.id,
        playerId: player.id,
      });
    }

    const scheduled = generateRoundRobinSchedule(groupPlayers);
    const scorerIds = assignScorersToMatches(scheduled, groupPlayers);
    for (let i = 0; i < scheduled.length; i++) {
      const sm = scheduled[i];
      const scorer = scorerIds[i] ? groupPlayers.find(p => p.id === scorerIds[i]) : null;
      await storage.createMatch(
        buildGroupMatchPayload(
          tournamentId,
          group.id,
          sm,
          bestOf,
          matchOrder++,
          scorerIds[i],
          scorer?.name || null,
        ) as any,
      );
    }
  }

  if (settings.groupScheduleMode === 'board_rotation' && settings.numberOfBoards) {
    const createdGroups = await storage.getGroupsByTournamentId(tournamentId);
    const sortedGroups = createdGroups.sort((a, b) => a.name.localeCompare(b.name));
    await applyBoardRotationSchedule(tournamentId, sortedGroups, settings.numberOfBoards);
  }
}

export async function generateKnockoutMatches(
  tournamentId: number,
  players: Player[],
  settings: TournamentSettings
): Promise<void> {
  const realPlayers = players.filter(p => !isByePlayer(p));
  const seeded = settings.seeded || false;
  const totalSlots = nextPowerOfTwo(Math.max(2, realPlayers.length));

  let bracketPlayers: (Player | null)[];
  if (seeded) {
    bracketPlayers = createSeededOrder(realPlayers);
  } else {
    bracketPlayers = [...realPlayers] as (Player | null)[];
    while (bracketPlayers.length < totalSlots) {
      bracketPlayers.push(null);
    }
  }

  const totalRounds = Math.log2(totalSlots);
  let matchOrder = 0;

  let prevRoundAutoWinners: (number | null)[] = [];

  for (let round = 0; round < totalRounds; round++) {
    const roundKey = getRoundKey(totalSlots, round);
    const bestOf = getBestOfForRound(roundKey, settings);
    const legsToWin = getLegsToWin(bestOf);

    if (
      roundKey === "F" &&
      settings.enableBronzeMedalMatch &&
      realPlayers.length >= 4 &&
      totalRounds >= 2
    ) {
      await storage.createMatch({
        tournamentId,
        stage: "KNOCKOUT",
        roundKey: BRONZE_MEDAL_ROUND_KEY,
        groupId: null,
        playerAId: null,
        playerBId: null,
        scoreA: 0,
        scoreB: 0,
        bestOf: settings.bronzeMedalBestOf || getBestOfForRound("SF", settings),
        status: "PENDING",
        winnerId: null,
        order: matchOrder++,
      });
    }

    const matchCount = totalSlots / Math.pow(2, round + 1);
    const currentRoundAutoWinners: (number | null)[] = new Array(matchCount).fill(null);

    for (let m = 0; m < matchCount; m++) {
      const playerAId = round === 0
        ? (bracketPlayers[m * 2]?.id ?? null)
        : (prevRoundAutoWinners[m * 2] ?? null);
      const playerBId = round === 0
        ? (bracketPlayers[m * 2 + 1]?.id ?? null)
        : (prevRoundAutoWinners[m * 2 + 1] ?? null);

      if (round === 0 && ((playerAId && !playerBId) || (!playerAId && playerBId))) {
        const winnerId = (playerAId || playerBId)!;
        currentRoundAutoWinners[m] = winnerId;
        await storage.createMatch({
          tournamentId,
          stage: "KNOCKOUT",
          roundKey,
          groupId: null,
          playerAId,
          playerBId,
          scoreA: playerAId ? legsToWin : 0,
          scoreB: playerBId ? legsToWin : 0,
          bestOf,
          status: "COMPLETED",
          winnerId,
          order: matchOrder++,
          boardNumber: null,
        } as any);
        continue;
      }

      if (round === 0 && !playerAId && !playerBId) {
        await storage.createMatch({
          tournamentId,
          stage: "KNOCKOUT",
          roundKey,
          groupId: null,
          playerAId: null,
          playerBId: null,
          scoreA: 0,
          scoreB: 0,
          bestOf,
          status: "COMPLETED",
          winnerId: null,
          order: matchOrder++,
          boardNumber: null,
        } as any);
        continue;
      }

      await storage.createMatch({
        tournamentId,
        stage: "KNOCKOUT",
        roundKey,
        groupId: null,
        playerAId,
        playerBId,
        scoreA: 0,
        scoreB: 0,
        bestOf,
        status: "PENDING",
        winnerId: null,
        order: matchOrder++,
      });
    }

    prevRoundAutoWinners = currentRoundAutoWinners;
  }
}

export async function generateDoubleEliminationMatches(
  tournamentId: number,
  players: Player[],
  settings: TournamentSettings
): Promise<void> {
  const realPlayers = players.filter(p => !isByePlayer(p));
  const totalSlots = nextPowerOfTwo(Math.max(2, realPlayers.length));
  const bestOf = settings.knockoutBestOf || 3;
  const legsToWin = getLegsToWin(bestOf);

  let bracketPlayers: (Player | null)[] = createSeededOrder(realPlayers);

  const wbRounds = Math.log2(totalSlots);
  let matchOrder = 0;
  let prevRoundAutoWinners: (number | null)[] = [];

  for (let round = 0; round < wbRounds; round++) {
    const matchCount = totalSlots / Math.pow(2, round + 1);
    const roundKey = `WB_R${round + 1}`;
    const currentRoundAutoWinners: (number | null)[] = new Array(matchCount).fill(null);

    for (let m = 0; m < matchCount; m++) {
      const playerAId = round === 0
        ? (bracketPlayers[m * 2]?.id ?? null)
        : (prevRoundAutoWinners[m * 2] ?? null);
      const playerBId = round === 0
        ? (bracketPlayers[m * 2 + 1]?.id ?? null)
        : (prevRoundAutoWinners[m * 2 + 1] ?? null);

      if (round === 0 && ((playerAId && !playerBId) || (!playerAId && playerBId))) {
        const winnerId = (playerAId || playerBId)!;
        currentRoundAutoWinners[m] = winnerId;
        await storage.createMatch({
          tournamentId,
          stage: "WINNERS_BRACKET",
          roundKey,
          groupId: null,
          playerAId,
          playerBId,
          scoreA: playerAId ? legsToWin : 0,
          scoreB: playerBId ? legsToWin : 0,
          bestOf,
          status: "COMPLETED",
          winnerId,
          order: matchOrder++,
          boardNumber: null,
        } as any);
        continue;
      }

      if (round === 0 && !playerAId && !playerBId) {
        await storage.createMatch({
          tournamentId,
          stage: "WINNERS_BRACKET",
          roundKey,
          groupId: null,
          playerAId: null,
          playerBId: null,
          scoreA: 0,
          scoreB: 0,
          bestOf,
          status: "COMPLETED",
          winnerId: null,
          order: matchOrder++,
          boardNumber: null,
        } as any);
        continue;
      }

      await storage.createMatch({
        tournamentId,
        stage: "WINNERS_BRACKET",
        roundKey,
        groupId: null,
        playerAId,
        playerBId,
        scoreA: 0,
        scoreB: 0,
        bestOf,
        status: "PENDING",
        winnerId: null,
        order: matchOrder++,
      });
    }

    prevRoundAutoWinners = currentRoundAutoWinners;
  }

  const lbRounds = Math.max(1, (wbRounds - 1) * 2);
  for (let round = 0; round < lbRounds; round++) {
    const roundKey = `LB_R${round + 1}`;
    const matchCount = Math.max(1, totalSlots / Math.pow(2, Math.floor(round / 2) + 2));

    for (let m = 0; m < matchCount; m++) {
      await storage.createMatch({
        tournamentId,
        stage: "LOSERS_BRACKET",
        roundKey,
        groupId: null,
        playerAId: null,
        playerBId: null,
        scoreA: 0,
        scoreB: 0,
        bestOf,
        status: "PENDING",
        winnerId: null,
        order: matchOrder++,
      });
    }
  }

  await storage.createMatch({
    tournamentId,
    stage: "GRAND_FINAL",
    roundKey: "GF",
    groupId: null,
    playerAId: null,
    playerBId: null,
    scoreA: 0,
    scoreB: 0,
    bestOf: getBestOfForRound("F", settings),
    status: "PENDING",
    winnerId: null,
    order: matchOrder++,
  });
}

export async function generateMultiStageMatches(
  tournamentId: number,
  players: Player[],
  settings: TournamentSettings
): Promise<void> {
  const groupCount = settings.groupCount || 2;
  const groupBestOf = settings.groupBestOf || 3;
  const promotedPerGroup = settings.promotedPerGroup || 2;

  const realPlayers = players.filter(p => !isByePlayer(p));
  const byePlayers = players.filter(p => isByePlayer(p));
  const groupArrays = distributePlayersAndByesAcrossGroups(realPlayers, byePlayers, groupCount);
  let matchOrder = 0;

  for (let g = 0; g < groupArrays.length; g++) {
    const groupPlayers = groupArrays[g];
    if (groupPlayers.length === 0) continue;

    const group = await storage.createGroup({
      tournamentId,
      name: groupLabel(g),
    });

    for (const player of groupPlayers) {
      await storage.createGroupMembership({
        groupId: group.id,
        playerId: player.id,
      });
    }

    const scheduled = generateRoundRobinSchedule(groupPlayers);
    const scorerIds = assignScorersToMatches(scheduled, groupPlayers);
    for (let i = 0; i < scheduled.length; i++) {
      const sm = scheduled[i];
      const scorer = scorerIds[i] ? groupPlayers.find(p => p.id === scorerIds[i]) : null;
      await storage.createMatch(
        buildGroupMatchPayload(
          tournamentId,
          group.id,
          sm,
          groupBestOf,
          matchOrder++,
          scorerIds[i],
          scorer?.name || null,
        ) as any,
      );
    }
  }

  if (settings.groupScheduleMode === 'board_rotation' && settings.numberOfBoards) {
    const createdGroups = await storage.getGroupsByTournamentId(tournamentId);
    const sortedGroups = createdGroups.sort((a, b) => a.name.localeCompare(b.name));
    await applyBoardRotationSchedule(tournamentId, sortedGroups, settings.numberOfBoards);
  }

  const knockoutPlayers = groupCount * promotedPerGroup;
  const totalSlots = nextPowerOfTwo(knockoutPlayers);
  const knockoutRounds = Math.log2(totalSlots);
  const t34BoardCount = settings.enableThirdAndFourthPlaceBracket && groupCount >= 2 && groupCount <= 8
    ? (settings.groupScheduleMode === "board_rotation" &&
        settings.numberOfBoards &&
        groupCount === settings.numberOfBoards * 2
        ? settings.numberOfBoards
        : groupCount)
    : null;

  for (let round = 0; round < knockoutRounds; round++) {
    const matchCount = totalSlots / Math.pow(2, round + 1);
    const roundKey = getRoundKey(totalSlots, round);
    const bestOf = getBestOfForRound(roundKey, settings);

    if (
      roundKey === "F" &&
      settings.enableBronzeMedalMatch &&
      knockoutPlayers >= 4 &&
      knockoutRounds >= 2
    ) {
      await storage.createMatch({
        tournamentId,
        stage: "KNOCKOUT",
        roundKey: BRONZE_MEDAL_ROUND_KEY,
        groupId: null,
        playerAId: null,
        playerBId: null,
        scoreA: 0,
        scoreB: 0,
        bestOf: settings.bronzeMedalBestOf || getBestOfForRound("SF", settings),
        status: "PENDING",
        winnerId: null,
        order: matchOrder++,
        ...(t34BoardCount !== null ? { boardNumber: t34BoardCount >= 3 ? 2 : 1 } : {}),
      } as any);
    }

    for (let m = 0; m < matchCount; m++) {
      await storage.createMatch({
        tournamentId,
        stage: "KNOCKOUT",
        roundKey,
        groupId: null,
        playerAId: null,
        playerBId: null,
        scoreA: 0,
        scoreB: 0,
        bestOf,
        status: "PENDING",
        winnerId: null,
        order: matchOrder++,
        ...(t34BoardCount !== null
          ? { boardNumber: getThirdFourthPlaceBoardNumber(m, false, t34BoardCount) }
          : {}),
      } as any);
    }
  }

  if (settings.enableThirdPlaceBracket && groupCount >= 2) {
    const tpRounds = getThirdPlaceBracketRounds(groupCount);
    for (const { roundKey: tpRoundKey, matchCount } of tpRounds) {
      const tp = settings.thirdPlaceBestOfByRound;
      const bestOf = tp
        ? (tpRoundKey === 'TP_QF' && tp.quarterFinal ? tp.quarterFinal
          : tpRoundKey === 'TP_SF' && tp.semiFinal ? tp.semiFinal
          : tpRoundKey === 'TP_F' && tp.final ? tp.final
          : getBestOfForRound(tpRoundKey === 'TP_F' ? 'F' : tpRoundKey === 'TP_SF' ? 'SF' : 'QF', settings))
        : getBestOfForRound(tpRoundKey === 'TP_F' ? 'F' : tpRoundKey === 'TP_SF' ? 'SF' : 'QF', settings);
      for (let m = 0; m < matchCount; m++) {
        await storage.createMatch({
          tournamentId,
          stage: "KNOCKOUT",
          roundKey: tpRoundKey,
          groupId: null,
          playerAId: null,
          playerBId: null,
          scoreA: 0,
          scoreB: 0,
          bestOf,
          status: "PENDING",
          winnerId: null,
          order: matchOrder++,
        });
      }
    }

    // Preserve the established split-board layout for valid board rotations.
    // Other schedules assign boards after group qualification using their normal
    // board count, so a missing/invalid rotation setting cannot block TP matches.
    if (
      settings.groupScheduleMode === 'board_rotation' &&
      settings.numberOfBoards &&
      groupCount === settings.numberOfBoards * 2
    ) {
      const allNewMatches = await storage.getMatchesByTournamentId(tournamentId);
      const koMatches = allNewMatches
        .filter(m => m.stage === 'KNOCKOUT')
        .sort((a, b) => a.order - b.order);

      const mainKo = koMatches.filter(m => !(m.roundKey as string).startsWith('TP_'));
      const tpKo = koMatches.filter(m => (m.roundKey as string).startsWith('TP_'));
      const splitBoards = usesThirdPlaceBoardSplit(groupCount, settings);
      const mainBoardCount = splitBoards
        ? Math.ceil(settings.numberOfBoards / 2)
        : settings.numberOfBoards;

      const mainRounds = Array.from(new Set(mainKo.map(m => m.roundKey)));
      const firstMainRound = mainRounds[0];
      for (const rk of mainRounds) {
        const roundMatches = mainKo.filter(m => m.roundKey === rk);
        for (let i = 0; i < roundMatches.length; i++) {
          const board = splitBoards && rk === firstMainRound && i < settings.numberOfBoards
            ? i + 1
            : (i % mainBoardCount) + 1;
          await storage.updateMatch(roundMatches[i].id, { boardNumber: board } as any);
        }
      }

      const tpRoundsSorted = Array.from(new Set(tpKo.map(m => m.roundKey)));
      for (const rk of tpRoundsSorted) {
        const roundMatches = tpKo.filter(m => m.roundKey === rk);
        for (let i = 0; i < roundMatches.length; i++) {
          const board = getThirdPlaceBoardNumber(i, groupCount, settings);
          await storage.updateMatch(roundMatches[i].id, { boardNumber: board } as any);
        }
      }
    }
  }

  if (settings.enableThirdAndFourthPlaceBracket && groupCount >= 2 && groupCount <= 8) {
    const thirdFourthRounds = getThirdFourthPlaceRounds(groupCount * 2);
    const boardCount = settings.groupScheduleMode === "board_rotation" &&
      settings.numberOfBoards &&
      groupCount === settings.numberOfBoards * 2
      ? settings.numberOfBoards
      : groupCount;
    for (const { roundKey, matchCount } of thirdFourthRounds) {
      const roundName = roundKey.slice("T34_".length);
      const configuredLength = settings.thirdAndFourthPlaceBestOfByRound;
      const bestOf = roundName === "R16"
        ? configuredLength?.lastSixteen
        : roundName === "QF"
          ? configuredLength?.quarterFinal
          : roundName === "SF"
            ? configuredLength?.semiFinal
            : configuredLength?.final;
      const mainRoundKey = roundName === "R16" ? "R16" : roundName;
      for (let matchIndex = 0; matchIndex < matchCount; matchIndex++) {
        await storage.createMatch({
          tournamentId,
          stage: "KNOCKOUT",
          roundKey,
          groupId: null,
          playerAId: null,
          playerBId: null,
          scoreA: 0,
          scoreB: 0,
          bestOf: bestOf || getBestOfForRound(mainRoundKey, settings),
          status: "PENDING",
          winnerId: null,
          order: matchOrder++,
          boardNumber: getThirdFourthPlaceBoardNumber(matchIndex, true, boardCount),
        } as any);
      }
    }
  }
}

export async function regenerateGroupMatchesFromMemberships(
  tournamentId: number,
  settings: TournamentSettings
): Promise<void> {
  await storage.deleteGroupMatchesByTournamentId(tournamentId);

  const groups = await storage.getGroupsByTournamentId(tournamentId);
  const bestOf = settings.groupBestOf || 3;
  let matchOrder = 0;

  for (const group of groups) {
    const memberships = await storage.getGroupMembershipsByGroupId(group.id);
    const groupPlayers = memberships.map(m => m.player);
    if (groupPlayers.length < 2) continue;

    const scheduled = generateRoundRobinSchedule(groupPlayers);
    const scorerIds = assignScorersToMatches(scheduled, groupPlayers);
    for (let i = 0; i < scheduled.length; i++) {
      const sm = scheduled[i];
      const scorer = scorerIds[i] ? groupPlayers.find(p => p.id === scorerIds[i]) : null;
      await storage.createMatch({
        tournamentId,
        stage: "GROUP",
        roundKey: `R${sm.round}`,
        groupId: group.id,
        playerAId: sm.playerA.id,
        playerBId: sm.playerB.id,
        scoreA: 0,
        scoreB: 0,
        bestOf,
        status: "PENDING",
        winnerId: null,
        order: matchOrder++,
        scorerId: scorerIds[i],
        scorerName: scorer?.name || null,
      });
    }
  }

  if (settings.groupScheduleMode === 'board_rotation' && settings.numberOfBoards) {
    const sortedGroups = groups.slice().sort((a, b) => a.name.localeCompare(b.name));
    await applyBoardRotationSchedule(tournamentId, sortedGroups, settings.numberOfBoards);
  }
}

async function applyBoardRotationSchedule(
  tournamentId: number,
  sortedGroups: { id: number; name: string }[],
  numberOfBoards: number
): Promise<void> {
  if (
    numberOfBoards <= 0 ||
    sortedGroups.length % numberOfBoards !== 0 ||
    sortedGroups.length / numberOfBoards !== 2
  ) {
    return;
  }

  const allMatches = await storage.getMatchesByTournamentId(tournamentId);
  const groupMatches = allMatches
    .filter(m => m.stage === 'GROUP' && m.status !== 'COMPLETED')
    .sort((a, b) => a.order - b.order);

  const boardSequences: (typeof groupMatches)[] = [];
  for (let b = 0; b < numberOfBoards; b++) {
    const groupA = sortedGroups[b * 2];
    const groupB = sortedGroups[b * 2 + 1];
    const matchesA = groupMatches.filter(m => m.groupId === groupA.id);
    const matchesB = groupMatches.filter(m => m.groupId === groupB.id);
    const maxLen = Math.max(matchesA.length, matchesB.length);
    const interleaved: typeof groupMatches = [];
    for (let i = 0; i < maxLen; i++) {
      if (i < matchesA.length) interleaved.push(matchesA[i]);
      if (i < matchesB.length) interleaved.push(matchesB[i]);
    }
    boardSequences.push(interleaved);
  }

  const maxSlots = Math.max(...boardSequences.map(s => s.length));
  let globalOrder = 0;
  const updates: Array<{ id: number; boardNumber: number; order: number }> = [];

  for (let slot = 0; slot < maxSlots; slot++) {
    for (let b = 0; b < numberOfBoards; b++) {
      const match = boardSequences[b][slot];
      if (match) {
        updates.push({ id: match.id, boardNumber: b + 1, order: globalOrder++ });
      }
    }
  }

  for (const u of updates) {
    await storage.updateMatch(u.id, { boardNumber: u.boardNumber, order: u.order });
  }
}

export async function generateMatches(
  tournamentId: number,
  players: Player[],
  type: string,
  settings: TournamentSettings
): Promise<void> {
  switch (type) {
    case "ROUND_ROBIN":
      await generateRoundRobinMatches(tournamentId, players, settings);
      break;
    case "KNOCKOUT":
      await generateKnockoutMatches(tournamentId, players, settings);
      break;
    case "DOUBLE_ELIMINATION":
      await generateDoubleEliminationMatches(tournamentId, players, settings);
      break;
    case "MULTI_STAGE":
      await generateMultiStageMatches(tournamentId, players, settings);
      break;
  }
}
