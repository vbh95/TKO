import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { api } from "../shared/routes";

// Bundle the real routes/generator with storage replaced before evaluation.
// No application database module is loaded, and no network/database is used.
const bundle = await build({
  entryPoints: ["server/routes.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  plugins: [{
    name: "isolated-bracket-storage",
    setup(builder) {
      builder.onResolve({ filter: /^\.\/(storage|socket|db)$/ }, args => ({
        path: args.path,
        namespace: "test-double",
      }));
      builder.onLoad({ filter: /.*/, namespace: "test-double" }, args => ({
        contents: args.path === "./storage"
          ? "export const storage = TEST_STORAGE;"
          : args.path === "./db"
            ? 'throw new Error("Database access is forbidden in bracket route tests"); export const db = null; export const pool = null;'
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

async function harness(options: { skipStartupBackfill?: boolean } = {}) {
  const maintenance = { scans: 0 };
  const rows: Record<string, any[]> = {
    tournaments: [], players: [], groups: [], memberships: [], matches: [],
    leagues: [], leagueManualResults: [],
  };
  const copy = (value: any) => structuredClone(value);
  const insert = (table: string, value: any) => {
    const row = { id: rows[table].length + 1, ...copy(value) };
    if (table === "matches") Object.assign(row, {
      boardNumber: null, scorerId: null, scorerName: null, ...copy(value),
    });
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
    getAllTournaments: async () => { maintenance.scans++; return []; },
    createTournament: async (value: any) => insert("tournaments", value),
    createPlayer: async (value: any) => insert("players", value),
    createGroup: async (value: any) => insert("groups", value),
    createGroupMembership: async (value: any) => insert("memberships", value),
    createMatch: async (value: any) => insert("matches", value),
    updateMatch: async (id: number, value: any) => patch("matches", id, value),
    updateTournament: async (id: number, value: any) => patch("tournaments", id, value),
    getTournament: async (id: number) => copy(rows.tournaments.find(item => item.id === id)),
    getTournamentByShareToken: async (shareToken: string) =>
      copy(rows.tournaments.find(item => item.shareToken === shareToken)),
    getLeague: async (id: number) => copy(rows.leagues.find(item => item.id === id)),
    getLeagueByShareToken: async (shareToken: string) =>
      copy(rows.leagues.find(item => item.shareToken === shareToken)),
    getTournamentsByLeagueId: async (id: number) =>
      copy(rows.tournaments.filter(item => item.leagueId === id)),
    getLeagueManualResults: async (id: number) =>
      copy(rows.leagueManualResults.filter(item => item.leagueId === id)),
    getMatchNotesByMatchIds: async () => [],
    getMatch: async (id: number) => copy(rows.matches.find(item => item.id === id)),
    getMatchesByTournamentId: async (id: number) => copy(rows.matches.filter(item => item.tournamentId === id)),
    getGroupsByTournamentId: async (id: number) => copy(rows.groups.filter(item => item.tournamentId === id)),
    getPlayersByTournamentId: async (id: number) => copy(rows.players.filter(item => item.tournamentId === id)),
    getGroupMembershipsByTournamentId: async () => copy(rows.memberships),
  }, {
    get(target, key) {
      if (key in target) return target[key as keyof typeof target];
      throw new Error(`Unmocked storage access: ${String(key)}`);
    },
  });
  const module = { exports: {} as any };
  const events: Array<{ type: string; args: any[] }> = [];
  new Function("require", "module", "exports", "TEST_STORAGE", "TEST_EVENTS", bundle.outputFiles[0].text)(
    createRequire(import.meta.url), module, module.exports, storage, events,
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
    if (options.skipStartupBackfill) process.argv = [...process.argv, "--skip-startup-scorer-backfill"];
    await module.exports.registerRoutes({}, app);
  } finally {
    process.argv = originalArgs;
  }
  const request = async (method: string, path: string, body: any, params = {}, boardSession?: any, allowError = false) => {
    const handler = handlers.get(`${method} ${path}`);
    assert.ok(handler, `missing route ${path}`);
    const res = {
      code: 200,
      data: undefined as any,
      status(code: number) { this.code = code; return this; },
      json(data: any) { this.data = data; return this; },
    };
    await handler({ body, params, user: { id: 1 }, boardSession, isAuthenticated: () => true }, res);
    assert.ok(allowError || res.code < 400, `${path}: ${res.code} ${JSON.stringify(res.data)}`);
    return res.data;
  };
  return { rows, request, events, maintenance };
}

test("safe development startup skips saved-scorer backfill", async () => {
  const { maintenance } = await harness({ skipStartupBackfill: true });
  assert.equal(maintenance.scans, 0, "startup does not even scan tournaments for maintenance");
});

test("invalid consolation setup is rejected before creating records", async () => {
  for (const groupCount of [1, 2, 3]) {
    const { rows, request } = await harness();
    const response = await request("post", api.tournaments.create.path, {
      name: "Invalid setup", type: "MULTI_STAGE", randomize: false,
      playerNames: ["A", "B", "C", "D"],
      settings: { groupCount, enableThirdPlaceBracket: true },
    }, {}, undefined, true);
    assert.ok(response.message.includes(groupCount === 1 ? "two groups" : "three players"));
    assert.equal(rows.tournaments.length, 0);
    assert.equal(rows.matches.length, 0);
  }
});

for (const rotation of [false, true]) {
  test(`disabled consolation keeps the main bracket standalone, rotation ${rotation}`, async () => {
    const { rows, request } = await harness();
    await request("post", api.tournaments.create.path, {
      name: "Feature disabled", type: "MULTI_STAGE", randomize: false,
      playerNames: Array.from({ length: 24 }, (_, i) => `Player ${i + 1}`),
      settings: {
        groupCount: 8, promotedPerGroup: 2, seeded: true,
        enableThirdPlaceBracket: false,
        groupScheduleMode: rotation ? "board_rotation" : "standard",
        numberOfBoards: rotation ? 4 : undefined,
      },
    });
    assert.ok(rows.matches.every(m => !m.roundKey.startsWith("TP_")));
    for (const match of rows.matches) {
      assert.ok(match.playerAId && match.playerBId);
      const aWins = match.stage !== "GROUP" || match.playerAId < match.playerBId;
      await request("put", api.matches.update.path,
        { scoreA: aWins ? 2 : 0, scoreB: aWins ? 0 : 2 }, { id: `${match.id}` });
    }
    assert.equal(rows.tournaments[0].status, "COMPLETED");
  });
}

test("correcting and resetting consolation results clears dependent winners only", async () => {
  const { rows, request } = await harness();
  await request("post", api.tournaments.create.path, {
    name: "Reset result", type: "MULTI_STAGE", randomize: false,
    playerNames: Array.from({ length: 24 }, (_, i) => `Player ${i + 1}`),
    settings: { groupCount: 8, promotedPerGroup: 2, enableThirdPlaceBracket: true },
  });
  for (const match of rows.matches) {
    assert.ok(match.playerAId && match.playerBId);
    const aWins = match.stage !== "GROUP" || match.playerAId < match.playerBId;
    await request("put", api.matches.update.path,
      { scoreA: aWins ? 2 : 0, scoreB: aWins ? 0 : 2 }, { id: `${match.id}` });
  }
  const mainResults = structuredClone(rows.matches.filter(m =>
    m.stage === "KNOCKOUT" && !m.roundKey.startsWith("TP_")));
  const quarter = rows.matches.find(m => m.roundKey === "TP_QF");
  await request("put", api.matches.update.path, { scoreA: 0, scoreB: 2 }, { id: `${quarter.id}` });
  assert.equal(quarter.winnerId, quarter.playerBId);
  assert.equal(rows.matches.find(m => m.roundKey === "TP_F").winnerId, null);
  assert.equal(rows.tournaments[0].status, "IN_PROGRESS");
  await request("put", api.matches.update.path, { scoreA: 0, scoreB: 0 }, { id: `${quarter.id}` });
  for (const roundKey of ["TP_QF", "TP_SF", "TP_F"]) {
    const match = rows.matches.find(m => m.roundKey === roundKey);
    assert.equal(match.winnerId, null);
    assert.equal(match.status, "PENDING");
  }
  assert.equal(rows.tournaments[0].status, "IN_PROGRESS");
  // Scorer assignments may be refreshed globally; participants/results must not change.
  assert.deepEqual(rows.matches.filter(m => m.stage === "KNOCKOUT" && !m.roundKey.startsWith("TP_"))
    .map(({ scorerId, scorerName, ...m }) => m),
  mainResults.map(({ scorerId, scorerName, ...m }) => m));
});

test("two scorer boards keep SF1 -> main final and SF2 -> consolation final across reloads", async () => {
  const { rows, request, events } = await harness();
  await request("post", api.tournaments.create.path, {
    name: "Two-board scheduling regression", type: "MULTI_STAGE", randomize: false,
    playerNames: Array.from({ length: 8 }, (_, i) => `Player ${i + 1}`),
    settings: {
      groupCount: 2, seeded: true, groupScheduleMode: "standard",
      groupBestOf: 3, enableThirdPlaceBracket: true,
      knockoutBestOfByRound: { semiFinal: 7, final: 9 },
      thirdPlaceBestOfByRound: { final: 7 },
    },
  });
  const session = (boardNumber: number) => ({ tournamentId: 1, boardNumber });
  const boardData = (boardNumber: number) =>
    request("get", "/api/scorer/board-data", {}, {}, session(boardNumber));
  const start = (match: any, boardNumber: number, allowError = false) =>
    request("post", "/api/scorer/matches/:matchId/start", {},
      { matchId: `${match.id}` }, session(boardNumber), allowError);
  const finish = (match: any, boardNumber: number) =>
    request("put", "/api/scorer/matches/:matchId", {
      scoreA: Math.ceil(match.bestOf / 2), scoreB: 0,
    }, { matchId: `${match.id}` }, session(boardNumber));

  for (const match of rows.matches.filter(m => m.stage === "GROUP")) {
    const board = rows.groups.findIndex(g => g.id === match.groupId) + 1;
    await start(match, board);
    await finish(match, board);
  }
  const semis = rows.matches.filter(m => m.roundKey === "SF");
  const mainFinal = rows.matches.find(m => m.roundKey === "F");
  const consolationFinal = rows.matches.find(m => m.roundKey === "TP_F");
  assert.deepEqual(semis.map(m => m.boardNumber), [1, 2]);
  assert.equal(mainFinal.boardNumber, 1);
  assert.equal(consolationFinal.boardNumber, 2);
  const board1 = await boardData(1);
  const board2 = await boardData(2);
  assert.deepEqual(board1.matches.filter(m => m.stage === "KNOCKOUT").map(m => m.id),
    [semis[0].id, mainFinal.id]);
  assert.deepEqual(board2.matches.filter(m => m.stage === "KNOCKOUT").map(m => m.id),
    [semis[1].id, consolationFinal.id]);
  assert.match((await start(mainFinal, 1, true)).message, /Both players/);
  assert.equal(mainFinal.status, "PENDING");
  await start(semis[0], 1);
  await finish(semis[0], 1);
  assert.match((await start(mainFinal, 1, true)).message, /Both players/);
  assert.equal(mainFinal.status, "PENDING", "the main final cannot start after just one semifinal");
  const waitingBoard1 = await boardData(1);
  assert.ok(waitingBoard1.matches.some(m => m.id === mainFinal.id && m.status === "PENDING"));
  assert.match((await start(consolationFinal, 2, true)).message, /earlier knockout match/);
  assert.equal(consolationFinal.status, "PENDING", "Board 2 must play semifinal 2 before its consolation final");
  await start(semis[1], 2);
  await finish(semis[1], 2);
  assert.ok(mainFinal.playerAId && mainFinal.playerBId);
  assert.ok(events.some(e => e.type === "board" && e.args[1] === 1 &&
    e.args[2]?.id === mainFinal.id), "the other board receives the newly ready main final");
  const readyBoard1 = await boardData(1);
  const readyBoard2 = await boardData(2);
  const unchanged = structuredClone(rows.matches);
  assert.deepEqual((await boardData(1)).matches, readyBoard1.matches, "Board 1 recovers the same assignment on reload");
  assert.deepEqual((await boardData(2)).matches, readyBoard2.matches, "Board 2 recovers the same assignment on reload");
  assert.deepEqual(rows.matches, unchanged, "reloading the scorer does not reassign matches");
  assert.match((await start(consolationFinal, 1, true)).message, /not assigned/);
  assert.match((await start(mainFinal, 2, true)).message, /not assigned/);
  await start(mainFinal, 1);
  await start(consolationFinal, 2);
  await finish(mainFinal, 1);
  assert.equal(rows.tournaments[0].status, "IN_PROGRESS");
  await finish(consolationFinal, 2);
  assert.equal(rows.tournaments[0].status, "COMPLETED");
  assert.equal((await boardData(1)).matches.filter(m => m.status !== "COMPLETED").length, 0);
  assert.equal((await boardData(2)).matches.filter(m => m.status !== "COMPLETED").length, 0);
});

test("a saved two-group consolation assignment stays unchanged until an admin corrects it", async () => {
  const { rows, request, events } = await harness();
  await request("post", api.tournaments.create.path, {
    name: "Legacy board assignment fixture", type: "MULTI_STAGE", randomize: false,
    playerNames: Array.from({ length: 8 }, (_, i) => `Player ${i + 1}`),
    settings: {
      groupCount: 2, seeded: true, groupScheduleMode: "standard",
      enableThirdPlaceBracket: true,
    },
  });
  for (const match of rows.matches.filter(item => item.stage === "GROUP")) {
    const aWins = match.playerAId < match.playerBId;
    await request("put", api.matches.update.path, {
      scoreA: aWins ? 2 : 0,
      scoreB: aWins ? 0 : 2,
    }, { id: `${match.id}` });
  }

  const mainFinal = rows.matches.find(match => match.roundKey === "F");
  const consolationFinal = rows.matches.find(match => match.roundKey === "TP_F");
  assert.equal(mainFinal.boardNumber, 1);
  consolationFinal.boardNumber = 1; // Same saved assignment as tournament 456.
  const savedMatches = structuredClone(rows.matches);
  const boardData = (boardNumber: number) => request(
    "get", "/api/scorer/board-data", {}, {}, { tournamentId: 1, boardNumber },
  );

  assert.ok((await boardData(1)).matches.some(match => match.id === consolationFinal.id));
  assert.ok(!(await boardData(2)).matches.some(match => match.id === consolationFinal.id));
  assert.deepEqual(rows.matches, savedMatches, "loading a legacy assignment does not rewrite it");

  const patched = await request(
    "patch",
    "/api/tournaments/:id/matches/:matchId/board",
    { boardNumber: 2 },
    { id: "1", matchId: `${consolationFinal.id}` },
  );
  assert.equal(patched.boardNumber, 2);
  assert.equal(mainFinal.boardNumber, 1, "manual correction leaves the Main Final unchanged");
  assert.ok(!(await boardData(1)).matches.some(match => match.id === consolationFinal.id));
  assert.ok((await boardData(2)).matches.some(match => match.id === consolationFinal.id));
  assert.ok(events.some(event => event.type === "board" && event.args[1] === 1));
  assert.ok(events.some(event => event.type === "board" && event.args[1] === 2));
  assert.deepEqual(rows.matches.filter(match => match.id !== consolationFinal.id),
    savedMatches.filter(match => match.id !== consolationFinal.id));

  await request(
    "patch",
    "/api/tournaments/:id/matches/:matchId/board",
    { boardNumber: null },
    { id: "1", matchId: `${consolationFinal.id}` },
  );
  assert.equal(consolationFinal.boardNumber, 2, "Default restores the scheduled consolation board");
  assert.ok((await boardData(2)).matches.some(match => match.id === consolationFinal.id));

  const semifinal2 = rows.matches.find(match => match.roundKey === "SF" && match.boardNumber === 2);
  const board2 = { tournamentId: 1, boardNumber: 2 };
  await request("post", "/api/scorer/matches/:matchId/start", {}, {
    matchId: `${semifinal2.id}`,
  }, board2);
  await request("put", "/api/scorer/matches/:matchId", {
    scoreA: 2, scoreB: 0,
  }, { matchId: `${semifinal2.id}` }, board2);
  assert.equal(consolationFinal.boardNumber, 2,
    "automatic semifinal progression preserves the manual consolation board");
  assert.equal(mainFinal.boardNumber, 1,
    "automatic semifinal progression leaves the Main Final assigned to Board 1");
  assert.ok((await boardData(2)).matches.some(match =>
    match.id === consolationFinal.id && match.status === "PENDING",
  ));
});

test("group-stage board overrides still restore the natural board", async () => {
  const { rows, request } = await harness();
  await request("post", api.tournaments.create.path, {
    name: "Group override compatibility", type: "MULTI_STAGE", randomize: false,
    playerNames: Array.from({ length: 8 }, (_, i) => `Player ${i + 1}`),
    settings: { groupCount: 2, groupScheduleMode: "standard" },
  });
  const groupMatch = rows.matches.find(match => match.stage === "GROUP");
  const boardData = (boardNumber: number) => request(
    "get", "/api/scorer/board-data", {}, {}, { tournamentId: 1, boardNumber },
  );
  const assign = (boardNumber: number | null) => request(
    "patch",
    "/api/tournaments/:id/matches/:matchId/board",
    { boardNumber },
    { id: "1", matchId: `${groupMatch.id}` },
  );

  await assign(2);
  assert.equal(groupMatch.boardNumber, 2);
  assert.ok((await boardData(2)).matches.some(match => match.id === groupMatch.id));
  assert.ok(!(await boardData(1)).matches.some(match => match.id === groupMatch.id));

  await assign(null);
  assert.equal(groupMatch.boardNumber, null);
  assert.ok((await boardData(1)).matches.some(match => match.id === groupMatch.id));
  assert.ok(!(await boardData(2)).matches.some(match => match.id === groupMatch.id));
});

test("standalone knockout and double-elimination stages honor manual board assignments", async () => {
  const knockout = await harness();
  await knockout.request("post", api.tournaments.create.path, {
    name: "Standalone knockout fixture",
    type: "KNOCKOUT",
    randomize: false,
    playerNames: Array.from({ length: 16 }, (_, i) => `Knockout Player ${i + 1}`),
    settings: { numBoards: 4, knockoutBestOf: 3 },
  });
  const r16 = knockout.rows.matches.filter(match => match.roundKey === "R16");
  assert.equal(r16.length, 8);
  const firstR16 = r16[0];
  const knockoutBoardData = (boardNumber: number) => knockout.request(
    "get", "/api/scorer/board-data", {}, {}, { tournamentId: 1, boardNumber },
  );
  const assignKnockout = (match: any, boardNumber: number) => knockout.request(
    "patch", "/api/tournaments/:id/matches/:matchId/board",
    { boardNumber }, { id: "1", matchId: `${match.id}` },
  );

  await assignKnockout(firstR16, 4);
  assert.ok(!(await knockoutBoardData(1)).matches.some(match => match.id === firstR16.id));
  assert.ok((await knockoutBoardData(4)).matches.some(match => match.id === firstR16.id));
  knockout.rows.tournaments[0].shareToken = "standalone-preview";
  const publicBoard4 = await knockout.request(
    "get",
    "/api/public/t/:shareToken/board/:boardNumber",
    {},
    { shareToken: "standalone-preview", boardNumber: "4" },
  );
  assert.ok(publicBoard4.matches.some((match: any) => match.id === firstR16.id),
    "the public board endpoint honors the saved assignment");
  await knockout.request(
    "post", "/api/scorer/matches/:matchId/start", {}, { matchId: `${firstR16.id}` },
    { tournamentId: 1, boardNumber: 4 },
  );
  await knockout.request(
    "post", "/api/scorer/matches/:matchId/restart", {}, { matchId: `${firstR16.id}` },
    { tournamentId: 1, boardNumber: 4 },
  );
  assert.equal(firstR16.status, "PENDING");
  assert.equal(firstR16.boardNumber, 4, "restart keeps the manual assignment");
  await knockout.request(
    "post", "/api/scorer/matches/:matchId/start", {}, { matchId: `${firstR16.id}` },
    { tournamentId: 1, boardNumber: 4 },
  );
  await knockout.request(
    "put", "/api/scorer/matches/:matchId", { scoreA: 2, scoreB: 0 },
    { matchId: `${firstR16.id}` }, { tournamentId: 1, boardNumber: 4 },
  );
  assert.equal(firstR16.status, "COMPLETED");
  assert.equal(firstR16.boardNumber, 4, "automatic progression does not replace the manual assignment");
  const quarterFinal = knockout.rows.matches.find(match => match.roundKey === "QF");
  assert.ok(quarterFinal.playerAId || quarterFinal.playerBId,
    "the next round still receives its qualifier after a manually assigned match finishes");

  const doubleElimination = await harness();
  await doubleElimination.request("post", api.tournaments.create.path, {
    name: "Double-elimination fixture",
    type: "DOUBLE_ELIMINATION",
    randomize: false,
    playerNames: Array.from({ length: 8 }, (_, i) => `Double Player ${i + 1}`),
    settings: { knockoutBestOf: 3 },
  });
  const availablePlayers = doubleElimination.rows.players;
  const stages = ["WINNERS_BRACKET", "LOSERS_BRACKET", "GRAND_FINAL"];
  for (const stage of stages) {
    const match = doubleElimination.rows.matches.find(
      row => row.stage === stage && row.status === "PENDING",
    );
    assert.ok(match, `missing pending ${stage} match`);
    match.playerAId = availablePlayers[0].id;
    match.playerBId = availablePlayers[1].id;
    await doubleElimination.request(
      "patch", "/api/tournaments/:id/matches/:matchId/board",
      { boardNumber: 4 }, { id: "1", matchId: `${match.id}` },
    );
    assert.equal(match.boardNumber, 4);
  }
  const doubleBoard4 = await doubleElimination.request(
    "get", "/api/scorer/board-data", {}, {}, { tournamentId: 1, boardNumber: 4 },
  );
  for (const stage of stages) {
    assert.ok(doubleBoard4.matches.some(match => match.stage === stage && match.boardNumber === 4),
      `${stage} is delivered to its manually assigned board`);
  }
});

for (const boardRotation of [false, true]) {
  test(`bronze medal match progresses before the main final with board rotation ${boardRotation ? "on" : "off"}`, async () => {
    const { rows, request, events } = await harness();
    await request("post", api.tournaments.create.path, {
      name: "Bronze medal progression",
      type: "MULTI_STAGE",
      randomize: false,
      playerNames: Array.from({ length: 8 }, (_, index) => `Player ${index + 1}`),
      settings: {
        groupCount: 2,
        seeded: true,
        groupScheduleMode: boardRotation ? "board_rotation" : "standard",
        numberOfBoards: boardRotation ? 1 : undefined,
        enableBronzeMedalMatch: true,
        bronzeMedalBestOf: 1,
        enableThirdPlaceBracket: true,
        knockoutBestOfByRound: { semiFinal: 1, final: 1 },
        thirdPlaceBestOfByRound: { final: 1 },
      },
    });

    for (const match of rows.matches.filter(item => item.stage === "GROUP")) {
      const aWins = match.playerAId < match.playerBId;
      await request("put", api.matches.update.path, {
        scoreA: aWins ? 2 : 0,
        scoreB: aWins ? 0 : 2,
      }, { id: `${match.id}` });
    }

    const semis = rows.matches
      .filter(match => match.roundKey === "SF")
      .sort((a, b) => a.order - b.order);
    const final = rows.matches.find(match => match.roundKey === "F");
    const bronze = rows.matches.find(match => match.roundKey === "BRONZE");
    const consolationFinal = rows.matches.find(match => match.roundKey === "TP_F");
    assert.equal(semis.length, 2);
    assert.ok(final && bronze && consolationFinal);
    assert.ok(bronze.order < final.order, "the bronze match is queued before the main final");
    assert.equal(bronze.bestOf, 1, "the bronze match uses its independent Best of setting");
    assert.equal(bronze.stage, "KNOCKOUT", "the bronze match belongs to the main knockout");
    assert.equal(bronze.boardNumber, 1, "the bronze match is automatically scheduled on Board 1");
    assert.equal(consolationFinal.stage, "KNOCKOUT");
    assert.ok(consolationFinal.roundKey.startsWith("TP_"), "the consolation final keeps a distinct identity");

    const boardSession = (boardNumber: number) => ({ tournamentId: 1, boardNumber });
    const start = (match: any, boardNumber: number, allowError = false) =>
      request("post", "/api/scorer/matches/:matchId/start", {},
        { matchId: `${match.id}` }, boardSession(boardNumber), allowError);
    const finish = (match: any, boardNumber: number) =>
      request("put", "/api/scorer/matches/:matchId", {
        scoreA: 1, scoreB: 0,
      }, { matchId: `${match.id}` }, boardSession(boardNumber));

    assert.match(
      (await start(bronze, bronze.boardNumber || 1, true)).message,
      /Both players/,
      "the bronze match cannot start before its semifinal losers are known",
    );

    for (const semi of semis) {
      const boardNumber = semi.boardNumber || 1;
      await start(semi, boardNumber);
      await finish(semi, boardNumber);
    }

    const expectedBronzePlayers = [
      semis[0].playerAId === semis[0].winnerId ? semis[0].playerBId : semis[0].playerAId,
      semis[1].playerAId === semis[1].winnerId ? semis[1].playerBId : semis[1].playerAId,
    ];
    assert.deepEqual([bronze.playerAId, bronze.playerBId], expectedBronzePlayers);
    assert.deepEqual([final.playerAId, final.playerBId], semis.map(match => match.winnerId));
    assert.ok(events.some(event => event.type === "match" &&
      event.args[2]?.id === bronze.id &&
      event.args[2]?.playerAId === expectedBronzePlayers[0] &&
      event.args[2]?.playerBId === expectedBronzePlayers[1]),
    "both connected views receive the confirmed bronze participants");
    assert.equal(bronze.status, "PENDING", "assignment never starts the bronze match automatically");

    // Existing tournaments can have the saved final board but no persisted
    // Bronze board. The tablet feed must infer its default without writing it.
    bronze.boardNumber = null;
    const finalBoard = final.boardNumber || 1;
    assert.equal(final.boardNumber, 1, "the saved Main Final assignment is still on Board 1");
    const board1AfterSemis = await request(
      "get",
      "/api/scorer/board-data",
      {},
      {},
      boardSession(1),
    );
    const board1Queue = board1AfterSemis.matches
      .filter((match: any) => match.status === "PENDING" && match.playerAId && match.playerBId && match.boardNumber === 1)
      .sort((a: any, b: any) => a.order - b.order);
    assert.equal(board1Queue[0]?.roundKey, "BRONZE",
      "Board 1's next assigned match is Bronze, ahead of the Main Final");
    assert.equal(board1Queue[0]?.boardNumber, 1,
      "the tablet feed infers Bronze's default board for older tournaments");
    assert.equal(bronze.boardNumber, null,
      "inferring the board does not modify the saved tournament record");
    assert.equal(board1AfterSemis.matches.some((match: any) => match.id === final.id), false,
      "the pending Main Final is withheld from the scorer tablet");

    const finalAssignment = await request(
      "patch",
      "/api/tournaments/:id/matches/:matchId/board",
      { boardNumber: finalBoard },
      { id: "1", matchId: `${final.id}` },
      undefined,
      true,
    );
    assert.equal(finalAssignment.message, "Complete the Bronze Medal Match before assigning the Main Final");
    assert.equal((await start(final, finalBoard, true)).message,
      "Complete the Bronze Medal Match before starting the Main Final");
    const adminFinalAttempt = await request(
      "put",
      api.matches.update.path,
      { scoreA: 1, scoreB: 0 },
      { id: `${final.id}` },
      undefined,
      true,
    );
    assert.match(adminFinalAttempt.message, /Bronze Medal Match/,
      "direct admin scoring cannot bypass the required match order");
    assert.equal(final.status, "PENDING");

    if (!boardRotation) {
      const manuallyAssignedBronze = await request(
        "patch",
        "/api/tournaments/:id/matches/:matchId/board",
        { boardNumber: 2 },
        { id: "1", matchId: `${bronze.id}` },
      );
      assert.equal(manuallyAssignedBronze.boardNumber, 2, "manual assignment uses normal board controls");
      assert.ok(events.some(event => event.type === "board" && event.args[1] === 2),
        "board reassignment notifies the selected tablet immediately");
      const board2Data = await request(
        "get",
        "/api/scorer/board-data",
        {},
        {},
        boardSession(2),
      );
      assert.ok(board2Data.matches.some(match => match.id === bronze.id),
        "a manual Bronze assignment appears on the selected tablet");
      await request(
        "patch",
        "/api/tournaments/:id/matches/:matchId/board",
        { boardNumber: 1 },
        { id: "1", matchId: `${bronze.id}` },
      );
    }

    const bronzeBoard = 1;
    const bronzeBoardData = await request(
      "get",
      "/api/scorer/board-data",
      {},
      {},
      boardSession(bronzeBoard),
    );
    assert.ok(bronzeBoardData.matches.some(match => match.id === bronze.id),
      "tablet refresh recovers the manual bronze assignment");
    const eventsBeforeBronzeFinish = events.length;
    await start(bronze, bronzeBoard);
    await finish(bronze, bronzeBoard);
    const board1AfterBronze = await request(
      "get",
      "/api/scorer/board-data",
      {},
      {},
      boardSession(1),
    );
    const board1NextAfterBronze = board1AfterBronze.matches
      .filter((match: any) => match.status === "PENDING" && match.playerAId && match.playerBId && match.boardNumber === 1)
      .sort((a: any, b: any) => a.order - b.order)[0];
    assert.equal(board1NextAfterBronze?.roundKey, "F",
      "the Main Final appears on Board 1 after Bronze completes");
    assert.ok(events.slice(eventsBeforeBronzeFinish).some(event => event.type === "board" && event.args[1] === 1),
      "Board 1 is notified when the Main Final becomes available");

    await request("put", api.matches.update.path, {
      scoreA: 1, scoreB: 0,
    }, { id: `${consolationFinal.id}` });
    assert.equal(consolationFinal.winnerId, consolationFinal.playerAId,
      "the consolation winner remains separate from the bronze winner");

    await start(final, finalBoard);
    await finish(final, finalBoard);
    assert.equal(rows.tournaments[0].status, "COMPLETED");
    assert.equal(bronze.winnerId, expectedBronzePlayers[0]);
    const bronzeLoser = expectedBronzePlayers.find(playerId => playerId !== bronze.winnerId);
    assert.ok(bronzeLoser, "the bronze match identifies a distinct fourth-place player");
    assert.notEqual(bronzeLoser, bronze.winnerId);
  });
}

for (const groupCount of [2, 3, 4, 5, 6, 7, 8]) {
  for (const boardRotation of [false, true]) {
    test(`bronze match generation supports ${groupCount} groups, rotation ${boardRotation ? "on" : "off"}`, async () => {
      const { rows, request } = await harness();
      await request("post", api.tournaments.create.path, {
        name: "Bronze match generation matrix",
        type: "MULTI_STAGE",
        randomize: false,
        playerNames: Array.from({ length: groupCount * 4 }, (_, index) => `Player ${index + 1}`),
        settings: {
          groupCount,
          seeded: true,
          groupScheduleMode: boardRotation ? "board_rotation" : "standard",
          numberOfBoards: boardRotation && groupCount % 2 === 0 ? groupCount / 2 : undefined,
          enableBronzeMedalMatch: true,
          bronzeMedalBestOf: 9,
          enableThirdPlaceBracket: false,
        },
      });

      const bronzeMatches = rows.matches.filter(match => match.roundKey === "BRONZE");
      const mainFinals = rows.matches.filter(match => match.roundKey === "F");
      assert.equal(bronzeMatches.length, 1);
      assert.equal(mainFinals.length, 1);
      assert.equal(bronzeMatches[0].bestOf, 9);
      assert.equal(bronzeMatches[0].stage, "KNOCKOUT");
      assert.ok(bronzeMatches[0].order < mainFinals[0].order);
      assert.equal(rows.matches.some(match => match.roundKey.startsWith("TP_")), false,
        "the bronze match does not create a consolation bracket");
    });
  }
}

test("private and public league standings recalculate bronze placement points", async () => {
  const { rows, request } = await harness({ skipStartupBackfill: true });
  rows.leagues.push({
    id: 1,
    userId: 1,
    name: "Bronze points league",
    shareToken: "bronze-points-share",
    promotionCount: 0,
    relegationCount: 0,
  });
  const tournament = {
    id: 1,
    leagueId: 1,
    name: "Bronze points event",
    status: "COMPLETED",
    settings: { enableBronzeMedalMatch: true },
  };
  rows.tournaments.push(tournament);

  const players = [
    "Final winner", "Bronze loser", "Final runner-up", "Bronze winner",
    "R16 loser", "QF winner", "QF loser", "Group player A", "Group player B",
  ].map((name, index) => ({
    id: index + 1,
    tournamentId: 1,
    name,
  }));
  rows.players.push(...players);

  const addMatch = (
    roundKey: string,
    playerAId: number,
    playerBId: number,
    winnerId: number,
    stage = "KNOCKOUT",
  ) => {
    const playerA = players.find(player => player.id === playerAId)!;
    const playerB = players.find(player => player.id === playerBId)!;
    rows.matches.push({
      id: rows.matches.length + 1,
      tournamentId: 1,
      stage,
      roundKey,
      status: "COMPLETED",
      playerAId,
      playerBId,
      playerA,
      playerB,
      winnerId,
      scoreA: winnerId === playerAId ? 3 : 1,
      scoreB: winnerId === playerBId ? 3 : 1,
    });
  };

  addMatch("SF", 1, 2, 1);
  addMatch("SF", 3, 4, 3);
  addMatch("BRONZE", 2, 4, 4);
  addMatch("F", 1, 3, 1);
  addMatch("R16", 5, 6, 6);
  addMatch("QF", 6, 7, 7);
  addMatch("group", 8, 9, 8, "GROUP");

  const getStandings = async () => {
    const [privateData, publicData] = await Promise.all([
      request("get", "/api/leagues/:id/standings", {}, { id: "1" }),
      request("get", "/api/public/league/:shareToken", {}, { shareToken: "bronze-points-share" }),
    ]);
    const points = (standings: any[]) => Object.fromEntries(
      standings.map(row => [row.name, row.points]),
    );
    assert.deepEqual(points(publicData.standings), points(privateData.standings),
      "the shared and private league tables use the same points");
    return points(privateData.standings);
  };

  assert.deepEqual(await getStandings(), {
    "Final winner": 40,
    "Bronze loser": 20,
    "Final runner-up": 30,
    "Bronze winner": 25,
    "R16 loser": 8,
    "QF winner": 10,
    "QF loser": 10,
    "Group player A": 5,
    "Group player B": 5,
  });

  const bronzeMatch = rows.matches.find(match => match.roundKey === "BRONZE")!;
  bronzeMatch.winnerId = 2;
  assert.deepEqual(await getStandings(), {
    "Final winner": 40,
    "Bronze loser": 25,
    "Final runner-up": 30,
    "Bronze winner": 20,
    "R16 loser": 8,
    "QF winner": 10,
    "QF loser": 10,
    "Group player A": 5,
    "Group player B": 5,
  }, "correcting Bronze immediately swaps only the third- and fourth-place totals");

  bronzeMatch.status = "PENDING";
  bronzeMatch.winnerId = null;
  const resetPoints = await getStandings();
  assert.equal(resetPoints["Bronze loser"], 20);
  assert.equal(resetPoints["Bronze winner"], 20,
    "resetting Bronze restores both semifinalists to the unfinalized 20-point total");

  tournament.settings.enableBronzeMedalMatch = false;
  const disabledPoints = await getStandings();
  assert.equal(disabledPoints["Bronze loser"], 20);
  assert.equal(disabledPoints["Bronze winner"], 20,
    "Bronze results do not change the normal semifinal points when the setting is disabled");
  assert.equal(disabledPoints["R16 loser"], 5,
    "legacy tournaments without Bronze retain their previous R16 league total");
});

test("standalone knockout can enable bronze without changing the disabled default", async () => {
  const disabled = await harness();
  await disabled.request("post", api.tournaments.create.path, {
    name: "No bronze by default",
    type: "KNOCKOUT",
    randomize: false,
    playerNames: ["A", "B", "C", "D"],
    settings: { numBoards: 2 },
  });
  assert.equal(disabled.rows.matches.some(match => match.roundKey === "BRONZE"), false);

  const enabled = await harness();
  await enabled.request("post", api.tournaments.create.path, {
    name: "Standalone bronze match",
    type: "KNOCKOUT",
    randomize: false,
    playerNames: ["A", "B", "C", "D"],
    settings: { numBoards: 2, enableBronzeMedalMatch: true, bronzeMedalBestOf: 3 },
  });
  const semis = enabled.rows.matches.filter(match => match.roundKey === "SF").sort((a, b) => a.order - b.order);
  const bronze = enabled.rows.matches.find(match => match.roundKey === "BRONZE");
  const final = enabled.rows.matches.find(match => match.roundKey === "F");
  assert.equal(semis.length, 2);
  assert.ok(bronze && final);
  assert.equal(bronze.bestOf, 3);
  assert.ok(bronze.order < final.order);

  const session = (boardNumber: number) => ({ tournamentId: 1, boardNumber });
  const start = (match: any, boardNumber: number, allowError = false) =>
    enabled.request("post", "/api/scorer/matches/:matchId/start", {},
      { matchId: `${match.id}` }, session(boardNumber), allowError);
  const finish = (match: any, boardNumber: number) =>
    enabled.request("put", "/api/scorer/matches/:matchId", {
      scoreA: Math.ceil(match.bestOf / 2), scoreB: 0,
    }, { matchId: `${match.id}` }, session(boardNumber));

  for (const [index, semi] of semis.entries()) {
    const boardNumber = semi.boardNumber || index + 1;
    await start(semi, boardNumber);
    await finish(semi, boardNumber);
  }

  assert.deepEqual([bronze.playerAId, bronze.playerBId], semis.map(match =>
    match.playerAId === match.winnerId ? match.playerBId : match.playerAId,
  ));
  assert.deepEqual([final.playerAId, final.playerBId], semis.map(match => match.winnerId));
  assert.match((await start(final, final.boardNumber || 1, true)).message, /Bronze Medal Match/);

  await start(bronze, bronze.boardNumber || 1);
  await finish(bronze, bronze.boardNumber || 1);
  await start(final, final.boardNumber || 1);
  await finish(final, final.boardNumber || 1);
  assert.equal(enabled.rows.tournaments[0].status, "COMPLETED");
});

for (const rotation of [false, true]) {
  test(`multi-stage Bronze saves with four actual qualifiers and rotation ${rotation}`, async () => {
    const { rows, request } = await harness();
    await request("post", api.tournaments.create.path, {
      name: "Four actual qualifiers",
      type: "MULTI_STAGE",
      randomize: false,
      playerNames: ["A", "B", "C", "D"],
      settings: {
        groupCount: 4,
        promotedPerGroup: 2,
        enableBronzeMedalMatch: true,
        bronzeMedalBestOf: 5,
        groupScheduleMode: rotation ? "board_rotation" : "standard",
        numberOfBoards: rotation ? 2 : undefined,
      },
    });

    assert.equal(rows.tournaments[0].settings.enableBronzeMedalMatch, true);
    assert.equal(rows.matches.filter(match => match.roundKey === "BRONZE").length, 1);
    assert.equal(rows.matches.filter(match => match.roundKey === "QF").length, 4);
    assert.equal(rows.matches.find(match => match.roundKey === "BRONZE").bestOf, 5);
  });
}

test("board reassignment cannot move a live match or send another match to its occupied board", async () => {
  const { rows, request } = await harness();
  await request("post", api.tournaments.create.path, {
    name: "Occupied board fixture", type: "MULTI_STAGE", randomize: false,
    playerNames: Array.from({ length: 8 }, (_, i) => `Player ${i + 1}`),
    settings: {
      groupCount: 2, seeded: true, groupScheduleMode: "standard",
      enableThirdPlaceBracket: true, groupBestOf: 3,
    },
  });
  for (const match of rows.matches.filter(item => item.stage === "GROUP")) {
    await request("put", api.matches.update.path, {
      scoreA: 2, scoreB: 0,
    }, { id: `${match.id}` });
  }

  const semis = rows.matches.filter(match => match.roundKey === "SF");
  const boardSession = { tournamentId: 1, boardNumber: 1 };
  await request(
    "patch", "/api/tournaments/:id/matches/:matchId/board",
    { boardNumber: 1 }, { id: "1", matchId: `${semis[1].id}` },
  );

  const concurrentStarts = await Promise.all(semis.map(match =>
    request("post", "/api/scorer/matches/:matchId/start", {}, {
      matchId: `${match.id}`,
    }, boardSession, true),
  ));
  const liveMatch = semis.find(match => match.status === "IN_PROGRESS");
  const stillPending = semis.find(match => match.status === "PENDING");
  assert.ok(liveMatch && stillPending, "only one simultaneous start may claim the board");
  assert.equal(semis.filter(match => match.status === "IN_PROGRESS").length, 1);
  assert.ok(concurrentStarts.some(result =>
    result.message && /already in progress|earlier knockout match/.test(result.message),
  ));

  const movingLiveMatch = await request(
    "patch", "/api/tournaments/:id/matches/:matchId/board",
    { boardNumber: 2 }, { id: "1", matchId: `${liveMatch.id}` }, undefined, true,
  );
  assert.match(movingLiveMatch.message, /PENDING/);
  assert.equal(liveMatch.boardNumber, 1);
  assert.equal(liveMatch.status, "IN_PROGRESS");

  const assigningToBusyBoard = await request(
    "patch", "/api/tournaments/:id/matches/:matchId/board",
    { boardNumber: 1 }, { id: "1", matchId: `${stillPending.id}` }, undefined, true,
  );
  assert.match(assigningToBusyBoard.message, /already has a match in progress/);
  assert.equal(stillPending.boardNumber, 1, "the pending match remains queued but cannot start");

  await request("put", "/api/scorer/matches/:matchId", {
    scoreA: 2, scoreB: 0,
  }, { matchId: `${liveMatch.id}` }, boardSession);
  const reassigned = await request(
    "patch", "/api/tournaments/:id/matches/:matchId/board",
    { boardNumber: 2 }, { id: "1", matchId: `${stillPending.id}` },
  );
  assert.equal(reassigned.boardNumber, 2, "the pending match can be rerouted once its target is free");
});

for (let groupCount = 2; groupCount <= 8; groupCount++) {
  for (const rotation of [false, true]) {
    for (const resultMode of ["admin", "scorer"] as const) {
      test(`real routes: ${groupCount} groups, rotation ${rotation}, ${resultMode} through both finals`, async () => {
        const { rows, request, events } = await harness();
        await request("post", api.tournaments.create.path, {
          name: "Isolated bracket test", type: "MULTI_STAGE", randomize: false,
          playerNames: Array.from({ length: groupCount * 3 }, (_, i) => `Player ${i + 1}`),
          settings: {
            groupCount, promotedPerGroup: 2, seeded: true,
            enableThirdPlaceBracket: true,
            groupScheduleMode: rotation ? "board_rotation" : "standard",
            numberOfBoards: rotation ? Math.max(1, Math.floor(groupCount / 2)) : undefined,
            groupBestOf: 3, knockoutBestOf: 3,
          },
        });
        const boardCount = rotation && groupCount === Math.max(1, Math.floor(groupCount / 2)) * 2
          ? Math.max(1, Math.floor(groupCount / 2))
          : groupCount;
        const moveToOtherBoard = (board: number) => board === boardCount ? 1 : board + 1;
        const boardData = (boardNumber: number) => request(
          "get", "/api/scorer/board-data", {}, {},
          { tournamentId: rows.tournaments[0].id, boardNumber },
        );
        const assignBoard = (match: any, board: number | null) => request(
          "patch",
          "/api/tournaments/:id/matches/:matchId/board",
          { boardNumber: board },
          { id: `${rows.tournaments[0].id}`, matchId: `${match.id}` },
        );
        const firstGroupMatch = rows.matches.find(
          match => match.stage === "GROUP" && match.status === "PENDING",
        );
        assert.ok(firstGroupMatch, "a pending group match is available for reassignment");
        const firstGroupIndex = rows.groups
          .slice()
          .sort((a, b) => a.name.localeCompare(b.name))
          .findIndex(group => group.id === firstGroupMatch.groupId);
        const naturalGroupBoard = rotation
          ? Math.floor(firstGroupIndex / 2) + 1
          : firstGroupIndex + 1;
        await assignBoard(firstGroupMatch, moveToOtherBoard(naturalGroupBoard));
        assert.ok((await boardData(moveToOtherBoard(naturalGroupBoard))).matches
          .some(match => match.id === firstGroupMatch.id),
        "group matches are delivered to the selected board immediately");
        await assignBoard(firstGroupMatch, null);
        assert.equal(firstGroupMatch.boardNumber, null);
        assert.ok((await boardData(naturalGroupBoard)).matches
          .some(match => match.id === firstGroupMatch.id),
        "clearing a manual assignment restores the natural group or rotation board");

        const result = async (match: any) => {
          const aWins = match.stage !== "GROUP" || match.playerAId < match.playerBId;
          const scoreA = aWins ? Math.ceil(match.bestOf / 2) : 0;
          const scoreB = aWins ? 0 : Math.ceil(match.bestOf / 2);
          if (resultMode === "admin") {
            await request("put", api.matches.update.path, { scoreA, scoreB }, { id: `${match.id}` });
          } else {
            // Start-state is normally set by the scorer's separate start endpoint.
            match.status = "IN_PROGRESS";
            await request("put", "/api/scorer/matches/:matchId", { scoreA, scoreB },
              { matchId: `${match.id}` }, { tournamentId: 1, boardNumber: match.boardNumber || 1 });
          }
        };
        for (const match of rows.matches.filter(m => m.stage === "GROUP")) await result(match);
        const tp = rows.matches.filter(m => m.roundKey.startsWith("TP_"));
        const main = rows.matches.filter(m => m.stage === "KNOCKOUT" && !m.roundKey.startsWith("TP_"));
        const qualifiers = new Set(tp.flatMap(m => [m.playerAId, m.playerBId]).filter(Boolean));
        assert.deepEqual([...qualifiers].sort((a, b) => a - b),
          Array.from({ length: groupCount }, (_, i) => (i + 1) * 3));
        assert.equal(tp.filter(m => m.status === "COMPLETED").length,
          2 ** Math.ceil(Math.log2(groupCount)) - groupCount);
        if (groupCount === 2 && !rotation) {
          const board1 = await request("get", "/api/scorer/board-data", {}, {}, {
            tournamentId: rows.tournaments[0].id, boardNumber: 1,
          });
          const board2 = await request("get", "/api/scorer/board-data", {}, {}, {
            tournamentId: rows.tournaments[0].id, boardNumber: 2,
          });
          assert.ok(board1.matches.some(m => m.roundKey === "SF" && m.status === "PENDING" && m.playerAId && m.playerBId),
            "Board 1 receives semifinal 1 after the group stage");
          assert.ok(board2.matches.some(m => m.roundKey === "SF" && m.status === "PENDING" && m.playerAId && m.playerBId),
            "Board 2 receives semifinal 2 after the group stage");
          assert.ok(board2.matches.some(m => m.roundKey === "TP_F" && m.boardNumber === 2),
            "the consolation final is reserved for Board 2");
          assert.ok(events.some(event => event.type === "match" &&
            event.args[2]?.roundKey === "SF" && event.args[2]?.boardNumber === 1),
          "semifinal assignments are broadcast immediately to connected scorer clients");
        }

        const manualMain = main.find(m => m.status === "PENDING" && m.playerAId && m.playerBId);
        const manualTp = tp.find(m => m.status === "PENDING" && m.playerAId && m.playerBId);
        assert.ok(manualMain && manualTp, "both brackets have eligible matches after qualification");
        const defaultMainBoard = manualMain.boardNumber;
        const defaultTpBoard = manualTp.boardNumber;
        const manualMainBoard = moveToOtherBoard(defaultMainBoard || 1);
        const manualTpBoard = moveToOtherBoard(defaultTpBoard || 1);
        await assignBoard(manualMain, manualMainBoard);
        await assignBoard(manualTp, manualTpBoard);
        assert.equal(manualMain.boardNumber, manualMainBoard);
        assert.equal(manualTp.boardNumber, manualTpBoard);
        const reassignedBoard = await request(
          "get", "/api/scorer/board-data", {}, {},
          { tournamentId: rows.tournaments[0].id, boardNumber: manualTpBoard },
        );
        assert.ok(reassignedBoard.matches.some(m => m.id === manualTp.id),
          "scorer board data reflects a manual consolation assignment immediately");

        await assignBoard(manualMain, null);
        await assignBoard(manualTp, null);
        assert.equal(manualMain.boardNumber, defaultMainBoard, "Default restores the main bracket schedule");
        assert.equal(manualTp.boardNumber, defaultTpBoard, "Default restores the consolation schedule");

        for (const match of tp) {
          assert.ok(match.boardNumber >= 1 && match.boardNumber <= groupCount);
          if (!rotation) {
            const sameRound = tp.filter(m => m.roundKey === match.roundKey);
            assert.equal(match.boardNumber, groupCount === 2 ? 2 : sameRound.indexOf(match) + 1);
          }
        }
        if (groupCount === 8 && rotation) {
          assert.deepEqual(main.slice(0, 8).map(m => [m.playerAId, m.playerBId]),
            [[1, 23], [4, 20], [7, 17], [10, 14], [13, 11], [16, 8], [19, 5], [22, 2]]);
          assert.deepEqual(tp.slice(0, 4).map(m => m.boardNumber), [3, 4, 3, 4]);
        }
        for (const match of main) {
          if (match.status === "COMPLETED") continue;
          assert.ok(match.playerAId && match.playerBId, `main ${match.roundKey} is playable`);
          const manuallyAssignedBoard = moveToOtherBoard(match.boardNumber || 1);
          await assignBoard(match, manuallyAssignedBoard);
          assert.equal(match.boardNumber, manuallyAssignedBoard);
          await assignBoard(match, null);
          await result(match);
          if (groupCount === 2 && !rotation && match === main.find(m => m.roundKey === "SF")) {
            const board1 = await request("get", "/api/scorer/board-data", {}, {}, {
              tournamentId: rows.tournaments[0].id, boardNumber: 1,
            });
            const waitingFinal = board1.matches.find(m => m.roundKey === "F");
            assert.equal(waitingFinal.status, "PENDING");
            assert.ok(Boolean(waitingFinal.playerAId) !== Boolean(waitingFinal.playerBId),
              "Board 1 can see the final waiting for the other semifinal winner");
          }
        }
        assert.notEqual(rows.tournaments[0].status, "COMPLETED", "waits for consolation final");
        const mainResults = main.map(m => ({
          id: m.id, playerAId: m.playerAId, playerBId: m.playerBId,
          winnerId: m.winnerId, scoreA: m.scoreA, scoreB: m.scoreB, status: m.status,
        }));
        for (const match of tp) {
          if (match.status === "COMPLETED") continue;
          assert.ok(match.playerAId && match.playerBId, `consolation ${match.roundKey} is playable`);
          const manuallyAssignedBoard = moveToOtherBoard(match.boardNumber || 1);
          await assignBoard(match, manuallyAssignedBoard);
          assert.equal(match.boardNumber, manuallyAssignedBoard);
          await assignBoard(match, null);
          await result(match);
        }
        assert.ok(tp.find(m => m.roundKey === "TP_F").winnerId);
        assert.equal(rows.tournaments[0].status, "COMPLETED");
        assert.deepEqual(main.map(m => ({
          id: m.id, playerAId: m.playerAId, playerBId: m.playerBId,
          winnerId: m.winnerId, scoreA: m.scoreA, scoreB: m.scoreB, status: m.status,
        })), mainResults, "consolation never changes main participants or results");
      });
    }
  }
}
