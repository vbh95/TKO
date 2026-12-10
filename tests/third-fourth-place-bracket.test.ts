import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { api } from "../shared/routes";
import {
  formatKnockoutSlotLabel,
  getGroupToKnockoutPairings,
  getThirdFourthPlaceBoardNumber,
  getThirdFourthPlaceRounds,
  isThirdFourthPlaceEligible,
} from "../shared/third-fourth-place-bracket";
import { getTournamentLeaguePoints } from "../server/league-points";

const bundle = await build({
  entryPoints: ["server/routes.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  plugins: [{
    name: "isolated-t34-storage",
    setup(builder) {
      builder.onResolve({ filter: /^\.\/(storage|socket|db)$/ }, args => ({
        path: args.path,
        namespace: "test-double",
      }));
      builder.onLoad({ filter: /.*/, namespace: "test-double" }, args => ({
        contents: args.path === "./storage"
          ? "export const storage = TEST_STORAGE;"
          : args.path === "./db"
            ? 'throw new Error("Database access is forbidden in unit tests"); export const db = null; export const pool = null;'
            : `export const liveScoringCache = new Map();
               export const emitMatchUpdate = (...args) => TEST_EVENTS.push({ type: "match", args });
               export const emitBoardMatchUpdate = (...args) => TEST_EVENTS.push({ type: "board", args });
               ${["emitTournamentUpdate", "emitLegScoring",
                 "clearLiveScoringCache", "clearLiveScoringForTournament"]
                 .map(name => `export const ${name} = () => {};`).join("\n")}`,
        loader: "js",
      }));
    },
  }],
});

async function harness() {
  const rows: Record<string, any[]> = {
    tournaments: [],
    players: [],
    groups: [],
    memberships: [],
    matches: [],
    leagues: [],
    leagueManualResults: [],
  };
  const copy = (value: any) => structuredClone(value);
  const insert = (table: string, value: any) => {
    const row = { id: rows[table].length + 1, ...copy(value) };
    if (table === "matches") {
      Object.assign(row, {
        boardNumber: null,
        scorerId: null,
        scorerName: null,
        ...copy(value),
      });
    }
    rows[table].push(row);
    return copy(row);
  };
  const patch = (table: string, id: number, update: any) => {
    const row = rows[table].find(item => item.id === id);
    assert.ok(row, `missing ${table} record ${id}`);
    Object.assign(row, copy(update));
    return copy(row);
  };
  const storage = new Proxy({
    sessionStore: undefined,
    getAllTournaments: async () => [],
    createTournament: async (value: any) => insert("tournaments", value),
    createPlayer: async (value: any) => insert("players", value),
    createGroup: async (value: any) => insert("groups", value),
    createGroupMembership: async (value: any) => insert("memberships", value),
    createMatch: async (value: any) => insert("matches", value),
    updateMatch: async (id: number, value: any) => patch("matches", id, value),
    updateTournament: async (id: number, value: any) => patch("tournaments", id, value),
    getTournament: async (id: number) => copy(rows.tournaments.find(item => item.id === id)),
    getTournamentByShareToken: async (token: string) =>
      copy(rows.tournaments.find(item => item.shareToken === token)),
    getLeague: async (id: number) => copy(rows.leagues.find(item => item.id === id)),
    getLeagueByShareToken: async (token: string) =>
      copy(rows.leagues.find(item => item.shareToken === token)),
    getTournamentsByLeagueId: async (id: number) =>
      copy(rows.tournaments.filter(item => item.leagueId === id)),
    getLeagueManualResults: async (id: number) =>
      copy(rows.leagueManualResults.filter(item => item.leagueId === id)),
    getMatchNotesByMatchIds: async () => [],
    getMatch: async (id: number) => copy(rows.matches.find(item => item.id === id)),
    getMatchesByTournamentId: async (id: number) =>
      copy(rows.matches.filter(item => item.tournamentId === id)),
    getGroupsByTournamentId: async (id: number) =>
      copy(rows.groups.filter(item => item.tournamentId === id)),
    getPlayersByTournamentId: async (id: number) =>
      copy(rows.players.filter(item => item.tournamentId === id)),
    getGroupMembershipsByTournamentId: async (id: number) => {
      const groupIds = new Set(
        rows.groups.filter(g => g.tournamentId === id).map(g => g.id),
      );
      return copy(rows.memberships.filter(m => groupIds.has(m.groupId)));
    },
    getUser: async (id: number) => ({ id, name: "Organizer", email: "org@example.com" }),
    isTournamentCollaborator: async () => false,
    getBoardSessionsByTournamentId: async () => [],
  }, {
    get(target: any, key: string) {
      if (key in target) return target[key];
      throw new Error(`Unexpected storage call: ${key}`);
    },
  });

  const events: Array<{ type: string; args: any[] }> = [];
  const module = { exports: {} as any };
  const require = createRequire(import.meta.url);
  new Function("require", "module", "exports", "TEST_STORAGE", "TEST_EVENTS", bundle.outputFiles[0].text)(
    require,
    module,
    module.exports,
    storage,
    events,
  );

  const handlers = new Map<string, Function>();
  const app = Object.fromEntries(["get", "post", "put", "patch", "delete", "use"].map(method => [
    method,
    (path: string, ...callbacks: Function[]) => {
      if (method !== "use") handlers.set(`${method} ${path}`, callbacks.at(-1)!);
    },
  ]));
  const originalArgs = process.argv;
  try {
    process.argv = [...process.argv, "--skip-startup-scorer-backfill"];
    await module.exports.registerRoutes({}, app);
  } finally {
    process.argv = originalArgs;
  }

  const request = async (
    method: string,
    path: string,
    body: any,
    params = {},
    boardSession?: any,
    allowError = false,
  ) => {
    const handler = handlers.get(`${method} ${path}`);
    assert.ok(handler, `missing route ${method} ${path}`);
    const res = {
      code: 200,
      data: undefined as any,
      status(code: number) { this.code = code; return this; },
      json(data: any) { this.data = data; return this; },
    };
    await handler({ body, params, user: { id: 1 }, boardSession, isAuthenticated: () => true }, res);
    assert.ok(allowError || res.code < 400, `${method} ${path}: ${res.code} ${JSON.stringify(res.data)}`);
    return { status: res.code, data: res.data };
  };

  return { rows, request, events };
}

async function finishGroupStage(
  request: Awaited<ReturnType<typeof harness>>["request"],
  rows: Record<string, any[]>,
  tournamentId: number,
) {
  const groupMatches = rows.matches
    .filter(m => m.tournamentId === tournamentId && m.stage === "GROUP")
    .sort((a, b) => a.order - b.order);
  for (const match of groupMatches) {
    // Lower playerId always wins 2-0 so final standings in each group are deterministic (1st, 2nd, 3rd, 4th, ...)
    const aWins = match.playerAId < match.playerBId;
    await request("put", api.matches.update.path, {
      scoreA: aWins ? 2 : 0,
      scoreB: aWins ? 0 : 2,
      winnerId: aWins ? match.playerAId : match.playerBId,
    }, { id: `${match.id}` });
  }
}

test("eligibility helper enforces 2–8 groups, >=4 players per group, and top-2 main qualification", () => {
  assert.equal(isThirdFourthPlaceEligible("ROUND_ROBIN", 16, 4, 2), false);
  assert.equal(isThirdFourthPlaceEligible("KNOCKOUT", 16, 4, 2), false);
  assert.equal(isThirdFourthPlaceEligible("MULTI_STAGE", 8, 1, 2), false);
  assert.equal(isThirdFourthPlaceEligible("MULTI_STAGE", 36, 9, 2), false);
  assert.equal(isThirdFourthPlaceEligible("MULTI_STAGE", 15, 4, 2), false);
  assert.equal(isThirdFourthPlaceEligible("MULTI_STAGE", 16, 4, 1), false);
  assert.equal(isThirdFourthPlaceEligible("MULTI_STAGE", 16, 4, 2), true);
  assert.equal(isThirdFourthPlaceEligible("MULTI_STAGE", 24, 4, 2), true);
  assert.equal(isThirdFourthPlaceEligible("MULTI_STAGE", 32, 8, 2), true);
});

test("tournament creation rejects invalid 3rd & 4th place setups and mutual-exclusivity violations", async () => {
  const { rows, request } = await harness();

  const both = await request("post", api.tournaments.create.path, {
    name: "Both enabled",
    type: "MULTI_STAGE",
    randomize: false,
    playerNames: Array.from({ length: 16 }, (_, i) => `P${i + 1}`),
    settings: {
      groupCount: 4,
      enableThirdPlaceBracket: true,
      enableThirdAndFourthPlaceBracket: true,
    },
  }, {}, undefined, true);
  assert.equal(both.status, 400);
  assert.equal(rows.tournaments.length, 0);

  const tooFew = await request("post", api.tournaments.create.path, {
    name: "Too few per group",
    type: "MULTI_STAGE",
    randomize: false,
    playerNames: Array.from({ length: 15 }, (_, i) => `P${i + 1}`),
    settings: {
      groupCount: 4,
      enableThirdAndFourthPlaceBracket: true,
    },
  }, {}, undefined, true);
  assert.equal(tooFew.status, 400);
  assert.equal(rows.tournaments.length, 0);
});

test("smaller-board fallback never references non-existent boards", () => {
  for (const boardCount of [1, 2, 3, 4]) {
    for (const consolation of [false, true]) {
      for (let idx = 0; idx < 8; idx++) {
        const board = getThirdFourthPlaceBoardNumber(idx, consolation, boardCount);
        assert.ok(board >= 1 && board <= boardCount, `board ${board} out of range 1..${boardCount}`);
      }
    }
  }
  assert.equal(getThirdFourthPlaceBoardNumber(0, false, 4), 1);
  assert.equal(getThirdFourthPlaceBoardNumber(1, false, 4), 2);
  assert.equal(getThirdFourthPlaceBoardNumber(0, true, 4), 3);
  assert.equal(getThirdFourthPlaceBoardNumber(1, true, 4), 4);
  assert.equal(getThirdFourthPlaceBoardNumber(0, false, 2), 1);
  assert.equal(getThirdFourthPlaceBoardNumber(0, true, 2), 2);
});

for (const boardRotation of [false, true]) {
  test(`24-player, 4-group, 4-board full lifecycle awards exact 277 league points and exact board queues (rotation=${boardRotation})`, async () => {
    const { rows, request } = await harness();
    rows.leagues.push({ id: 1, userId: 1, name: "2026/27 Season", shareToken: "season-2627", promotionCount: 8, relegationCount: 0 });

    const playerNames = Array.from({ length: 24 }, (_, i) => `Player ${String(i + 1).padStart(2, "0")}`);
    const createRes = await request("post", api.tournaments.create.path, {
      name: "Monthly Open",
      type: "MULTI_STAGE",
      leagueId: 1,
      randomize: false,
      playerNames,
      settings: {
        groupCount: 4,
        groupBestOf: 3,
        promotedPerGroup: 2,
        seeded: true,
        groupScheduleMode: boardRotation ? "board_rotation" : "standard",
        numberOfBoards: boardRotation ? 2 : undefined, // Note: 4 groups with rotation uses 2 boards; standard uses 4 boards
        enableThirdAndFourthPlaceBracket: true,
        consolationPointsPolicy: "v2",
        knockoutBestOfByRound: { quarterFinal: 5, semiFinal: 5, final: 7 },
        thirdAndFourthPlaceBestOfByRound: { quarterFinal: 3, semiFinal: 5, final: 5 },
      },
    });
    const tournamentId = createRes.data.id;

    await finishGroupStage(request, rows, tournamentId);

    const koMatches = rows.matches
      .filter(m => m.tournamentId === tournamentId && m.stage === "KNOCKOUT")
      .sort((a, b) => a.order - b.order);
    const mainMatches = koMatches.filter(m => !m.roundKey.startsWith("T34_") && m.roundKey !== "BRONZE");
    const t34Matches = koMatches.filter(m => m.roundKey.startsWith("T34_"));

    assert.equal(mainMatches.length, 7, "7 playable main knockout matches");
    assert.equal(t34Matches.length, 7, "7 playable consolation knockout matches");

    // Verify independent Best Of lengths
    assert.equal(mainMatches.find(m => m.roundKey === "F").bestOf, 7);
    assert.equal(t34Matches.find(m => m.roundKey === "T34_F").bestOf, 5);
    assert.equal(t34Matches.find(m => m.roundKey === "T34_QF").bestOf, 3);

    // Verify no player appears in both brackets and 8 distinct players enter each bracket
    const mainFirstPlayers = new Set(
      mainMatches.filter(m => m.roundKey === "QF").flatMap(m => [m.playerAId, m.playerBId]),
    );
    const t34FirstPlayers = new Set(
      t34Matches.filter(m => m.roundKey === "T34_QF").flatMap(m => [m.playerAId, m.playerBId]),
    );
    assert.equal(mainFirstPlayers.size, 8);
    assert.equal(t34FirstPlayers.size, 8);
    for (const id of mainFirstPlayers) {
      assert.equal(t34FirstPlayers.has(id), false, "no player in both brackets");
    }

    if (!boardRotation) {
      // Exact 4-board default allocation verification
      const mainQFs = mainMatches.filter(m => m.roundKey === "QF");
      const mainSFs = mainMatches.filter(m => m.roundKey === "SF");
      const mainFinal = mainMatches.find(m => m.roundKey === "F");
      const t34QFs = t34Matches.filter(m => m.roundKey === "T34_QF");
      const t34SFs = t34Matches.filter(m => m.roundKey === "T34_SF");
      const t34Final = t34Matches.find(m => m.roundKey === "T34_F");

      assert.deepEqual(mainQFs.map(m => m.boardNumber), [1, 2, 1, 2]);
      assert.deepEqual(mainSFs.map(m => m.boardNumber), [1, 2]);
      assert.equal(mainFinal.boardNumber, 1);

      assert.deepEqual(t34QFs.map(m => m.boardNumber), [3, 4, 3, 4]);
      assert.deepEqual(t34SFs.map(m => m.boardNumber), [3, 4]);
      assert.equal(t34Final.boardNumber, 3);

      // Independent board progression: Board 1 plays Main QF 1 while Board 2 is still on Main QF 2;
      // Board 1 immediately advances to Main QF 3 without waiting for Board 2, 3, or 4.
      await request("post", "/api/scorer/matches/:matchId/start", {}, { matchId: `${mainQFs[0].id}` }, { tournamentId, boardNumber: 1 });
      await request("put", "/api/scorer/matches/:matchId", { scoreA: 3, scoreB: 0 }, { matchId: `${mainQFs[0].id}` }, { tournamentId, boardNumber: 1 });
      await request("post", "/api/scorer/matches/:matchId/start", {}, { matchId: `${mainQFs[2].id}` }, { tournamentId, boardNumber: 1 });
      assert.equal(rows.matches.find(m => m.id === mainQFs[2].id).status, "IN_PROGRESS");
      await request("put", "/api/scorer/matches/:matchId", { scoreA: 3, scoreB: 0 }, { matchId: `${mainQFs[2].id}` }, { tournamentId, boardNumber: 1 });

      // Manual cross-bracket assignment: move Consolation QF 2 from Board 4 to Board 1, then reset to default (Board 4)
      await request("patch", "/api/tournaments/:id/matches/:matchId/board", { boardNumber: 1 }, { id: `${tournamentId}`, matchId: `${t34QFs[1].id}` });
      assert.equal(rows.matches.find(m => m.id === t34QFs[1].id).boardNumber, 1);
      await request("patch", "/api/tournaments/:id/matches/:matchId/board", { boardNumber: null }, { id: `${tournamentId}`, matchId: `${t34QFs[1].id}` });
      assert.equal(rows.matches.find(m => m.id === t34QFs[1].id).boardNumber, 4);

      // Verify OBS live overlay round label for consolation match
      const liveOverlay = await request("get", "/api/matches/:matchId/live", {}, { matchId: `${t34QFs[0].id}` });
      assert.equal(liveOverlay.data.roundLabel, "3rd & 4th Place Quarter Final");
    }

    // Complete remaining consolation matches FIRST to verify consolation finishing before main does not close tournament
    for (const rk of ["T34_QF", "T34_SF", "T34_F"]) {
      const roundMatches = rows.matches
        .filter(m => m.tournamentId === tournamentId && m.roundKey === rk)
        .sort((a, b) => a.order - b.order);
      for (const m of roundMatches) {
        if (m.status === "COMPLETED") continue;
        assert.ok(m.playerAId && m.playerBId, `${rk} match ${m.id} has both players`);
        const targetLegs = Math.ceil(m.bestOf / 2);
        await request("put", api.matches.update.path, {
          scoreA: targetLegs,
          scoreB: 0,
          winnerId: m.playerAId,
        }, { id: `${m.id}` });
      }
    }
    assert.notEqual(rows.tournaments[0].status, "COMPLETED", "completing consolation first must not close tournament");

    // Complete remaining main matches
    for (const rk of ["QF", "SF", "F"]) {
      const roundMatches = rows.matches
        .filter(m => m.tournamentId === tournamentId && m.roundKey === rk)
        .sort((a, b) => a.order - b.order);
      for (const m of roundMatches) {
        if (m.status === "COMPLETED") continue;
        assert.ok(m.playerAId && m.playerBId, `${rk} match ${m.id} has both players`);
        const targetLegs = Math.ceil(m.bestOf / 2);
        await request("put", api.matches.update.path, {
          scoreA: targetLegs,
          scoreB: 0,
          winnerId: m.playerAId,
        }, { id: `${m.id}` });
      }
    }
    assert.equal(rows.tournaments[0].status, "COMPLETED", "tournament completes once both finals finish");

    // Verify exact 277 league points across 24 players and main wins count
    const standingsRes = await request("get", "/api/leagues/:id/standings", {}, { id: "1" });
    const standings = standingsRes.data.standings;
    assert.equal(standings.length, 24);
    const totalPoints = standings.reduce((sum: number, row: any) => sum + row.points, 0);
    assert.equal(totalPoints, 277, "exact 277 league points distributed across 24 players");

    const pointBuckets = new Map<number, number>();
    for (const row of standings) {
      pointBuckets.set(row.points, (pointBuckets.get(row.points) || 0) + 1);
    }
    assert.equal(pointBuckets.get(40), 1, "1 main winner (40)");
    assert.equal(pointBuckets.get(30), 1, "1 main runner-up (30)");
    assert.equal(pointBuckets.get(20), 3, "2 main SFs + 1 consolation winner (20)");
    assert.equal(pointBuckets.get(15), 1, "1 consolation runner-up (15)");
    assert.equal(pointBuckets.get(10), 6, "4 main QFs + 2 consolation SFs (10)");
    assert.equal(pointBuckets.get(8), 4, "4 consolation QFs (8)");
    assert.equal(pointBuckets.get(5), 8, "8 group-stage eliminations (5)");

    const totalMainWins = standings.reduce((sum: number, row: any) => sum + row.wins, 0);
    assert.equal(totalMainWins, 1, "consolation winner does not increment main tournament wins");
    assert.ok(standings.every((row: any) => row.tournaments === 1), "each player has attendance = 1");
  });
}

for (const groupCount of [2, 3, 4, 5, 6, 7, 8]) {
  test(`groupCount=${groupCount}: generates valid 3rd & 4th bracket with automatic byes and completes cleanly`, async () => {
    const { rows, request } = await harness();
    const playerCount = groupCount * 4;
    const createRes = await request("post", api.tournaments.create.path, {
      name: `${groupCount}-Group Event`,
      type: "MULTI_STAGE",
      randomize: false,
      playerNames: Array.from({ length: playerCount }, (_, i) => `P${i + 1}`),
      settings: {
        groupCount,
        groupBestOf: 3,
        promotedPerGroup: 2,
        seeded: true,
        enableThirdAndFourthPlaceBracket: true,
        consolationPointsPolicy: "v2",
      },
    });
    const tournamentId = createRes.data.id;
    await finishGroupStage(request, rows, tournamentId);

    const t34Matches = rows.matches.filter(m => m.tournamentId === tournamentId && m.roundKey.startsWith("T34_"));
    const playableT34 = t34Matches.filter(m => !(m.status === "COMPLETED" && m.playerBId === null));
    const expectedPlayable = groupCount * 2 - 1;
    assert.equal(playableT34.length, expectedPlayable, `${groupCount} groups has ${expectedPlayable} playable consolation matches`);

    const byes = t34Matches.filter(m => m.status === "COMPLETED" && m.playerBId === null);
    for (const bye of byes) {
      assert.equal(bye.boardNumber, null, "bye match does not occupy a physical board");
      assert.equal(bye.scoreA, 0, "bye match does not fabricate legs");
    }

    // Complete main first, verify tournament stays IN_PROGRESS until consolation completes
    for (const rk of ["R16", "QF", "SF", "F"]) {
      for (const m of rows.matches.filter(item => item.tournamentId === tournamentId && item.roundKey === rk)) {
        if (m.status === "COMPLETED") continue;
        assert.ok(m.playerAId && m.playerBId);
        await request("put", api.matches.update.path, {
          scoreA: 2, scoreB: 0, winnerId: m.playerAId,
        }, { id: `${m.id}` });
      }
    }
    assert.notEqual(rows.tournaments[0].status, "COMPLETED", "main finishing first waits for consolation");

    for (const rk of ["T34_R16", "T34_QF", "T34_SF", "T34_F"]) {
      for (const m of rows.matches.filter(item => item.tournamentId === tournamentId && item.roundKey === rk)) {
        if (m.status === "COMPLETED") continue;
        assert.ok(m.playerAId && m.playerBId, `${rk} match ${m.id} has confirmed players`);
        await request("put", api.matches.update.path, {
          scoreA: 2, scoreB: 0, winnerId: m.playerAId,
        }, { id: `${m.id}` });
      }
    }
    assert.equal(rows.tournaments[0].status, "COMPLETED");
  });
}

test("league points v2 vs legacy policy preserves historical results and excludes Bronze bonus in v2", () => {
  const matches = [
    { stage: "KNOCKOUT", roundKey: "SF", status: "COMPLETED", playerAId: 1, playerBId: 2, winnerId: 1 },
    { stage: "KNOCKOUT", roundKey: "SF", status: "COMPLETED", playerAId: 3, playerBId: 4, winnerId: 3 },
    { stage: "KNOCKOUT", roundKey: "BRONZE", status: "COMPLETED", playerAId: 2, playerBId: 4, winnerId: 2 },
    { stage: "KNOCKOUT", roundKey: "F", status: "COMPLETED", playerAId: 1, playerBId: 3, winnerId: 1 },
    { stage: "KNOCKOUT", roundKey: "T34_R16", status: "COMPLETED", playerAId: 10, playerBId: 11, winnerId: 10 },
    { stage: "KNOCKOUT", roundKey: "T34_QF", status: "COMPLETED", playerAId: 10, playerBId: 12, winnerId: 10 },
    { stage: "KNOCKOUT", roundKey: "T34_SF", status: "COMPLETED", playerAId: 10, playerBId: 13, winnerId: 10 },
    { stage: "KNOCKOUT", roundKey: "T34_F", status: "COMPLETED", playerAId: 10, playerBId: 14, winnerId: 10 },
  ];

  // Legacy policy: Bronze winner gets 25; consolation finishes get 5
  assert.equal(getTournamentLeaguePoints(2, matches, true, "legacy"), 25);
  assert.equal(getTournamentLeaguePoints(10, matches, true, "legacy"), 5);

  // V2 policy: Bronze awards no extra points (SF loser keeps 20); consolation finishes follow exact table
  assert.equal(getTournamentLeaguePoints(2, matches, true, "v2"), 20);
  assert.equal(getTournamentLeaguePoints(10, matches, true, "v2"), 20); // Consolation winner
  assert.equal(getTournamentLeaguePoints(14, matches, true, "v2"), 15); // Consolation runner-up
  assert.equal(getTournamentLeaguePoints(13, matches, true, "v2"), 10); // Consolation SF
  assert.equal(getTournamentLeaguePoints(12, matches, true, "v2"), 8);  // Consolation QF
  assert.equal(getTournamentLeaguePoints(11, matches, true, "v2"), 6);  // Consolation R16
  assert.equal(getTournamentLeaguePoints(99, matches, true, "v2"), 5);  // Group elimination
});

test("rounds helper builds R16, QF, SF, F for 5–8 groups", () => {
  assert.deepEqual(
    getThirdFourthPlaceRounds(16).map(r => [r.roundKey, r.matchCount]),
    [["T34_R16", 8], ["T34_QF", 4], ["T34_SF", 2], ["T34_F", 1]],
  );
  assert.deepEqual(
    getThirdFourthPlaceRounds(4).map(r => [r.roundKey, r.matchCount]),
    [["T34_SF", 2], ["T34_F", 1]],
  );
});

test("server automatically persists internal consolationPointsPolicy for both consolation formats regardless of league association", async () => {
  const { rows, request } = await harness();

  const standard = await request("post", api.tournaments.create.path, {
    name: "Standard Standalone",
    type: "MULTI_STAGE",
    randomize: false,
    playerNames: Array.from({ length: 16 }, (_, i) => `S${i + 1}`),
    settings: { groupCount: 4, groupBestOf: 3, promotedPerGroup: 2 },
  });
  assert.equal(standard.data.settings.consolationPointsPolicy, undefined);

  const tp = await request("post", api.tournaments.create.path, {
    name: "3rd Place Standalone",
    type: "MULTI_STAGE",
    randomize: false,
    playerNames: Array.from({ length: 16 }, (_, i) => `T${i + 1}`),
    settings: { groupCount: 4, groupBestOf: 3, promotedPerGroup: 2, enableThirdPlaceBracket: true },
  });
  assert.equal(tp.data.settings.consolationPointsPolicy, "v2");

  const t34 = await request("post", api.tournaments.create.path, {
    name: "3rd & 4th Standalone",
    type: "MULTI_STAGE",
    randomize: false,
    playerNames: Array.from({ length: 16 }, (_, i) => `C${i + 1}`),
    settings: { groupCount: 4, groupBestOf: 3, promotedPerGroup: 2, enableThirdAndFourthPlaceBracket: true },
  });
  assert.equal(t34.data.settings.consolationPointsPolicy, "v2");
  assert.equal(rows.tournaments.every(t => t.leagueId === null), true);
});

test("standalone 24-player tournament contributes 0 until associated, then exactly 277, and cleanly removes/reassociates without duplication", async () => {
  const { rows, request } = await harness();
  rows.leagues.push({ id: 1, userId: 1, name: "2026/27 Season", shareToken: "season-2627-auto", promotionCount: 8, relegationCount: 0 });

  // Create standalone (no leagueId, no consolationPointsPolicy in request)
  const createRes = await request("post", api.tournaments.create.path, {
    name: "Standalone 24P",
    type: "MULTI_STAGE",
    randomize: false,
    playerNames: Array.from({ length: 24 }, (_, i) => `Player ${String(i + 1).padStart(2, "0")}`),
    settings: {
      groupCount: 4,
      groupBestOf: 3,
      promotedPerGroup: 2,
      seeded: true,
      enableThirdAndFourthPlaceBracket: true,
    },
  });
  const tournamentId = createRes.data.id;
  assert.equal(createRes.data.settings.consolationPointsPolicy, "v2");

  await finishGroupStage(request, rows, tournamentId);
  for (const rk of ["QF", "SF", "F", "T34_QF", "T34_SF", "T34_F"]) {
    for (const m of rows.matches.filter(item => item.tournamentId === tournamentId && item.roundKey === rk)) {
      if (m.status === "COMPLETED") continue;
      await request("put", api.matches.update.path, {
        scoreA: Math.ceil(m.bestOf / 2),
        scoreB: 0,
        winnerId: m.playerAId,
      }, { id: `${m.id}` });
    }
  }
  assert.equal(rows.tournaments[0].status, "COMPLETED");

  // Standalone: league receives 0 points, 0 attendance, 0 wins
  const beforeAssoc = await request("get", "/api/leagues/:id/standings", {}, { id: "1" });
  assert.equal(beforeAssoc.data.standings.length, 0);

  // Associate completed tournament with league
  await request("put", "/api/tournaments/:id/league", { leagueId: 1 }, { id: `${tournamentId}` });
  assert.equal(rows.tournaments[0].settings.consolationPointsPolicy, "v2");

  const afterAssoc = await request("get", "/api/leagues/:id/standings", {}, { id: "1" });
  assert.equal(afterAssoc.data.standings.length, 24);
  assert.equal(afterAssoc.data.standings.reduce((s: number, r: any) => s + r.points, 0), 277);
  assert.equal(afterAssoc.data.standings.reduce((s: number, r: any) => s + r.wins, 0), 1);
  assert.deepEqual(afterAssoc.data.pointsSummary, {
    hasConsolationPoints: true,
    hasHistoricalLegacyTournaments: false,
  });

  const publicAfterAssoc = await request("get", "/api/public/league/:shareToken", {}, { shareToken: "season-2627-auto" });
  assert.equal(publicAfterAssoc.data.standings.reduce((s: number, r: any) => s + r.points, 0), 277);
  assert.deepEqual(publicAfterAssoc.data.pointsSummary, {
    hasConsolationPoints: true,
    hasHistoricalLegacyTournaments: false,
  });

  // Remove association: league returns to 0 while tournament results & policy remain intact
  await request("put", "/api/tournaments/:id/league", { leagueId: null }, { id: `${tournamentId}` });
  const afterRemove = await request("get", "/api/leagues/:id/standings", {}, { id: "1" });
  assert.equal(afterRemove.data.standings.length, 0);
  assert.equal(rows.tournaments[0].status, "COMPLETED");
  assert.equal(rows.tournaments[0].settings.consolationPointsPolicy, "v2");

  // Reassociate: exact 277 points again, no duplication
  await request("put", "/api/tournaments/:id/league", { leagueId: 1 }, { id: `${tournamentId}` });
  const afterReassoc = await request("get", "/api/leagues/:id/standings", {}, { id: "1" });
  assert.equal(afterReassoc.data.standings.reduce((s: number, r: any) => s + r.points, 0), 277);
  assert.ok(afterReassoc.data.standings.every((r: any) => r.tournaments === 1));
});

test("historical legacy consolation tournament in a league retains original points alongside a new automatic v2 tournament", async () => {
  const { rows, request } = await harness();
  rows.leagues.push({ id: 1, userId: 1, name: "Mixed Season", shareToken: "mixed-season", promotionCount: 4, relegationCount: 0 });

  // Seed a historical tournament with enableThirdPlaceBracket: true and NO consolationPointsPolicy
  rows.tournaments.push({
    id: 1,
    userId: 1,
    leagueId: 1,
    name: "Historical Legacy Event",
    type: "MULTI_STAGE",
    status: "COMPLETED",
    settings: { groupCount: 2, enableThirdPlaceBracket: true },
  });
  rows.players.push(
    { id: 1, tournamentId: 1, name: "Legacy Main Winner" },
    { id: 2, tournamentId: 1, name: "Legacy Consolation Winner" },
  );
  rows.matches.push(
    { id: 1, tournamentId: 1, stage: "KNOCKOUT", roundKey: "F", status: "COMPLETED", playerAId: 1, playerBId: 99, winnerId: 1, scoreA: 3, scoreB: 0, order: 1 },
    { id: 2, tournamentId: 1, stage: "KNOCKOUT", roundKey: "TP_F", status: "COMPLETED", playerAId: 2, playerBId: 98, winnerId: 2, scoreA: 3, scoreB: 0, order: 2 },
  );

  // Create a new 3rd-place consolation tournament in the same league (no client policy passed)
  const newTp = await request("post", api.tournaments.create.path, {
    name: "New Auto Consolation Event",
    type: "MULTI_STAGE",
    leagueId: 1,
    randomize: false,
    playerNames: ["New A", "New B", "New C", "New D", "New E", "New F"],
    settings: { groupCount: 2, groupBestOf: 3, promotedPerGroup: 2, enableThirdPlaceBracket: true },
  });
  assert.equal(newTp.data.settings.consolationPointsPolicy, "v2");

  const standingsRes = await request("get", "/api/leagues/:id/standings", {}, { id: "1" });
  const legacyWinner = standingsRes.data.standings.find((s: any) => s.name === "Legacy Consolation Winner");
  assert.equal(legacyWinner.points, 5, "historical tournament without v2 policy retains legacy 5 points");
  assert.deepEqual(standingsRes.data.pointsSummary, {
    hasConsolationPoints: true,
    hasHistoricalLegacyTournaments: true,
  });
});

test("progressive group completion populates 3rd & 4th place qualifiers immediately as each group finishes (including out-of-order and partial recovery)", async () => {
  const { rows, request } = await harness();
  const createRes = await request("post", api.tournaments.create.path, {
    name: "Progressive 4-Group Test",
    type: "MULTI_STAGE",
    randomize: false,
    playerNames: Array.from({ length: 24 }, (_, i) => `P${String(i + 1).padStart(2, "0")}`),
    settings: {
      groupCount: 4,
      groupBestOf: 3,
      promotedPerGroup: 2,
      seeded: true,
      enableThirdAndFourthPlaceBracket: true,
    },
  });
  const tournamentId = createRes.data.id;
  const groups = rows.groups.filter(g => g.tournamentId === tournamentId).sort((a, b) => a.id - b.id);
  const completeGroup = async (groupId: number, viaScorer = false, boardNumber = 1) => {
    const gms = rows.matches.filter(m => m.tournamentId === tournamentId && m.groupId === groupId);
    for (const m of gms) {
      const aWins = m.playerAId < m.playerBId;
      if (viaScorer) {
        await request("post", "/api/scorer/matches/:matchId/start", {}, { matchId: `${m.id}` }, { tournamentId, boardNumber });
        await request("put", "/api/scorer/matches/:matchId", {
          scoreA: aWins ? 2 : 0,
          scoreB: aWins ? 0 : 2,
        }, { matchId: `${m.id}` }, { tournamentId, boardNumber });
      } else {
        await request("put", api.matches.update.path, {
          scoreA: aWins ? 2 : 0,
          scoreB: aWins ? 0 : 2,
          winnerId: aWins ? m.playerAId : m.playerBId,
        }, { id: `${m.id}` });
      }
    }
  };

  // Complete ONLY Group A (while Groups B, C, D remain unfinished)
  await completeGroup(groups[0].id, false);

  const mainQFsAfterA = rows.matches
    .filter(m => m.tournamentId === tournamentId && m.roundKey === "QF")
    .sort((a, b) => a.order - b.order);
  const t34QFsAfterA = rows.matches
    .filter(m => m.tournamentId === tournamentId && m.roundKey === "T34_QF")
    .sort((a, b) => a.order - b.order);

  // Main QF1 has 1st Group A, Main QF4 has 2nd Group A; unfinished Group B/C/D slots stay null
  assert.ok(mainQFsAfterA[0].playerAId !== null && mainQFsAfterA[0].playerBId === null);
  assert.ok(mainQFsAfterA[3].playerAId !== null && mainQFsAfterA[3].playerBId === null);
  assert.equal(mainQFsAfterA[1].playerAId, null);
  assert.equal(mainQFsAfterA[2].playerAId, null);

  // Consolation T34_QF1 IMMEDIATELY has 3rd Group A, T34_QF4 IMMEDIATELY has 4th Group A
  assert.ok(t34QFsAfterA[0].playerAId !== null && t34QFsAfterA[0].playerBId === null, "3rd Group A populated immediately");
  assert.ok(t34QFsAfterA[3].playerAId !== null && t34QFsAfterA[3].playerBId === null, "4th Group A populated immediately");
  assert.equal(t34QFsAfterA[1].playerAId, null, "unfinished Group C remains null");
  assert.equal(t34QFsAfterA[2].playerAId, null, "unfinished Group C/D remains null");
  assert.notEqual(t34QFsAfterA[0].playerAId, mainQFsAfterA[0].playerAId);
  assert.notEqual(t34QFsAfterA[3].playerAId, mainQFsAfterA[3].playerAId);

  // Simulate Tournament 460 broken state (wipe T34_QF slots) and verify GET /api/tournaments/:id recovers them idempotently
  const expectedA3 = t34QFsAfterA[0].playerAId;
  const expectedA4 = t34QFsAfterA[3].playerAId;
  t34QFsAfterA[0].playerAId = null;
  t34QFsAfterA[3].playerAId = null;
  const recovered = await request("get", api.tournaments.get.path, {}, { id: `${tournamentId}` });
  const recoveredT34 = recovered.data.matches
    .filter((m: any) => m.roundKey === "T34_QF")
    .sort((a: any, b: any) => a.order - b.order);
  assert.equal(recoveredT34[0].playerAId, expectedA3, "partial recovery restores 3rd Group A");
  assert.equal(recoveredT34[3].playerAId, expectedA4, "partial recovery restores 4th Group A");
  assert.equal(recoveredT34[0].boardNumber, 3, "board assignment preserved");
  assert.equal(recoveredT34[3].boardNumber, 4, "board assignment preserved");

  // Complete remaining groups out of order: Group D via scorer tablet, then Group B, then Group C
  await completeGroup(groups[3].id, true, 4);
  const t34AfterD = rows.matches
    .filter(m => m.tournamentId === tournamentId && m.roundKey === "T34_QF")
    .sort((a, b) => a.order - b.order);
  assert.ok(t34AfterD[1].playerBId !== null && t34AfterD[1].playerAId === null, "4th Group D populated via scorer while Group C pending");
  assert.ok(t34AfterD[2].playerBId !== null && t34AfterD[2].playerAId === null, "3rd Group D populated via scorer while Group C pending");

  await completeGroup(groups[1].id, false);
  await completeGroup(groups[2].id, false);
  const t34All = rows.matches
    .filter(m => m.tournamentId === tournamentId && m.roundKey === "T34_QF")
    .sort((a, b) => a.order - b.order);
  assert.ok(t34All.every(m => m.playerAId !== null && m.playerBId !== null), "all 8 consolation qualifiers populated");
  const allMainIds = new Set(mainQFsAfterA.map(m => rows.matches.find(x => x.id === m.id)).flatMap(m => [m.playerAId, m.playerBId]));
  const allT34Ids = new Set(t34All.flatMap(m => [m.playerAId, m.playerBId]));
  assert.equal(allMainIds.size, 8);
  assert.equal(allT34Ids.size, 8);
  for (const id of allMainIds) assert.equal(allT34Ids.has(id), false);
});

test("consolation placeholder labels mirror main knockout pairings for 2–8 groups", () => {
  const names = ["Group A", "Group B", "Group C", "Group D", "Group E", "Group F", "Group G", "Group H"];

  // Unseeded 4-group pairings: QF1 A1vB2, QF2 C2vD1, QF3 C1vD2, QF4 A2vB1 -> mirrored 3rd/4th
  const unseeded4 = getGroupToKnockoutPairings(4, 4, { seeded: false });
  assert.deepEqual(
    unseeded4.map(p => [
      formatKnockoutSlotLabel(names[p.aGroupIdx], p.aPos, true),
      formatKnockoutSlotLabel(names[p.bGroupIdx], p.bPos, true),
    ]),
    [
      ["3rd Group A", "4th Group B"],
      ["4th Group C", "3rd Group D"],
      ["3rd Group C", "4th Group D"],
      ["4th Group A", "3rd Group B"],
    ],
  );

  // Seeded 4-group pairings: QF1 A1vB2, QF2 C1vD2, QF3 C2vD1, QF4 A2vB1 -> mirrored 3rd/4th
  const seeded4 = getGroupToKnockoutPairings(4, 4, { seeded: true });
  assert.deepEqual(
    seeded4.map(p => [
      formatKnockoutSlotLabel(names[p.aGroupIdx], p.aPos, true),
      formatKnockoutSlotLabel(names[p.bGroupIdx], p.bPos, true),
    ]),
    [
      ["3rd Group A", "4th Group B"],
      ["3rd Group C", "4th Group D"],
      ["4th Group C", "3rd Group D"],
      ["4th Group A", "3rd Group B"],
    ],
  );

  // 3-group pairings include exact Bye slots
  const groups3 = getGroupToKnockoutPairings(3, 4, { seeded: true });
  assert.equal(groups3.filter(p => p.bGroupIdx < 0).length, 2, "3-group QF has 2 bye slots");
});
