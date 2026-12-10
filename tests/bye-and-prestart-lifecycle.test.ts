import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { api } from "../shared/routes";
import {
  distributePlayersAndByesAcrossGroups,
  getBalancedGroupSizes,
  getLegsToWin,
} from "../shared/bye-utils";
import { calcStandings } from "../client/src/lib/standings";

const reqMod = createRequire(import.meta.url);

let routesCode: string | null = null;

async function loadRoutesCode(): Promise<string> {
  if (routesCode) return routesCode;
  const bundle = await build({
    entryPoints: ["server/routes.ts"],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    packages: "external",
    plugins: [{
      name: "bye-test-double",
      setup(b) {
        b.onResolve({ filter: /^\.\/(storage|socket|db)$/ }, a => ({ path: a.path, namespace: "td" }));
        b.onLoad({ filter: /.*/, namespace: "td" }, a => ({
          contents: a.path === "./storage"
            ? "export const storage = TEST_STORAGE;"
            : a.path === "./db"
              ? "export const db = null; export const pool = null;"
              : "export const liveScoringCache = new Map(); export const emitMatchUpdate=()=>{}; export const emitBoardMatchUpdate=()=>{}; export const emitTournamentUpdate=()=>{}; export const emitLegScoring=()=>{}; export const clearLiveScoringCache=()=>{}; export const clearLiveScoringForTournament=()=>{};",
          loader: "js",
        }));
      },
    }],
  });
  routesCode = bundle.outputFiles[0].text;
  return routesCode;
}

async function createHarness() {
  const code = await loadRoutesCode();
  const rows: Record<string, any[]> = {
    tournaments: [],
    players: [],
    groups: [],
    memberships: [],
    matches: [],
    leagues: [{ id: 1, userId: 1, name: "Kineton Open", shareToken: "kineton-share" }],
  };
  const copy = <T>(v: T): T => structuredClone(v);
  let nextIds: Record<string, number> = { tournaments: 1, players: 1, groups: 1, memberships: 1, matches: 1 };
  const ins = (t: string, v: any) => {
    const r = { id: nextIds[t]++, ...copy(v) };
    if (t === "players") Object.assign(r, { isBye: Boolean(r.isBye), seed: r.seed ?? null });
    if (t === "matches") {
      Object.assign(r, {
        groupId: r.groupId ?? null,
        playerAId: r.playerAId ?? null,
        playerBId: r.playerBId ?? null,
        scoreA: r.scoreA ?? 0,
        scoreB: r.scoreB ?? 0,
        winnerId: r.winnerId ?? null,
        boardNumber: r.boardNumber ?? null,
        scorerId: r.scorerId ?? null,
        scorerName: r.scorerName ?? null,
      });
    }
    rows[t].push(r);
    return copy(r);
  };

  const storage = new Proxy({
    sessionStore: undefined,
    getAllTournaments: async () => copy(rows.tournaments),
    getTournament: async (id: number) => copy(rows.tournaments.find(x => x.id === id)),
    getTournamentByShareToken: async (tok: string) => copy(rows.tournaments.find(x => x.shareToken === tok)),
    createTournament: async (v: any) => ins("tournaments", { shareToken: `share-${nextIds.tournaments}`, ...v }),
    updateTournament: async (id: number, p: any) => {
      const x = rows.tournaments.find(y => y.id === id);
      Object.assign(x, copy(p));
      return copy(x);
    },
    getPlayersByTournamentId: async (tid: number) => copy(rows.players.filter(x => x.tournamentId === tid)),
    createPlayer: async (v: any) => ins("players", v),
    updatePlayer: async (id: number, p: any) => {
      const x = rows.players.find(y => y.id === id);
      Object.assign(x, copy(p));
      return copy(x);
    },
    deletePlayer: async (id: number) => {
      rows.players = rows.players.filter(x => x.id !== id);
      rows.memberships = rows.memberships.filter(x => x.playerId !== id);
    },
    getGroupsByTournamentId: async (tid: number) => copy(rows.groups.filter(x => x.tournamentId === tid)),
    createGroup: async (v: any) => ins("groups", v),
    createGroupMembership: async (v: any) => ins("memberships", v),
    getGroupMembershipsByTournamentId: async (tid: number) => {
      const g = new Set(rows.groups.filter(x => x.tournamentId === tid).map(x => x.id));
      return copy(rows.memberships.filter(x => g.has(x.groupId)));
    },
    getMatchesByTournamentId: async (tid: number) => copy(rows.matches.filter(x => x.tournamentId === tid)),
    getMatch: async (id: number) => copy(rows.matches.find(x => x.id === id)),
    createMatch: async (v: any) => ins("matches", v),
    updateMatch: async (id: number, p: any) => {
      const x = rows.matches.find(y => y.id === id);
      Object.assign(x, copy(p));
      return copy(x);
    },
    resetTournamentData: async (tid: number) => {
      const gIds = new Set(rows.groups.filter(g => g.tournamentId === tid).map(g => g.id));
      rows.matches = rows.matches.filter(m => m.tournamentId !== tid);
      rows.memberships = rows.memberships.filter(gm => !gIds.has(gm.groupId));
      rows.groups = rows.groups.filter(g => g.tournamentId !== tid);
    },
    getMatchNotesByMatchIds: async () => [],
    getMatchNote: async () => undefined,
    getLeague: async (id: number) => copy(rows.leagues.find(x => x.id === id)),
    getLeagueByShareToken: async (tok: string) => copy(rows.leagues.find(x => x.shareToken === tok)),
    getTournamentsByLeagueId: async (lid: number) => copy(rows.tournaments.filter(x => x.leagueId === lid)),
    getLeagueManualResults: async () => [],
    getUser: async (id: number) => ({ id, name: "Organiser", email: "org@test.com", isSuperUser: false }),
    isTournamentCollaborator: async () => false,
  }, { get(t: any, k: string) { return k in t ? t[k] : async () => []; } });

  const routes = new Map<string, any[]>();
  const app: any = {
    use() {},
    get(p: string, ...h: any[]) { routes.set("get:" + p, h); },
    post(p: string, ...h: any[]) { routes.set("post:" + p, h); },
    put(p: string, ...h: any[]) { routes.set("put:" + p, h); },
    patch(p: string, ...h: any[]) { routes.set("patch:" + p, h); },
    delete(p: string, ...h: any[]) { routes.set("delete:" + p, h); },
  };
  const mod = { exports: {} as any };
  new Function("require", "module", "exports", "TEST_STORAGE", code)(reqMod, mod, mod.exports, storage);
  await mod.exports.registerRoutes({} as any, app);

  const request = async (method: string, path: string, body: any = {}, params: any = {}) => {
    const h = routes.get(`${method}:${path}`);
    assert.ok(h, `Route not found: ${method} ${path}`);
    const req: any = {
      method: method.toUpperCase(),
      path,
      params,
      body: copy(body),
      query: {},
      headers: {},
      isAuthenticated: () => true,
      user: { id: 1, isSuperUser: false },
    };
    const res: any = {
      statusCode: 200,
      data: undefined,
      status(c: number) { this.statusCode = c; return this; },
      json(d: any) { this.data = copy(d); return this; },
      sendStatus(c: number) { this.statusCode = c; return this; },
    };
    let i = 0;
    const next = async (e?: any) => {
      if (e) throw e;
      const fn = h[i++];
      if (fn) await fn(req, res, next);
    };
    await next();
    return res;
  };

  return { rows, request };
}

test("shared BYE helpers compute exact format legs-to-win and balanced group/BYE distributions", () => {
  assert.equal(getLegsToWin(1), 1);
  assert.equal(getLegsToWin(3), 2);
  assert.equal(getLegsToWin(5), 3);
  assert.equal(getLegsToWin(7), 4);
  assert.equal(getLegsToWin(9), 5);

  assert.deepEqual(getBalancedGroupSizes(24, 4), [6, 6, 6, 6]);
  assert.deepEqual(getBalancedGroupSizes(21, 4), [6, 5, 5, 5]);
  assert.deepEqual(getBalancedGroupSizes(19, 4), [5, 5, 5, 4]);

  const real19 = Array.from({ length: 19 }, (_, i) => ({ id: i + 1, isBye: false }));
  const byes5 = Array.from({ length: 5 }, (_, i) => ({ id: 100 + i, isBye: true }));
  const dist = distributePlayersAndByesAcrossGroups(real19, byes5, 4);
  assert.deepEqual(dist.map(g => g.length), [6, 6, 6, 6]);
  assert.deepEqual(dist.map(g => g.filter(p => p.isBye).length), [2, 1, 1, 1]);
});

test("pre-start lifecycle: create empty tournament weeks in advance, manage players, enforce capacity, and edit settings", async () => {
  const { rows, request } = await createHarness();

  // Create tournament with 0 registered players for a future date
  const createRes = await request("post", api.tournaments.create.path, {
    name: "Kineton Open — Future Event",
    type: "MULTI_STAGE",
    leagueId: 1,
    eventDate: "2027-01-15",
    randomize: false,
    playerNames: [],
    settings: {
      targetCapacity: 24,
      groupCount: 4,
      groupBestOf: 3,
      promotedPerGroup: 2,
      seeded: true,
      pointsForWin: 2,
      pointsForLoss: 0,
      enableThirdAndFourthPlaceBracket: true,
      enableBronzeMedalMatch: true,
    },
  });
  assert.equal(createRes.statusCode, 201);
  const tid = createRes.data.id;
  assert.equal(createRes.data.status, "NOT_STARTED");
  assert.equal(rows.players.length, 0);
  assert.equal(rows.groups.length, 0);
  assert.equal(rows.matches.length, 0);

  // Empty NOT_STARTED tournament must not award league points or appear in league standings
  const leagueBefore = await request("get", "/api/leagues/:id/standings", {}, { id: "1" });
  assert.equal(leagueBefore.data.standings.length, 0);

  // Public view works before start
  const pubBefore = await request("get", api.public.get.path, {}, { shareToken: createRes.data.shareToken });
  assert.equal(pubBefore.statusCode, 200);
  assert.equal(pubBefore.data.tournament.status, "NOT_STARTED");
  assert.equal(pubBefore.data.matches.length, 0);

  // Register 1 player individually and 18 via bulk paste (total 19)
  const addOne = await request("post", "/api/tournaments/:id/players", { name: "Alice" }, { id: `${tid}` });
  assert.equal(addOne.statusCode, 201);

  const bulkRes = await request("post", api.tournaments.bulkPlayers.path, {
    players: Array.from({ length: 18 }, (_, i) => ({ name: `Player ${i + 2}` })),
    replace: false,
  }, { id: `${tid}` });
  assert.equal(bulkRes.statusCode, 200);
  assert.equal(rows.players.length, 19);

  // Attempting to register 6 more players exceeds capacity (19 + 6 = 25 > 24)
  const overCap = await request("post", api.tournaments.bulkPlayers.path, {
    players: Array.from({ length: 6 }, (_, i) => ({ name: `Extra ${i + 1}` })),
    replace: false,
  }, { id: `${tid}` });
  assert.equal(overCap.statusCode, 400);
  assert.equal(rows.players.length, 19);

  // Decreasing capacity below registered players (18 < 19) is rejected without deleting players
  const badShrink = await request("put", "/api/tournaments/:id/configuration", {
    type: "MULTI_STAGE",
    settings: { targetCapacity: 18, groupCount: 4, groupBestOf: 3, enableThirdAndFourthPlaceBracket: true },
  }, { id: `${tid}` });
  assert.equal(badShrink.statusCode, 400);
  assert.equal(rows.players.length, 19);

  // Increasing capacity to 28 and back to 24 succeeds and preserves all 19 registered players
  const grow = await request("put", "/api/tournaments/:id/configuration", {
    type: "MULTI_STAGE",
    settings: { targetCapacity: 28, groupCount: 4, groupBestOf: 5, enableThirdAndFourthPlaceBracket: true },
  }, { id: `${tid}` });
  assert.equal(grow.statusCode, 200);
  assert.equal(grow.data.tournament.settings.targetCapacity, 28);
  assert.equal(rows.players.length, 19);

  const backTo24 = await request("put", "/api/tournaments/:id/configuration", {
    type: "MULTI_STAGE",
    settings: { targetCapacity: 24, groupCount: 4, groupBestOf: 3, enableThirdAndFourthPlaceBracket: true, enableBronzeMedalMatch: true },
  }, { id: `${tid}` });
  assert.equal(backTo24.statusCode, 200);
  assert.equal(rows.players.length, 19);

  // Remove a player and re-add them
  const delRes = await request("delete", "/api/tournaments/:id/players/:playerId", {}, { id: `${tid}`, playerId: `${addOne.data.id}` });
  assert.equal(delRes.statusCode, 200);
  assert.equal(rows.players.length, 18);
  await request("post", "/api/tournaments/:id/players", { name: "Alice" }, { id: `${tid}` });
  assert.equal(rows.players.length, 19);
});

for (const realCount of [24, 23, 22, 21, 20, 19]) {
  for (const boardRotation of [false, true]) {
    test(`24-player 4-group Multi-Stage with ${realCount} real players (rotation=${boardRotation}) distributes BYEs, auto-resolves, protects league legs, and completes`, async () => {
      const { rows, request } = await createHarness();
      const expectedByes = 24 - realCount;

      const createRes = await request("post", api.tournaments.create.path, {
        name: `KO ${realCount} rot=${boardRotation}`,
        type: "MULTI_STAGE",
        leagueId: 1,
        eventDate: "2026-12-20",
        randomize: false,
        playerNames: [],
        settings: {
          targetCapacity: 24,
          groupCount: 4,
          groupBestOf: 3,
          promotedPerGroup: 2,
          seeded: true,
          pointsForWin: 2,
          pointsForLoss: 0,
          groupScheduleMode: boardRotation ? "board_rotation" : "standard",
          numberOfBoards: boardRotation ? 2 : undefined,
          enableThirdAndFourthPlaceBracket: true,
          enableBronzeMedalMatch: true,
        },
      });
      assert.equal(createRes.statusCode, 201);
      const tid = createRes.data.id;

      await request("post", api.tournaments.bulkPlayers.path, {
        players: Array.from({ length: realCount }, (_, i) => ({ name: `Real ${i + 1}` })),
        replace: false,
      }, { id: `${tid}` });

      // Start tournament atomically
      const startRes = await request("post", "/api/tournaments/:id/start", {}, { id: `${tid}` });
      assert.equal(startRes.statusCode, 200);
      assert.equal(startRes.data.realPlayerCount, realCount);
      assert.equal(startRes.data.byeCount, expectedByes);
      assert.equal(startRes.data.tournament.status, "IN_PROGRESS");

      // Idempotent second start request must NOT duplicate BYEs or matches
      const matchCountAfterStart = rows.matches.length;
      const startAgain = await request("post", "/api/tournaments/:id/start", {}, { id: `${tid}` });
      assert.equal(startAgain.statusCode, 200);
      assert.equal(startAgain.data.alreadyStarted, true);
      assert.equal(rows.matches.length, matchCountAfterStart);

      // Every group must preserve exact 6-position structure
      assert.equal(rows.groups.length, 4);
      const byeIds = new Set(rows.players.filter(p => p.isBye).map(p => p.id));
      assert.equal(byeIds.size, expectedByes);

      const groupSlotCounts = rows.groups.map(g => rows.memberships.filter(m => m.groupId === g.id).length);
      assert.deepEqual(groupSlotCounts, [6, 6, 6, 6]);

      const groupByeCounts = rows.groups.map(g =>
        rows.memberships.filter(m => m.groupId === g.id && byeIds.has(m.playerId)).length,
      );
      const maxByesInGroup = Math.max(...groupByeCounts);
      const minByesInGroup = Math.min(...groupByeCounts);
      assert.ok(maxByesInGroup - minByesInGroup <= 1, `BYEs evenly spread: ${groupByeCounts}`);
      if (realCount === 19) {
        assert.deepEqual(groupByeCounts, [2, 1, 1, 1]);
      }

      // Check every group BYE match is pre-completed with correct format legs (2-0 for Bo3), no board, no scorer
      const groupMatches = rows.matches.filter(m => m.stage === "GROUP");
      assert.equal(groupMatches.length, 60); // 4 groups * 15 fixtures
      let byeVsByeCount = 0;
      for (const m of groupMatches) {
        const aBye = byeIds.has(m.playerAId);
        const bBye = byeIds.has(m.playerBId);
        if (aBye && bBye) {
          byeVsByeCount++;
          assert.equal(m.status, "COMPLETED");
          assert.equal(m.winnerId, null);
          assert.equal(m.scoreA, 0);
          assert.equal(m.scoreB, 0);
          assert.equal(m.boardNumber, null);
          assert.equal(m.scorerId, null);
        } else if (aBye || bBye) {
          assert.equal(m.status, "COMPLETED");
          assert.equal(m.winnerId, aBye ? m.playerBId : m.playerAId);
          assert.equal(m.scoreA, aBye ? 0 : 2);
          assert.equal(m.scoreB, bBye ? 0 : 2);
          assert.equal(m.boardNumber, null);
          assert.equal(m.scorerId, null);
        } else {
          assert.equal(m.status, "PENDING");
          if (m.scorerId !== null) {
            assert.equal(byeIds.has(m.scorerId), false, "BYE must never be assigned as a match scorer");
          }
        }
      }
      if (realCount === 19) {
        assert.equal(byeVsByeCount, 1, "19 real players has exactly one BYE vs BYE match in Group A");
      }

      // Complete all pending real group matches (2-0 each)
      const pendingGroupMatches = groupMatches.filter(m => m.status === "PENDING");
      let totalRealGroupLegs = 0;
      for (const m of pendingGroupMatches) {
        await request("put", api.matches.update.path, { scoreA: 2, scoreB: 0 }, { id: `${m.id}` });
        totalRealGroupLegs += 2;
      }

      // Main QF & T34 QF must only contain real players (never BYE IDs)
      const koMatches = rows.matches.filter(m => m.stage !== "GROUP");
      for (const km of koMatches) {
        if (km.playerAId !== null) assert.equal(byeIds.has(km.playerAId), false);
        if (km.playerBId !== null) assert.equal(byeIds.has(km.playerBId), false);
      }

      // Complete all remaining knockout/consolation/bronze matches until tournament finishes
      let safety = 0;
      while (safety++ < 40) {
        const nextPending = rows.matches.find(
          m => m.stage !== "GROUP" && m.status === "PENDING" && m.playerAId !== null && m.playerBId !== null,
        );
        if (!nextPending) break;
        const winLegs = getLegsToWin(nextPending.bestOf);
        await request("put", api.matches.update.path, { scoreA: winLegs, scoreB: 0 }, { id: `${nextPending.id}` });
      }
      assert.equal(rows.tournaments[0].status, "COMPLETED");

      // Annual League Protection: no BYEs in standings, exact real player count, BYE legs excluded from league totals
      const leagueRes = await request("get", "/api/leagues/:id/standings", {}, { id: "1" });
      assert.equal(leagueRes.data.standings.length, realCount);
      assert.equal(leagueRes.data.standings.some((s: any) => s.name === "BYE"), false);

      const pubLeagueRes = await request("get", "/api/public/league/:shareToken", {}, { shareToken: "kineton-share" });
      assert.equal(pubLeagueRes.data.standings.length, realCount);
      assert.equal(pubLeagueRes.data.standings.some((s: any) => s.name === "BYE"), false);

      // Sum of league legsWon across all players must equal sum of real non-Bronze match legs ONLY (0 BYE legs)
      const expectedLeagueLegs = rows.matches
        .filter(m =>
          m.status === "COMPLETED" &&
          m.roundKey !== "BRONZE" &&
          m.playerAId !== null &&
          m.playerBId !== null &&
          !byeIds.has(m.playerAId) &&
          !byeIds.has(m.playerBId),
        )
        .reduce((sum, m) => sum + (m.scoreA || 0) + (m.scoreB || 0), 0);
      const actualLeagueLegs = leagueRes.data.standings.reduce((sum: number, s: any) => sum + s.legsWon, 0);
      assert.equal(actualLeagueLegs, expectedLeagueLegs, "BYE legs must not leak into annual league legsWon");
      assert.ok(totalRealGroupLegs > 0);
    });
  }
}

test("standings tie-breaker #5 excludes awarded BYE legs from darts-per-leg denominator and keeps BYEs at bottom", () => {
  const players = [
    { id: 1, name: "Alice", isBye: false, winningLegDarts: 36, recordedWinningLegs: 2 }, // 18.0 darts/leg real
    { id: 2, name: "Bob", isBye: false, winningLegDarts: 34, recordedWinningLegs: 2 },   // 17.0 darts/leg real (better!)
    { id: 3, name: "BYE", isBye: true, winningLegDarts: null, recordedWinningLegs: 0 },
  ];
  // Alice got a 2-0 BYE win (overall legsFor = 4, only 2 real legs with 36 darts)
  // Bob also has 4 legsFor (2 real legs with 34 darts + 2-0 win vs BYE)
  const matches = [
    { playerAId: 1, playerBId: 3, scoreA: 2, scoreB: 0, winnerId: 1, status: "COMPLETED" },
    { playerAId: 2, playerBId: 3, scoreA: 2, scoreB: 0, winnerId: 2, status: "COMPLETED" },
    { playerAId: 1, playerBId: 2, scoreA: 2, scoreB: 2, winnerId: null, status: "PENDING" },
  ];
  const standings = calcStandings(players, matches, 2, 0);
  assert.equal(standings[0].name, "Bob", "Bob (17.0 avg darts/real leg) ranks above Alice (18.0)");
  assert.equal(standings[1].name, "Alice");
  assert.equal(standings[2].name, "BYE", "BYE always ranks strictly below real players");
});

test("template copying preserves configured capacity without players/BYEs and derives capacity for older tournaments", async () => {
  const { request } = await createHarness();

  // New tournament with targetCapacity: 24 and 19 registered players
  const t1 = await request("post", api.tournaments.create.path, {
    name: "Monthly 24",
    type: "MULTI_STAGE",
    leagueId: 1,
    randomize: true,
    playerNames: [],
    settings: { targetCapacity: 24, groupCount: 4, groupBestOf: 3, enableThirdAndFourthPlaceBracket: true },
  });
  await request("post", api.tournaments.bulkPlayers.path, {
    players: Array.from({ length: 19 }, (_, i) => ({ name: `P${i + 1}` })),
    replace: false,
  }, { id: `${t1.data.id}` });
  await request("post", "/api/tournaments/:id/start", {}, { id: `${t1.data.id}` });

  const tpl1 = await request("get", "/api/tournaments/:id/template", {}, { id: `${t1.data.id}` });
  assert.equal(tpl1.statusCode, 200);
  assert.equal(tpl1.data.settings.targetCapacity, 24);
  assert.equal(tpl1.data.settings.randomizeSeeds, true);
  assert.equal("players" in tpl1.data, false);

  // Older tournament without targetCapacity (created with 16 players directly)
  const tOld = await request("post", api.tournaments.create.path, {
    name: "Legacy Format 16",
    type: "ROUND_ROBIN",
    randomize: false,
    playerNames: Array.from({ length: 16 }, (_, i) => `Old ${i + 1}`),
    settings: { groupCount: 4, groupBestOf: 3 },
  });
  const tplOld = await request("get", "/api/tournaments/:id/template", {}, { id: `${tOld.data.id}` });
  assert.equal(tplOld.statusCode, 200);
  assert.equal(tplOld.data.settings.targetCapacity, 16);
});

test("standalone Knockout, Double Elimination, Round Robin, and Legacy tournaments handle BYEs and progression cleanly", async () => {
  const { rows, request } = await createHarness();

  // 1. Standalone Knockout (capacity 8, 6 registered players -> 2 Round 1 BYEs auto-advance into SF!)
  const ko = await request("post", api.tournaments.create.path, {
    name: "KO 6 of 8",
    type: "KNOCKOUT",
    randomize: false,
    playerNames: [],
    settings: { targetCapacity: 8, knockoutBestOf: 5, knockoutBestOfByRound: { quarterFinal: 5, semiFinal: 7, final: 9 }, seeded: true },
  });
  await request("post", api.tournaments.bulkPlayers.path, {
    players: ["P1", "P2", "P3", "P4", "P5", "P6"].map(name => ({ name })),
    replace: false,
  }, { id: `${ko.data.id}` });
  await request("post", "/api/tournaments/:id/start", {}, { id: `${ko.data.id}` });

  const koMatches = rows.matches.filter(m => m.tournamentId === ko.data.id);
  const koQFs = koMatches.filter(m => m.roundKey === "QF");
  const koSFs = koMatches.filter(m => m.roundKey === "SF");
  assert.equal(koQFs.length, 4);
  const koByes = koQFs.filter(m => m.status === "COMPLETED");
  assert.equal(koByes.length, 2);
  for (const b of koByes) {
    assert.equal(Math.max(b.scoreA, b.scoreB), 3, "Bo5 QF BYE awards 3-0");
  }
  const advancedSfPlayers = koSFs.flatMap(m => [m.playerAId, m.playerBId]).filter(Boolean);
  assert.equal(advancedSfPlayers.length, 2, "Both Round 1 BYE winners automatically advance into SF");

  // 2. Standalone Double Elimination (capacity 8, 6 registered players -> 2 WB_R1 BYEs advance into WB_R2!)
  const de = await request("post", api.tournaments.create.path, {
    name: "DE 6 of 8",
    type: "DOUBLE_ELIMINATION",
    randomize: false,
    playerNames: [],
    settings: { targetCapacity: 8, knockoutBestOf: 3 },
  });
  await request("post", api.tournaments.bulkPlayers.path, {
    players: ["D1", "D2", "D3", "D4", "D5", "D6"].map(name => ({ name })),
    replace: false,
  }, { id: `${de.data.id}` });
  await request("post", "/api/tournaments/:id/start", {}, { id: `${de.data.id}` });

  const deMatches = rows.matches.filter(m => m.tournamentId === de.data.id);
  const wbR1Byes = deMatches.filter(m => m.roundKey === "WB_R1" && m.status === "COMPLETED");
  const wbR2Slots = deMatches.filter(m => m.roundKey === "WB_R2").flatMap(m => [m.playerAId, m.playerBId]).filter(Boolean);
  assert.equal(wbR1Byes.length, 2);
  assert.equal(wbR2Slots.length, 2, "Double Elimination WB_R1 BYE winners auto-advance to WB_R2");

  // 3. Legacy Tournament still creates Player 1..N and starts immediately
  const leg = await request("post", api.tournaments.create.path, {
    name: "Legacy 8",
    type: "ROUND_ROBIN",
    isLegacy: true,
    randomize: false,
    playerNames: Array.from({ length: 8 }, (_, i) => `Player ${i + 1}`),
    settings: { targetCapacity: 8, groupCount: 2, groupBestOf: 3 },
  });
  assert.equal(leg.statusCode, 201);
  assert.equal(leg.data.status, "IN_PROGRESS");
  assert.equal(rows.players.filter(p => p.tournamentId === leg.data.id).length, 8);
});
