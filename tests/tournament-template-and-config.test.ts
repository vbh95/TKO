import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { api } from "../shared/routes";
import {
  extractReusableTournamentConfig,
  hasTournamentBegun,
} from "../shared/tournament-config";

const bundle = await build({
  entryPoints: ["server/routes.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  plugins: [{
    name: "isolated-template-storage",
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
               ${["emitMatchUpdate", "emitBoardMatchUpdate", "emitTournamentUpdate", "emitLegScoring",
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
    collaborators: [],
  };
  const copy = (value: any) => structuredClone(value);
  const insert = (table: string, value: any) => {
    const row = { id: rows[table].length + 1, ...copy(value) };
    if (table === "matches") {
      Object.assign(row, {
        groupId: row.groupId ?? null,
        playerAId: row.playerAId ?? null,
        playerBId: row.playerBId ?? null,
        scoreA: row.scoreA ?? 0,
        scoreB: row.scoreB ?? 0,
        winnerId: row.winnerId ?? null,
        boardNumber: row.boardNumber ?? null,
      });
    }
    rows[table].push(row);
    return copy(row);
  };
  const storage = {
    getUser: async (id: number) => ({ id, name: `User ${id}`, email: `user${id}@tko.test`, isSuperUser: false }),
    getAllTournaments: async () => copy(rows.tournaments),
    getTournament: async (id: number) => copy(rows.tournaments.find(t => t.id === id)),
    createTournament: async (t: any) => insert("tournaments", { ...t, shareToken: t.shareToken ?? `tok-${rows.tournaments.length + 1}` }),
    updateTournament: async (id: number, patch: any) => {
      const t = rows.tournaments.find(x => x.id === id);
      Object.assign(t, copy(patch));
      return copy(t);
    },
    getPlayersByTournamentId: async (tid: number) => copy(rows.players.filter(p => p.tournamentId === tid)),
    createPlayer: async (p: any) => insert("players", p),
    getGroupsByTournamentId: async (tid: number) => copy(rows.groups.filter(g => g.tournamentId === tid)),
    createGroup: async (g: any) => insert("groups", g),
    getGroupMembershipsByTournamentId: async (tid: number) => {
      const gids = new Set(rows.groups.filter(g => g.tournamentId === tid).map(g => g.id));
      return copy(rows.memberships.filter(m => gids.has(m.groupId)));
    },
    createGroupMembership: async (m: any) => insert("memberships", m),
    getMatchesByTournamentId: async (tid: number) => copy(rows.matches.filter(m => m.tournamentId === tid)),
    getMatch: async (id: number) => copy(rows.matches.find(m => m.id === id)),
    createMatch: async (m: any) => insert("matches", m),
    createMatches: async (list: any[]) => list.map(m => insert("matches", m)),
    updateMatch: async (id: number, patch: any) => {
      const m = rows.matches.find(x => x.id === id);
      Object.assign(m, copy(patch));
      return copy(m);
    },
    resetTournamentData: async (tid: number) => {
      const gids = new Set(rows.groups.filter(g => g.tournamentId === tid).map(g => g.id));
      rows.memberships = rows.memberships.filter(m => !gids.has(m.groupId));
      rows.groups = rows.groups.filter(g => g.tournamentId !== tid);
      rows.matches = rows.matches.filter(m => m.tournamentId !== tid);
    },
    getMatchNotesByMatchIds: async () => [],
    getMatchNote: async () => undefined,
    getLeague: async (id: number) => copy(rows.leagues.find(l => l.id === id)),
    getTournamentsByLeagueId: async (lid: number) => copy(rows.tournaments.filter(t => t.leagueId === lid)),
    getCollaboratorsByTournamentId: async (tid: number) => copy(rows.collaborators.filter(c => c.tournamentId === tid)),
    isTournamentCollaborator: async (tid: number, uid: number) => rows.collaborators.some(c => c.tournamentId === tid && c.userId === uid),
  };

  const routes = new Map<string, any[]>();
  const app: any = {
    use() {},
    get(path: string, ...handlers: any[]) { routes.set(`get:${path}`, handlers); },
    post(path: string, ...handlers: any[]) { routes.set(`post:${path}`, handlers); },
    put(path: string, ...handlers: any[]) { routes.set(`put:${path}`, handlers); },
    patch(path: string, ...handlers: any[]) { routes.set(`patch:${path}`, handlers); },
    delete(path: string, ...handlers: any[]) { routes.set(`delete:${path}`, handlers); },
  };
  const mod = { exports: {} as any };
  new Function("require", "module", "exports", "TEST_STORAGE", bundle.outputFiles[0].text)(
    createRequire(import.meta.url), mod, mod.exports, storage,
  );
  await mod.exports.registerRoutes({} as any, app);

  const request = async (
    method: string,
    path: string,
    body: any = {},
    params: Record<string, string> = {},
    userId = 1,
    allowError = false,
  ) => {
    const handlers = routes.get(`${method}:${path}`);
    assert.ok(handlers, `Missing route ${method} ${path}`);
    const req: any = {
      method: method.toUpperCase(),
      path,
      params,
      body: copy(body),
      query: {},
      headers: {},
      isAuthenticated: () => true,
      user: { id: userId, isSuperUser: false },
    };
    const res: any = {
      statusCode: 200,
      data: undefined,
      status(code: number) { this.statusCode = code; return this; },
      json(data: any) { this.data = copy(data); return this; },
      sendStatus(code: number) { this.statusCode = code; return this; },
    };
    let idx = 0;
    const next = async (err?: any): Promise<void> => {
      if (err) throw err;
      const fn = handlers[idx++];
      if (fn) await fn(req, res, next);
    };
    await next();
    if (!allowError) {
      assert.ok(res.statusCode < 400, `${method} ${path}: ${res.statusCode} ${JSON.stringify(res.data)}`);
    }
    return res;
  };

  return { rows, insert, request };
}

test("extractReusableTournamentConfig copies all supported formats cleanly and applies defaults for legacy tournaments", () => {
  const legacyTournament = {
    id: 99,
    name: "Legacy 2024 Cup",
    type: "MULTI_STAGE",
    settings: {
      groupCount: 4,
      consolationPointsPolicy: "legacy" as const,
    },
  };
  const extracted = extractReusableTournamentConfig(legacyTournament, 12);
  assert.equal(extracted.sourceTournamentId, 99);
  assert.equal(extracted.sourceTournamentName, "Legacy 2024 Cup");
  assert.equal(extracted.type, "MULTI_STAGE");
  assert.equal(extracted.leagueId, 12);
  assert.equal(extracted.settings.groupCount, 4);
  assert.equal(extracted.settings.groupBestOf, 3);
  assert.equal(extracted.settings.pointsForWin, 2);
  assert.equal(extracted.settings.pointsForLoss, 0);
  assert.equal(extracted.settings.seeded, true);
  assert.equal(extracted.settings.consolationPointsPolicy, undefined, "internal points policy must not be copied");
});

test("monthly league multi-stage template copies full config without runtime data, supports pre-start editing, and locks after play begins", async () => {
  const { rows, insert, request } = await harness();
  const league = insert("leagues", { userId: 1, name: "Monthly Darts League" });

  // 1. Create source monthly league tournament with full settings
  const sourceRes = await request("post", api.tournaments.create.path, {
    name: "Monthly Leg #1 - October",
    type: "MULTI_STAGE",
    leagueId: league.id,
    randomize: false,
    eventDate: "2026-10-15",
    playerNames: Array.from({ length: 16 }, (_, i) => `SourcePlayer ${i + 1}`),
    settings: {
      groupCount: 4,
      groupBestOf: 5,
      promotedPerGroup: 2,
      seeded: true,
      pointsForWin: 3,
      pointsForLoss: 0,
      groupScheduleMode: "board_rotation",
      numberOfBoards: 2,
      knockoutBestOfByRound: { quarterFinal: 5, semiFinal: 7, final: 9 },
      enableThirdAndFourthPlaceBracket: true,
      thirdAndFourthPlaceBestOfByRound: { quarterFinal: 3, semiFinal: 5, final: 7 },
      enableBronzeMedalMatch: true,
      bronzeMedalBestOf: 7,
    },
  });
  const sourceId = sourceRes.data.id;

  // Complete one match in source tournament so it has active progress
  const sourceMatch = rows.matches.find(m => m.tournamentId === sourceId && m.stage === "GROUP")!;
  await request("put", api.matches.update.path, {
    scoreA: 3,
    scoreB: 1,
    winnerId: sourceMatch.playerAId,
  }, { id: `${sourceMatch.id}` });

  // 2. Fetch template as owner
  const tplRes = await request("get", "/api/tournaments/:id/template", {}, { id: `${sourceId}` }, 1);
  assert.equal(tplRes.data.sourceTournamentId, sourceId);
  assert.equal(tplRes.data.sourceTournamentName, "Monthly Leg #1 - October");
  assert.equal(tplRes.data.type, "MULTI_STAGE");
  assert.equal(tplRes.data.leagueId, league.id);
  assert.equal(tplRes.data.settings.groupCount, 4);
  assert.equal(tplRes.data.settings.groupBestOf, 5);
  assert.equal(tplRes.data.settings.pointsForWin, 3);
  assert.equal(tplRes.data.settings.groupScheduleMode, "board_rotation");
  assert.equal(tplRes.data.settings.numberOfBoards, 2);
  assert.equal(tplRes.data.settings.enableThirdAndFourthPlaceBracket, true);
  assert.deepEqual(tplRes.data.settings.thirdAndFourthPlaceBestOfByRound, {
    lastSixteen: 5,
    quarterFinal: 3,
    semiFinal: 5,
    final: 7,
  });
  assert.equal(tplRes.data.settings.enableBronzeMedalMatch, true);
  assert.equal(tplRes.data.settings.bronzeMedalBestOf, 7);
  assert.equal("players" in tplRes.data, false);
  assert.equal("matches" in tplRes.data, false);
  assert.equal("shareToken" in tplRes.data, false);
  assert.equal(tplRes.data.settings.consolationPointsPolicy, undefined);

  // 3. Unauthorized user cannot fetch template
  const unauthRes = await request("get", "/api/tournaments/:id/template", {}, { id: `${sourceId}` }, 2, true);
  assert.equal(unauthRes.statusCode, 401);

  // Collaborator can copy settings, but source owner's league is NOT leaked
  insert("collaborators", { tournamentId: sourceId, userId: 2, invitedByUserId: 1 });
  const collabTplRes = await request("get", "/api/tournaments/:id/template", {}, { id: `${sourceId}` }, 2);
  assert.equal(collabTplRes.data.type, "MULTI_STAGE");
  assert.equal(collabTplRes.data.leagueId, null, "collaborator should not inherit another user's league");

  // 4. Create new tournament from template with new name, date, players, and edited final length
  const newRes = await request("post", api.tournaments.create.path, {
    name: "Monthly Leg #2 - November",
    type: tplRes.data.type,
    leagueId: tplRes.data.leagueId,
    randomize: false,
    eventDate: "2026-11-15",
    playerNames: Array.from({ length: 16 }, (_, i) => `NovPlayer ${i + 1}`),
    settings: {
      ...tplRes.data.settings,
      knockoutBestOfByRound: {
        ...tplRes.data.settings.knockoutBestOfByRound,
        final: 11,
      },
    },
  });
  const newId = newRes.data.id;
  assert.notEqual(newId, sourceId);

  // Verify fresh tournament has hasBegun === false and zero source players
  const detailBefore = await request("get", api.tournaments.get.path, {}, { id: `${newId}` });
  assert.equal(detailBefore.data.hasBegun, false);
  assert.equal(detailBefore.data.players.length, 16);
  assert.ok(detailBefore.data.players.every((p: any) => p.name.startsWith("NovPlayer ")));

  // 5. Edit configuration AFTER creation but BEFORE tournament begins (switch to 2 groups, disable Bronze, switch to 3rd-place-only)
  const reconfigRes = await request("put", "/api/tournaments/:id/configuration", {
    type: "MULTI_STAGE",
    settings: {
      groupCount: 2,
      groupBestOf: 3,
      promotedPerGroup: 2,
      seeded: false,
      pointsForWin: 2,
      pointsForLoss: 0,
      knockoutBestOfByRound: { semiFinal: 5, final: 7 },
      enableThirdPlaceBracket: true,
      thirdPlaceBestOfByRound: { final: 5 },
    },
  }, { id: `${newId}` });
  assert.equal(reconfigRes.data.hasBegun, false);

  const detailAfter = await request("get", api.tournaments.get.path, {}, { id: `${newId}` });
  assert.equal(detailAfter.data.players.length, 16, "existing players are preserved");
  assert.equal(detailAfter.data.groups.length, 2, "groups safely regenerated to 2");
  assert.ok(detailAfter.data.matches.some((m: any) => m.roundKey === "TP_F"), "3rd-place final regenerated");
  assert.equal(detailAfter.data.matches.some((m: any) => m.roundKey === "BRONZE"), false, "Bronze removed");
  assert.equal(detailAfter.data.matches.some((m: any) => m.roundKey.startsWith("T34_")), false, "T34 removed");

  // Verify source tournament was completely unaffected
  const sourceAfter = await request("get", api.tournaments.get.path, {}, { id: `${sourceId}` });
  assert.equal(sourceAfter.data.groups.length, 4);
  assert.equal(sourceAfter.data.tournament.settings.enableThirdAndFourthPlaceBracket, true);
  assert.equal(sourceAfter.data.tournament.settings.enableBronzeMedalMatch, true);
  assert.equal(sourceAfter.data.hasBegun, true);

  // 6. Start/complete one match in the new tournament -> configuration editing must now be blocked
  const newFirstMatch = rows.matches.find(m => m.tournamentId === newId && m.stage === "GROUP")!;
  await request("put", api.matches.update.path, {
    scoreA: 2,
    scoreB: 0,
    winnerId: newFirstMatch.playerAId,
  }, { id: `${newFirstMatch.id}` });

  const lockedRes = await request("put", "/api/tournaments/:id/configuration", {
    type: "ROUND_ROBIN",
    settings: { groupCount: 1, groupBestOf: 3 },
  }, { id: `${newId}` }, 1, true);
  assert.equal(lockedRes.statusCode, 400);
  assert.match(lockedRes.data.message, /cannot be changed after matches have begun/i);
});

test("template extraction and pre-start format switching work across all four tournament formats", async () => {
  const { request } = await harness();
  const formats = [
    { type: "ROUND_ROBIN", settings: { groupCount: 2, groupBestOf: 3, pointsForWin: 2, pointsForLoss: 0 } },
    { type: "KNOCKOUT", settings: { knockoutBestOf: 5, knockoutBestOfByRound: { quarterFinal: 5, semiFinal: 7, final: 9 }, seeded: true, numBoards: 2, useSets: true, enableBronzeMedalMatch: true, bronzeMedalBestOf: 5 } },
    { type: "DOUBLE_ELIMINATION", settings: { knockoutBestOf: 3, knockoutBestOfByRound: { quarterFinal: 5, semiFinal: 7, final: 9 } } },
    { type: "MULTI_STAGE", settings: { groupCount: 2, groupBestOf: 3, promotedPerGroup: 2, seeded: true, pointsForWin: 2, pointsForLoss: 0, knockoutBestOfByRound: { semiFinal: 5, final: 7 } } },
  ];

  for (const fmt of formats) {
    const created = await request("post", api.tournaments.create.path, {
      name: `Format ${fmt.type}`,
      type: fmt.type,
      randomize: false,
      playerNames: Array.from({ length: 8 }, (_, i) => `Player ${i + 1}`),
      settings: fmt.settings,
    });
    const tpl = await request("get", "/api/tournaments/:id/template", {}, { id: `${created.data.id}` });
    assert.equal(tpl.data.type, fmt.type);
    if (fmt.type === "KNOCKOUT") {
      assert.equal(tpl.data.settings.numBoards, 2);
      assert.equal(tpl.data.settings.useSets, true);
      assert.equal(tpl.data.settings.enableBronzeMedalMatch, true);
      assert.equal(tpl.data.settings.bronzeMedalBestOf, 5);
    }
  }

  // Verify auto-completed byes in a 6-player knockout do NOT falsely mark the tournament as begun
  const ko6 = await request("post", api.tournaments.create.path, {
    name: "6-Player Knockout",
    type: "KNOCKOUT",
    randomize: false,
    playerNames: ["A", "B", "C", "D", "E", "F"],
    settings: { knockoutBestOf: 5, knockoutBestOfByRound: { quarterFinal: 5, semiFinal: 7, final: 9 }, seeded: true },
  });
  const detail6 = await request("get", api.tournaments.get.path, {}, { id: `${ko6.data.id}` });
  assert.equal(hasTournamentBegun(detail6.data.tournament, detail6.data.matches), false);
  assert.equal(detail6.data.hasBegun, false);

  // Switch format from KNOCKOUT to DOUBLE_ELIMINATION before play starts
  const switched = await request("put", "/api/tournaments/:id/configuration", {
    type: "DOUBLE_ELIMINATION",
    settings: { knockoutBestOf: 3, knockoutBestOfByRound: { quarterFinal: 5, semiFinal: 7, final: 9 } },
  }, { id: `${ko6.data.id}` });
  assert.equal(switched.data.tournament.type, "DOUBLE_ELIMINATION");
});
