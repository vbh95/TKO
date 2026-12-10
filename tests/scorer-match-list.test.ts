import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Render the actual tablet component with synthetic query data. Browser-only
// integrations are replaced, and neither authentication nor the DB is accessed.
const bundle = await build({
  entryPoints: ["client/src/pages/scorer.tsx"],
  bundle: true, write: false, platform: "node", format: "cjs",
  packages: "external", jsx: "automatic",
  plugins: [{
    name: "scorer-render-fixtures",
    setup(builder) {
      builder.onResolve({
        filter: /^(wouter|@tanstack\/react-query|html5-qrcode|@\/hooks\/(use-theme|use-socket|use-toast)|@\/assets\/|@assets\/)/,
      }, args => ({ path: args.path, namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, args => {
        const contents = args.path === "wouter"
          ? "export const useParams = () => TEST_PARAMS;"
          : args.path === "@tanstack/react-query"
            ? `export const useQuery = () => ({data: TEST_DATA, isLoading:false, error:null, refetch:async()=>({data:TEST_DATA})});
               export const useMutation = () => ({mutate:()=>{}, mutateAsync:async()=>{}, isPending:false});`
            : args.path.includes("use-theme")
              ? 'export const useTheme = () => ({theme:"dark",toggleTheme:()=>{}});'
              : args.path.includes("use-socket")
                ? `export const useSocket = () => ({
                    on:()=>()=>{}, socket:{connected:true}, joinScorer:()=>{}, joinBoard:()=>{}
                  });`
                : args.path.includes("use-toast")
                  ? "export const useToast = () => ({toast:()=>{}});"
                  : args.path === "html5-qrcode"
                    ? "export class Html5Qrcode {}"
                    : 'export default "test-logo";';
        return { contents, loader: "js" };
      });
    },
  }],
});

function renderBoard(boardNumber: number, matches: any[]) {
  const data = {
    tournament: {
      id: 123, name: "Isolated tablet", type: "MULTI_STAGE", status: "IN_PROGRESS",
      settings: { groupCount: 2, groupBestOf: 3 },
    },
    boardNumber, totalBoards: 2, group: { id: boardNumber, name: `Group ${boardNumber}` },
    players: [1, 2, 3, 4].map(id => ({ id, name: `Player ${id}` })),
    matches,
  };
  const module = { exports: {} as any };
  new Function("require", "module", "exports", "TEST_DATA", "TEST_PARAMS", "window", bundle.outputFiles[0].text)(
    createRequire(import.meta.url), module, module.exports, data,
    { tournamentId: "123", boardNumber: `${boardNumber}` }, { innerWidth: 1024, innerHeight: 768 },
  );
  return renderToStaticMarkup(createElement(module.exports.default));
}

function match(id: number, roundKey: string, boardNumber: number, values: any = {}) {
  return {
    id, stage: "KNOCKOUT", roundKey, groupId: null, boardNumber,
    order: id, playerAId: null, playerBId: null, scoreA: 0, scoreB: 0,
    bestOf: 3, status: "PENDING", winnerId: null, scorerId: null, scorerName: null,
    ...values,
  };
}

for (const boardNumber of [1, 2]) {
  test(`Board ${boardNumber} renders semifinals, waiting finalists, ready finals, then completion`, () => {
    const semi = match(10 + boardNumber, "SF", boardNumber);
    const final = match(20 + boardNumber, boardNumber === 1 ? "F" : "TP_F", boardNumber);
    let html = renderBoard(boardNumber, [semi, final]);
    assert.ok(html.includes('data-testid="card-waiting-for-assignment"'));
    assert.ok(!html.includes('data-testid="card-all-done"'));
    Object.assign(semi, { playerAId: 1, playerBId: 2 });
    html = renderBoard(boardNumber, [semi, final]);
    assert.ok(html.includes('data-testid="button-start-next-match"'));
    assert.ok(html.includes("Semi-Final"));
    Object.assign(semi, { status: "COMPLETED", winnerId: 1 });
    if (boardNumber === 1) {
      final.playerAId = 1;
      html = renderBoard(boardNumber, [semi, final]);
      assert.ok(html.includes('data-testid="card-waiting-for-assignment"'));
      assert.ok(!html.includes('data-testid="button-start-next-match"'));
      assert.ok(!html.includes('data-testid="card-all-done"'));
    }
    Object.assign(final, { playerAId: 1, playerBId: 3 });
    html = renderBoard(boardNumber, [semi, final]);
    assert.ok(html.includes('data-testid="button-start-next-match"'));
    assert.ok(html.includes(boardNumber === 1 ? "Final" : "3rd Place Final"));
    assert.equal(renderBoard(boardNumber, [semi, final]), html, "fresh mount retains the same assignment");
    Object.assign(final, { status: "COMPLETED", winnerId: 1 });
    html = renderBoard(boardNumber, [semi, final]);
    assert.ok(html.includes('data-testid="card-all-done"'));
    assert.ok(!html.includes('data-testid="button-start-next-match"'));
  });
}
