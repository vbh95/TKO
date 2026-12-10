import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { api } from "../shared/routes";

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
      name: "ko-board-test-double",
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
    getMatchNotesByMatchIds: async () => [],
    getMatchNote: async () => undefined,
    getUser: async (id: number) => ({ id, name: "Admin", email: "admin@test.com", isSuperUser: false }),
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

  const request = async (method: string, path: string, body: any = {}, params: any = {}, boardSession?: any) => {
    const h = routes.get(`${method}:${path}`);
    assert.ok(h, `Route not found: ${method} ${path}`);
    const req: any = {
      method: method.toUpperCase(),
      path,
      params,
      body: copy(body),
      query: {},
      headers: {},
      cookies: boardSession ? { boardAccessToken: "tok" } : {},
      isAuthenticated: () => true,
      user: { id: 1, isSuperUser: false },
      boardSession,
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
      if (!fn) return;
      if (fn.name === "isBoardAuthenticated" && boardSession) {
        req.boardSession = boardSession;
        return next();
      }
      await fn(req, res, next);
    };
    await next();
    return res;
  };

  return { rows, request };
}

for (const groupScheduleMode of ["standard", "board_rotation"] as const) {
  test(`exact 4-board knockout allocation persisted from start (${groupScheduleMode}) and consistent across DB, scorer, and public board endpoints`, async () => {
    const { rows, request } = await createHarness();
    const isRotation = groupScheduleMode === "board_rotation";
    const groupCount = isRotation ? 8 : 4;
    const playerCount = isRotation ? 32 : 24;

    const created = await request("post", api.tournaments.create.path, {
      name: `4-Board ${groupScheduleMode}`,
      type: "MULTI_STAGE",
      randomize: false,
      playerNames: Array.from({ length: playerCount }, (_, i) => `P${i + 1}`),
      settings: {
        targetCapacity: playerCount,
        groupCount,
        groupBestOf: 3,
        promotedPerGroup: 2,
        seeded: true,
        groupScheduleMode,
        numberOfBoards: isRotation ? 4 : undefined,
        knockoutBestOfByRound: { lastSixteen: 5, quarterFinal: 5, semiFinal: 7, final: 9 },
        enableThirdAndFourthPlaceBracket: true,
        thirdAndFourthPlaceBestOfByRound: { lastSixteen: 5, quarterFinal: 5, semiFinal: 5, final: 7 },
      },
    });
    assert.equal(created.statusCode, 201);
    const tid = created.data.id;

    // Immediately after creation (before any group finishes), DB records must already have exact 4-board allocations!
    const byRound = (rk: string) =>
      rows.matches.filter(m => m.tournamentId === tid && m.roundKey === rk).sort((a, b) => a.order - b.order);

    assert.deepEqual(byRound("QF").map(m => m.boardNumber), [1, 2, 1, 2], "Main QF1..4 -> Boards 1,2,1,2");
    assert.deepEqual(byRound("SF").map(m => m.boardNumber), [1, 2], "Main SF1..2 -> Boards 1,2");
    assert.deepEqual(byRound("F").map(m => m.boardNumber), [1], "Main Final -> Board 1");
    assert.deepEqual(byRound("T34_QF").map(m => m.boardNumber), [3, 4, 3, 4], "Consolation QF1..4 -> Boards 3,4,3,4");
    assert.deepEqual(byRound("T34_SF").map(m => m.boardNumber), [3, 4], "Consolation SF1..2 -> Boards 3,4");
    assert.deepEqual(byRound("T34_F").map(m => m.boardNumber), [3], "Consolation Final -> Board 3");

    // Public board endpoints and scorer board endpoints must expose the exact same board queues
    for (const boardNumber of [1, 2, 3, 4]) {
      const pubBoard = await request(
        "get",
        "/api/public/t/:shareToken/board/:boardNumber",
        {},
        { shareToken: created.data.shareToken, boardNumber: `${boardNumber}` },
      );
      assert.equal(pubBoard.statusCode, 200);
      const koOnBoard = pubBoard.data.matches.filter((m: any) => m.stage === "KNOCKOUT");
      if (boardNumber === 1 || boardNumber === 2) {
        assert.ok(koOnBoard.every((m: any) => !m.roundKey.startsWith("T34_")), `Board ${boardNumber} gets Main KO only`);
      } else {
        assert.ok(koOnBoard.every((m: any) => m.roundKey.startsWith("T34_")), `Board ${boardNumber} gets Consolation KO only`);
      }
    }
  });
}

test("same-round knockout matches can be played in any order while genuine bracket dependencies and manual board assignments are enforced", async () => {
  const { rows, request } = await createHarness();

  const created = await request("post", api.tournaments.create.path, {
    name: "Same-Round Order & Manual Boards",
    type: "MULTI_STAGE",
    randomize: false,
    playerNames: Array.from({ length: 24 }, (_, i) => `P${i + 1}`),
    settings: {
      targetCapacity: 24,
      groupCount: 4,
      groupBestOf: 3,
      promotedPerGroup: 2,
      seeded: true,
      knockoutBestOfByRound: { quarterFinal: 5, semiFinal: 7, final: 9 },
      enableThirdAndFourthPlaceBracket: true,
      thirdAndFourthPlaceBestOfByRound: { quarterFinal: 5, semiFinal: 5, final: 7 },
    },
  });
  const tid = created.data.id;

  // Complete all group matches so all 4 Main QFs and 4 Consolation QFs have confirmed participants
  for (const gm of rows.matches.filter(m => m.stage === "GROUP")) {
    await request("put", api.matches.update.path, { scoreA: 2, scoreB: 0 }, { id: `${gm.id}` });
  }

  const mainQFs = rows.matches.filter(m => m.roundKey === "QF").sort((a, b) => a.order - b.order);
  const mainSFs = rows.matches.filter(m => m.roundKey === "SF").sort((a, b) => a.order - b.order);
  const mainFinal = rows.matches.find(m => m.roundKey === "F")!;
  const conQFs = rows.matches.filter(m => m.roundKey === "T34_QF").sort((a, b) => a.order - b.order);
  const conSFs = rows.matches.filter(m => m.roundKey === "T34_SF").sort((a, b) => a.order - b.order);
  const conFinal = rows.matches.find(m => m.roundKey === "T34_F")!;

  // 1. Start and finish Main QF3 on Board 1 BEFORE Main QF1 is even started!
  const startQf3 = await request(
    "post",
    "/api/scorer/matches/:matchId/start",
    {},
    { matchId: `${mainQFs[2].id}` },
    { tournamentId: tid, boardNumber: 1 },
  );
  assert.equal(startQf3.statusCode, 200, "QF3 must be allowed to start before QF1 on Board 1");
  await request("put", api.matches.update.path, { scoreA: 3, scoreB: 0 }, { id: `${mainQFs[2].id}` });

  // 2. Start and finish Main QF4 on Board 2 BEFORE Main QF2 is started!
  const startQf4 = await request(
    "post",
    "/api/scorer/matches/:matchId/start",
    {},
    { matchId: `${mainQFs[3].id}` },
    { tournamentId: tid, boardNumber: 2 },
  );
  assert.equal(startQf4.statusCode, 200, "QF4 must be allowed to start before QF2 on Board 2");
  await request("put", api.matches.update.path, { scoreA: 3, scoreB: 0 }, { id: `${mainQFs[3].id}` });

  // 3. Now Main SF2 has BOTH confirmed participants (winners of QF3 & QF4) while Main SF1 is still waiting on QF1 & QF2!
  //    Main SF2 MUST be allowed to start on Board 2 before SF1 (or QF2) is played!
  const startSf2 = await request(
    "post",
    "/api/scorer/matches/:matchId/start",
    {},
    { matchId: `${mainSFs[1].id}` },
    { tournamentId: tid, boardNumber: 2 },
  );
  assert.equal(startSf2.statusCode, 200, "SF2 must be allowed once its own feeders (QF3 & QF4) complete");
  await request("put", api.matches.update.path, { scoreA: 4, scoreB: 0 }, { id: `${mainSFs[1].id}` });

  // 4. Genuine dependency check: Main SF1 MUST be blocked because QF1 & QF2 are not complete yet
  const blockedSf1 = await request(
    "post",
    "/api/scorer/matches/:matchId/start",
    {},
    { matchId: `${mainSFs[0].id}` },
    { tournamentId: tid, boardNumber: 1 },
  );
  assert.equal(blockedSf1.statusCode, 400);

  // 5. Genuine dependency check: Main Final MUST be blocked because SF1 is not complete yet
  const blockedFinal = await request(
    "post",
    "/api/scorer/matches/:matchId/start",
    {},
    { matchId: `${mainFinal.id}` },
    { tournamentId: tid, boardNumber: 1 },
  );
  assert.equal(blockedFinal.statusCode, 400);

  // 6. Manual Admin Board Assignment: move Consolation QF2 from Board 4 -> Board 1 (cross-bracket!)
  const moveConQf2 = await request(
    "patch",
    "/api/tournaments/:id/matches/:matchId/board",
    { boardNumber: 1 },
    { id: `${tid}`, matchId: `${conQFs[1].id}` },
  );
  assert.equal(moveConQf2.statusCode, 200);
  assert.equal(rows.matches.find(m => m.id === conQFs[1].id).boardNumber, 1);

  // 7. Complete Main QF1 on Board 1, and verify manual assignment of Consolation QF2 on Board 1 persists (not overwritten!)
  await request("post", "/api/scorer/matches/:matchId/start", {}, { matchId: `${mainQFs[0].id}` }, { tournamentId: tid, boardNumber: 1 });
  await request("put", api.matches.update.path, { scoreA: 3, scoreB: 0 }, { id: `${mainQFs[0].id}` });
  assert.equal(rows.matches.find(m => m.id === conQFs[1].id).boardNumber, 1, "Manual board override must persist after other matches finish");

  // 8. Start Consolation QF2 on its manually assigned Board 1!
  const startMovedConQf2 = await request(
    "post",
    "/api/scorer/matches/:matchId/start",
    {},
    { matchId: `${conQFs[1].id}` },
    { tournamentId: tid, boardNumber: 1 },
  );
  assert.equal(startMovedConQf2.statusCode, 200, "Manually moved Consolation QF2 can start on Board 1");
  await request("put", api.matches.update.path, { scoreA: 3, scoreB: 0 }, { id: `${conQFs[1].id}` });

  // 9. Return Consolation QF4 to a manual board (Board 2) and then restore it to Default (Board 4)
  const moveConQf4 = await request(
    "patch",
    "/api/tournaments/:id/matches/:matchId/board",
    { boardNumber: 2 },
    { id: `${tid}`, matchId: `${conQFs[3].id}` },
  );
  assert.equal(moveConQf4.statusCode, 200);
  assert.equal(rows.matches.find(m => m.id === conQFs[3].id).boardNumber, 2);

  const restoreConQf4 = await request(
    "patch",
    "/api/tournaments/:id/matches/:matchId/board",
    { boardNumber: null },
    { id: `${tid}`, matchId: `${conQFs[3].id}` },
  );
  assert.equal(restoreConQf4.statusCode, 200);
  assert.equal(rows.matches.find(m => m.id === conQFs[3].id).boardNumber, 4, "Default restores Consolation QF4 back to Board 4");

  // Finish remaining matches and verify tournament completes cleanly
  await request("put", api.matches.update.path, { scoreA: 3, scoreB: 0 }, { id: `${mainQFs[1].id}` });
  await request("put", api.matches.update.path, { scoreA: 4, scoreB: 0 }, { id: `${mainSFs[0].id}` });
  // Manually reassign Main Final from Board 1 -> Board 2 before playing it!
  const moveMainFinal = await request(
    "patch",
    "/api/tournaments/:id/matches/:matchId/board",
    { boardNumber: 2 },
    { id: `${tid}`, matchId: `${mainFinal.id}` },
  );
  assert.equal(moveMainFinal.statusCode, 200);
  assert.equal(rows.matches.find(m => m.id === mainFinal.id).boardNumber, 2);
  await request("post", "/api/scorer/matches/:matchId/start", {}, { matchId: `${mainFinal.id}` }, { tournamentId: tid, boardNumber: 2 });
  await request("put", api.matches.update.path, { scoreA: 5, scoreB: 0 }, { id: `${mainFinal.id}` });

  await request("put", api.matches.update.path, { scoreA: 3, scoreB: 0 }, { id: `${conQFs[0].id}` });
  await request("put", api.matches.update.path, { scoreA: 3, scoreB: 0 }, { id: `${conQFs[2].id}` });
  await request("put", api.matches.update.path, { scoreA: 3, scoreB: 0 }, { id: `${conQFs[3].id}` });
  await request("put", api.matches.update.path, { scoreA: 3, scoreB: 0 }, { id: `${conSFs[0].id}` });
  await request("put", api.matches.update.path, { scoreA: 3, scoreB: 0 }, { id: `${conSFs[1].id}` });
  await request("put", api.matches.update.path, { scoreA: 4, scoreB: 0 }, { id: `${conFinal.id}` });

  assert.equal(rows.tournaments[0].status, "COMPLETED");
});

test("server-side tournament-wide group completion gate blocks premature knockout start/score/assignment while preserving progressive bracket population and auto-unlocking on final group match", async () => {
  const { rows, request } = await createHarness();

  const created = await request("post", api.tournaments.create.path, {
    name: "Group Gate 24P",
    type: "MULTI_STAGE",
    randomize: false,
    playerNames: Array.from({ length: 24 }, (_, i) => `P${i + 1}`),
    settings: {
      targetCapacity: 24,
      groupCount: 4,
      groupBestOf: 3,
      promotedPerGroup: 2,
      seeded: true,
      knockoutBestOfByRound: { quarterFinal: 5, semiFinal: 7, final: 9 },
      enableThirdAndFourthPlaceBracket: true,
      thirdAndFourthPlaceBestOfByRound: { quarterFinal: 5, semiFinal: 5, final: 7 },
    },
  });
  assert.equal(created.statusCode, 201);
  const tid = created.data.id;
  const groups = rows.groups.filter(g => g.tournamentId === tid).sort((a, b) => a.name.localeCompare(b.name));

  // Complete Groups A, B, C (45/45) and 13/15 of Group D (total 58/60)
  const groupDMatches = rows.matches.filter(m => m.groupId === groups[3].id).sort((a, b) => a.order - b.order);
  const toComplete = rows.matches.filter(
    m => m.stage === "GROUP" && m.id !== groupDMatches[13].id && m.id !== groupDMatches[14].id,
  );
  for (const gm of toComplete) {
    await request("put", api.matches.update.path, { scoreA: 2, scoreB: 0 }, { id: `${gm.id}` });
  }

  // Progressive bracket population MUST still have confirmed Main QF1, Main QF4, Consolation QF1, Consolation QF4!
  const mainQf1 = rows.matches.find(m => m.roundKey === "QF" && m.boardNumber === 1 && m.playerAId && m.playerBId);
  const conQf4 = rows.matches.find(m => m.roundKey === "T34_QF" && m.boardNumber === 4 && m.playerAId && m.playerBId);
  assert.ok(mainQf1, "Main QF1 should be progressively populated");
  assert.ok(conQf4, "Consolation QF4 should be progressively populated");

  // Scorer data on Boards 1, 2, 3 must withhold knockout matches and report 58/60 group progress
  for (const bn of [1, 2, 3]) {
    const boardRes = await request("get", "/api/scorer/board-data", {}, {}, { tournamentId: tid, boardNumber: bn });
    assert.equal(boardRes.statusCode, 200);
    assert.deepEqual(boardRes.data.groupStageProgress, { total: 60, completed: 58, remaining: 2, isComplete: false });
    assert.equal(boardRes.data.matches.filter((m: any) => m.stage !== "GROUP").length, 0, `Board ${bn} must not receive knockout matches yet`);
  }

  // Scorer data on Board 4 must return ONLY Group D matches (2 pending) and 0 knockout matches
  const board4Res = await request("get", "/api/scorer/board-data", {}, {}, { tournamentId: tid, boardNumber: 4 });
  assert.equal(board4Res.data.matches.filter((m: any) => m.stage !== "GROUP").length, 0);
  const pendingBoard4 = board4Res.data.matches.filter((m: any) => m.status === "PENDING");
  assert.deepEqual(pendingBoard4.map((m: any) => m.id), [groupDMatches[13].id, groupDMatches[14].id]);

  // Backend MUST reject premature knockout start, scorer result, admin result, and manual knockout board assignment
  const prematureStart = await request("post", "/api/scorer/matches/:matchId/start", {}, { matchId: `${mainQf1.id}` }, { tournamentId: tid, boardNumber: 1 });
  assert.equal(prematureStart.statusCode, 409);

  const prematureAdminScore = await request("put", api.matches.update.path, { scoreA: 3, scoreB: 0 }, { id: `${mainQf1.id}` });
  assert.equal(prematureAdminScore.statusCode, 409);

  const prematureManualBoard = await request("patch", "/api/tournaments/:id/matches/:matchId/board", { boardNumber: 2 }, { id: `${tid}`, matchId: `${mainQf1.id}` });
  assert.equal(prematureManualBoard.statusCode, 409);

  // Manual GROUP board assignment MUST still work during group stage!
  const manualGroupMove = await request("patch", "/api/tournaments/:id/matches/:matchId/board", { boardNumber: 1 }, { id: `${tid}`, matchId: `${groupDMatches[14].id}` });
  assert.equal(manualGroupMove.statusCode, 200);
  await request("patch", "/api/tournaments/:id/matches/:matchId/board", { boardNumber: null }, { id: `${tid}`, matchId: `${groupDMatches[14].id}` });

  // Complete the final 2 Group D matches -> all 4 boards unlock their knockout queues immediately!
  await request("put", api.matches.update.path, { scoreA: 2, scoreB: 0 }, { id: `${groupDMatches[13].id}` });
  await request("put", api.matches.update.path, { scoreA: 2, scoreB: 0 }, { id: `${groupDMatches[14].id}` });

  for (const bn of [1, 2, 3, 4]) {
    const unlockedBoard = await request("get", "/api/scorer/board-data", {}, {}, { tournamentId: tid, boardNumber: bn });
    assert.deepEqual(unlockedBoard.data.groupStageProgress, { total: 60, completed: 60, remaining: 0, isComplete: true });
    assert.ok(unlockedBoard.data.matches.filter((m: any) => m.stage !== "GROUP").length > 0, `Board ${bn} unlocks knockout matches once all 60 group matches complete`);
  }

  // Knockout start and manual board reassignment now succeed!
  const unlockedStart = await request("post", "/api/scorer/matches/:matchId/start", {}, { matchId: `${mainQf1.id}` }, { tournamentId: tid, boardNumber: 1 });
  assert.equal(unlockedStart.statusCode, 200);
});
