import { useParams } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Loader2, Trophy, Target, Wifi, WifiOff, Eye, Sun, Moon } from "lucide-react";
import { useTheme } from "@/hooks/use-theme";
import tkoLogoFull from "@assets/TKO_White-03_1771177730967.png";
import { useSocket } from "@/hooks/use-socket";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { isConsolationRound, isThirdFourthPlaceRound } from "@shared/third-fourth-place-bracket";
import { selectBoardPendingQueue } from "@shared/board-queue";

interface LiveScoring {
  matchId: number;
  remainingA: number;
  remainingB: number;
  currentThrower: 'A' | 'B';
  legsWonA: number;
  legsWonB: number;
  playerAName: string;
  playerBName: string;
  bestOf: number;
  avgA: string;
  avgB: string;
  dartsA: number;
  dartsB: number;
  lastScoreA: number | null;
  lastScoreB: number | null;
}

interface BoardData {
  tournament: {
    id: number;
    name: string;
    type: string;
    status: string;
    settings: any;
  };
  group: {
    id: number;
    name: string;
  };
  boardNumber: number;
  totalBoards: number;
  players: Array<{
    id: number;
    name: string;
  }>;
  matches: Array<{
    id: number;
    playerAId: number | null;
    playerBId: number | null;
    scoreA: number | null;
    scoreB: number | null;
    status: string;
    winnerId: number | null;
    roundKey: string | null;
    groupId: number | null;
    matchOrder: number | null;
  }>;
}

export default function BoardView() {
  const { shareToken, boardNumber } = useParams();
  const { joinPublic, joinBoard, on, socket } = useSocket();
  const [isConnected, setIsConnected] = useState(false);
  const [liveScoring, setLiveScoring] = useState<LiveScoring | null>(null);

  const { theme, toggleTheme } = useTheme();

  const { data, isLoading, error, refetch } = useQuery<BoardData>({
    queryKey: ['/api/public/t', shareToken, 'board', boardNumber],
    queryFn: async () => {
      const res = await fetch(`/api/public/t/${shareToken}/board/${boardNumber}`);
      if (!res.ok) throw new Error("Failed to fetch board data");
      return res.json();
    },
    refetchInterval: 10000,
  });

  useEffect(() => {
    if (!shareToken) return;
    const rejoin = () => {
      joinPublic(shareToken);
      if (data?.tournament?.id && boardNumber) {
        joinBoard(data.tournament.id, parseInt(boardNumber), shareToken);
      }
      refetch();
    };
    rejoin();
    socket.on("connect", rejoin);
    return () => { socket.off("connect", rejoin); };
  }, [shareToken, data?.tournament?.id, boardNumber, joinPublic, joinBoard, socket, refetch]);

  useEffect(() => {
    const cleanup1 = on("connect", () => setIsConnected(true));
    const cleanup2 = on("disconnect", () => setIsConnected(false));
    const cleanup3 = on("match:updated", () => { setLiveScoring(null); refetch(); });
    const cleanup4 = on("tournament:updated", () => refetch());
    const cleanup5 = on("leg:scoring", (incoming: LiveScoring) => {
      setLiveScoring(incoming);
    });
    setIsConnected(socket.connected);
    return () => { cleanup1(); cleanup2(); cleanup3(); cleanup4(); cleanup5(); };
  }, [on, socket, refetch]);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center" data-testid="board-loading">
        <Loader2 className="w-10 h-10 animate-spin text-primary" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center text-center p-4" data-testid="board-error">
        <Target className="w-16 h-16 text-muted-foreground mb-4" />
        <h1 className="text-2xl font-bold">Board Not Found</h1>
        <p className="text-muted-foreground mt-2">This board link might be invalid or the tournament sharing is disabled.</p>
      </div>
    );
  }

  const { tournament, group, boardNumber: boardNum, totalBoards, players, matches } = data;
  const getPlayer = (id: number | null) => players.find(p => p.id === id) || null;

  const ptsWin = (tournament.settings as any)?.pointsForWin ?? 2;
  const ptsLoss = (tournament.settings as any)?.pointsForLoss ?? 0;

  const completedMatches = matches.filter(m => m.status === 'COMPLETED');

  const standings = players.map(player => {
    const playerMatches = completedMatches.filter(m =>
      m.playerAId === player.id || m.playerBId === player.id
    );
    let played = 0, won = 0, lost = 0, legsFor = 0, legsAgainst = 0;
    playerMatches.forEach(m => {
      played++;
      const isA = m.playerAId === player.id;
      const myScore = isA ? (m.scoreA || 0) : (m.scoreB || 0);
      const oppScore = isA ? (m.scoreB || 0) : (m.scoreA || 0);
      legsFor += myScore;
      legsAgainst += oppScore;
      if (m.winnerId === player.id) won++;
      else lost++;
    });
    return {
      ...player, played, won, lost, legsFor, legsAgainst,
      diff: legsFor - legsAgainst,
      pts: (won * ptsWin) + (lost * ptsLoss)
    };
  }).sort((a, b) => {
    if (b.pts !== a.pts) return b.pts - a.pts;
    if (b.legsFor !== a.legsFor) return b.legsFor - a.legsFor;
    const h2h = completedMatches.find(m =>
      (m.playerAId === a.id && m.playerBId === b.id) ||
      (m.playerAId === b.id && m.playerBId === a.id)
    );
    if (h2h) {
      if (h2h.winnerId === a.id) return -1;
      if (h2h.winnerId === b.id) return 1;
    }
    return 0;
  });

  const isBoardRotation = (tournament.settings as any)?.groupScheduleMode === "board_rotation" &&
    Number.isInteger((tournament.settings as any)?.numberOfBoards) &&
    ((tournament.settings as any)?.numberOfBoards || 0) > 0;
  const currentMatch = matches.find(m => m.status === 'IN_PROGRESS');
  const { nextUpMatch: nextPending } = selectBoardPendingQueue(matches, {
    boardNumber: boardNum,
    naturalGroupId: group?.id ?? null,
    isBoardRotation,
    knockoutUnlocked: (data as any).groupStageProgress?.isComplete ?? true,
  });
  const currentMatchIsBronze = currentMatch?.roundKey === 'BRONZE';
  const nextPendingIsBronze = nextPending?.roundKey === 'BRONZE';

  return (
    <div className="min-h-screen bg-background" data-testid="board-view">
      <div className="bg-primary text-primary-foreground py-8 px-4 shadow-lg mb-6">
        <div className="container max-w-3xl mx-auto">
          <div className="flex items-center justify-between">
            <div>
              <div className="flex items-center gap-3 mb-1">
                <img src={tkoLogoFull} alt="TKO" className="h-8" />
              </div>
              <h1 className="text-xl md:text-2xl font-display font-bold" data-testid="text-tournament-name">{tournament.name}</h1>
              <p className="text-primary-foreground/80 text-sm" data-testid="text-board-subtitle">
                {group.name} — Board {boardNum} of {totalBoards}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={toggleTheme}
                className="p-2 rounded-lg hover:bg-white/10 transition-colors"
                data-testid="button-toggle-theme-board"
              >
                {theme === "light" ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
              </button>
              {isConnected ? (
                <Wifi className="w-4 h-4 text-green-300" />
              ) : (
                <WifiOff className="w-4 h-4 text-red-300" />
              )}
              <Badge variant="outline" className="border-white/30 text-white text-base px-3 py-1" data-testid="badge-board-number">
                Board {boardNum}
              </Badge>
            </div>
          </div>
        </div>
      </div>

      <div className="container max-w-3xl mx-auto px-4 pb-12 space-y-6">
        {tournament.status === 'NOT_STARTED' && (
          <Card className="border-2 border-primary/30 border-dashed" data-testid="card-board-prestart">
            <CardContent className="py-12 text-center space-y-2">
              <h2 className="text-xl font-bold">Waiting for tournament to start</h2>
              <p className="text-muted-foreground text-sm">
                Matches for Board {boardNum} will appear automatically once the tournament starts.
              </p>
            </CardContent>
          </Card>
        )}

        {currentMatch && (
          <Card className={currentMatchIsBronze ? "border-2 border-orange-800 shadow-xl overflow-hidden" : isConsolationRound(currentMatch.roundKey) ? "border-2 border-amber-500 shadow-xl overflow-hidden" : "border-2 border-primary shadow-xl overflow-hidden"} data-testid="card-current-match">
            <CardHeader className={currentMatchIsBronze ? "bg-orange-700/10 border-b pb-3" : isConsolationRound(currentMatch.roundKey) ? "bg-amber-500/10 border-b pb-3" : "bg-primary/10 border-b pb-3"}>
              <CardTitle className="text-lg flex items-center gap-2">
                <span className="w-3 h-3 bg-green-500 rounded-full animate-pulse" />
                Now Playing
                {isConsolationRound(currentMatch.roundKey) && (
                  <Badge className="text-xs bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-900/40 dark:text-amber-300 dark:border-amber-700">
                    {isThirdFourthPlaceRound(currentMatch.roundKey) ? "3rd & 4th Place" : "3rd Place"}
                  </Badge>
                )}
                {currentMatchIsBronze && (
                  <Badge className="text-xs bg-orange-800 text-white border-orange-900">Bronze Medal Match</Badge>
                )}
                {liveScoring && (
                  <span className="text-xs text-muted-foreground ml-auto">
                    Leg {(liveScoring.legsWonA + liveScoring.legsWonB + 1)} — Best of {liveScoring.bestOf}
                  </span>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-4 pb-4">
              {liveScoring ? (
                <div>
                  <div className="text-center mb-3">
                    <div className="flex items-center justify-center gap-3 tabular-nums">
                      <span className={cn("text-3xl font-bold", liveScoring.legsWonA >= liveScoring.legsWonB ? "text-primary" : "text-muted-foreground")}>{liveScoring.legsWonA}</span>
                      <span className="text-muted-foreground text-lg">-</span>
                      <span className={cn("text-3xl font-bold", liveScoring.legsWonB >= liveScoring.legsWonA ? "text-primary" : "text-muted-foreground")}>{liveScoring.legsWonB}</span>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div
                      className={cn(
                        "rounded-xl p-4 transition-all",
                        liveScoring.currentThrower === 'A'
                          ? "bg-red-600/15 ring-2 ring-red-500/50"
                          : "bg-green-600/15 ring-2 ring-green-500/50"
                      )}
                      data-testid="live-panel-a"
                    >
                      <div className="h-4 mb-1">
                        {liveScoring.currentThrower === 'A' && (
                          <div className="flex items-center gap-1">
                            <Eye className="w-3 h-3 text-red-500" />
                            <span className="text-[10px] font-bold uppercase tracking-wider text-red-500">Throwing</span>
                          </div>
                        )}
                      </div>
                      <p className="text-sm font-bold truncate" data-testid="live-player-a-name">{liveScoring.playerAName}</p>
                      <p className="text-5xl font-bold tabular-nums leading-none mt-1" data-testid="live-remaining-a">{liveScoring.remainingA}</p>
                      <div className="mt-3 space-y-1 text-xs text-muted-foreground">
                        <div className="flex justify-between">
                          <span>3-dart avg.</span>
                          <span className="font-medium tabular-nums text-foreground">{liveScoring.avgA}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Last score</span>
                          <span className="font-medium tabular-nums text-foreground">{liveScoring.lastScoreA !== null ? liveScoring.lastScoreA : '-'}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Darts thrown</span>
                          <span className="font-medium tabular-nums text-foreground">{liveScoring.dartsA}</span>
                        </div>
                      </div>
                    </div>
                    <div
                      className={cn(
                        "rounded-xl p-4 transition-all",
                        liveScoring.currentThrower === 'B'
                          ? "bg-red-600/15 ring-2 ring-red-500/50"
                          : "bg-green-600/15 ring-2 ring-green-500/50"
                      )}
                      data-testid="live-panel-b"
                    >
                      <div className="h-4 mb-1">
                        {liveScoring.currentThrower === 'B' && (
                          <div className="flex items-center gap-1">
                            <Eye className="w-3 h-3 text-red-500" />
                            <span className="text-[10px] font-bold uppercase tracking-wider text-red-500">Throwing</span>
                          </div>
                        )}
                      </div>
                      <p className="text-sm font-bold truncate" data-testid="live-player-b-name">{liveScoring.playerBName}</p>
                      <p className="text-5xl font-bold tabular-nums leading-none mt-1" data-testid="live-remaining-b">{liveScoring.remainingB}</p>
                      <div className="mt-3 space-y-1 text-xs text-muted-foreground">
                        <div className="flex justify-between">
                          <span>3-dart avg.</span>
                          <span className="font-medium tabular-nums text-foreground">{liveScoring.avgB}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Last score</span>
                          <span className="font-medium tabular-nums text-foreground">{liveScoring.lastScoreB !== null ? liveScoring.lastScoreB : '-'}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Darts thrown</span>
                          <span className="font-medium tabular-nums text-foreground">{liveScoring.dartsB}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between text-center">
                  <div className="flex-1">
                    <p className="text-xl font-bold" data-testid="text-current-playerA">{getPlayer(currentMatch.playerAId)?.name || "TBD"}</p>
                  </div>
                  <div className="flex items-center gap-4 px-4">
                    <span className="text-3xl font-bold" data-testid="text-current-scoreA">{currentMatch.scoreA || 0}</span>
                    <span className="text-muted-foreground text-sm uppercase font-medium">vs</span>
                    <span className="text-3xl font-bold" data-testid="text-current-scoreB">{currentMatch.scoreB || 0}</span>
                  </div>
                  <div className="flex-1">
                    <p className="text-xl font-bold" data-testid="text-current-playerB">{getPlayer(currentMatch.playerBId)?.name || "TBD"}</p>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {!currentMatch && nextPending && (
          <Card className={nextPendingIsBronze ? "border border-dashed border-orange-700/70" : isConsolationRound(nextPending.roundKey) ? "border border-dashed border-amber-400/70" : "border border-dashed border-primary/50"} data-testid="card-next-match">
            <CardHeader className="pb-3">
              <CardTitle className="text-lg text-muted-foreground flex items-center gap-2">
                Up Next
                {isConsolationRound(nextPending.roundKey) && (
                  <Badge className="text-xs bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-900/40 dark:text-amber-300 dark:border-amber-700">
                    {isThirdFourthPlaceRound(nextPending.roundKey) ? "3rd & 4th Place" : "3rd Place"}
                  </Badge>
                )}
                {nextPendingIsBronze && (
                  <Badge className="text-xs bg-orange-800 text-white border-orange-900">Bronze Medal Match</Badge>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-center justify-between text-center">
                <div className="flex-1">
                  <p className="text-lg font-semibold" data-testid="text-next-playerA">{getPlayer(nextPending.playerAId)?.name || "TBD"}</p>
                </div>
                <span className="text-muted-foreground text-sm uppercase font-medium px-4">vs</span>
                <div className="flex-1">
                  <p className="text-lg font-semibold" data-testid="text-next-playerB">{getPlayer(nextPending.playerBId)?.name || "TBD"}</p>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {tournament.status !== 'NOT_STARTED' && (
          <Card className="border-t-4 border-t-primary shadow-xl" data-testid="card-standings">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Trophy className="w-5 h-5 text-yellow-500" />
                {group.name} Standings
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[50px]">#</TableHead>
                    <TableHead>Player</TableHead>
                    <TableHead className="text-center">P</TableHead>
                    <TableHead className="text-center">W</TableHead>
                    <TableHead className="text-center">L</TableHead>
                    <TableHead className="text-center">Diff</TableHead>
                    <TableHead className="text-right font-bold">Pts</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {standings.map((player, idx) => (
                    <TableRow key={player.id} className={idx === 0 ? "bg-yellow-50 dark:bg-yellow-900/10" : ""} data-testid={`row-standing-${player.id}`}>
                      <TableCell className="font-medium text-muted-foreground">{idx + 1}</TableCell>
                      <TableCell className="font-bold">{player.name}</TableCell>
                      <TableCell className="text-center">{player.played}</TableCell>
                      <TableCell className="text-center text-green-600">{player.won}</TableCell>
                      <TableCell className="text-center text-red-500">{player.lost}</TableCell>
                      <TableCell className="text-center font-mono">
                        {player.diff > 0 ? `+${player.diff}` : player.diff}
                      </TableCell>
                      <TableCell className="text-right font-bold text-primary text-lg">{player.pts}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        )}

        {completedMatches.length > 0 && (
          <Card data-testid="card-completed-matches">
            <CardHeader className="bg-muted/50 border-b">
              <CardTitle className="text-lg">Completed Matches</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <div className="divide-y">
                {completedMatches.map((match) => {
                  const playerA = getPlayer(match.playerAId);
                  const playerB = getPlayer(match.playerBId);
                  return (
                    <div key={match.id} className="flex items-center justify-between p-4" data-testid={`row-match-${match.id}`}>
                      <div className={cn("flex-1 text-right font-medium", match.winnerId === match.playerAId && "text-primary font-bold")}>
                        {playerA?.name || "TBD"}
                      </div>
                      <div className="flex items-center gap-3 px-6">
                        <span className={cn("text-xl font-bold", (match.scoreA || 0) > (match.scoreB || 0) ? "text-primary" : "text-muted-foreground")}>
                          {match.scoreA || 0}
                        </span>
                        <span className="text-muted-foreground text-xs uppercase font-medium">-</span>
                        <span className={cn("text-xl font-bold", (match.scoreB || 0) > (match.scoreA || 0) ? "text-primary" : "text-muted-foreground")}>
                          {match.scoreB || 0}
                        </span>
                      </div>
                      <div className={cn("flex-1 text-left font-medium", match.winnerId === match.playerBId && "text-primary font-bold")}>
                        {playerB?.name || "TBD"}
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
