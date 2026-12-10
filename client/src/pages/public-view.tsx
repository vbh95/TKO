import { useParams } from "wouter";
import { useEffect, useState, useRef, useCallback } from "react";
import { usePublicTournament } from "@/hooks/use-tournaments";
import { queryClient } from "@/lib/queryClient";
import { api } from "@shared/routes";
import { Loader2, Trophy, Eye, Sun, Moon, Check, ChevronDown, Crosshair } from "lucide-react";
import { useTheme } from "@/hooks/use-theme";
import tkoLogoFull from "@assets/TKO_White-04_1771178906649.png";
import { useSocket } from "@/hooks/use-socket";
import { calcStandings } from "@/lib/standings";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import {
  formatKnockoutSlotLabel,
  getGroupToKnockoutPairings,
  isConsolationRound,
  isThirdFourthPlaceRound,
} from "@shared/third-fourth-place-bracket";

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
  lastLegResult?: { winnerName: string; checkout: number; checkoutDarts: number } | null;
}

function LegScoresContent({ legHistory, playerAName, playerBName }: { legHistory: any[]; playerAName: string; playerBName: string }) {
  const STARTING_SCORE = 501;
  return (
    <div className="space-y-3" data-testid="match-scores-content">
      {legHistory.map((leg: any, legIdx: number) => {
        const vA = (leg.visits || []).filter((v: any) => v.player === 'A');
        const vB = (leg.visits || []).filter((v: any) => v.player === 'B');
        const maxRounds = Math.max(vA.length, vB.length);
        const loser: 'A' | 'B' = leg.winner === 'A' ? 'B' : 'A';
        const loserVisits = loser === 'A' ? vA : vB;
        const loserRemaining = STARTING_SCORE - loserVisits.reduce((s: number, v: any) => s + v.score, 0);
        return (
          <div key={legIdx} className="rounded-lg border overflow-hidden" data-testid={`leg-scores-${legIdx}`}>
            <div className="text-center py-1.5 border-b bg-muted/30">
              <span className="font-bold text-xs">Leg {legIdx + 1}</span>
            </div>
            <div className="grid grid-cols-3 gap-0 text-xs">
              <div className="text-right font-semibold text-muted-foreground py-1 px-2 border-b truncate">{playerAName}</div>
              <div className="text-center font-semibold text-muted-foreground py-1 border-b">#</div>
              <div className="text-left font-semibold text-muted-foreground py-1 px-2 border-b truncate">{playerBName}</div>
              {Array.from({ length: maxRounds }, (_, roundIdx) => {
                const scoreA = vA[roundIdx]?.score;
                const scoreB = vB[roundIdx]?.score;
                const isCheckoutA = leg.winner === 'A' && roundIdx === vA.length - 1 && scoreA !== undefined;
                const isCheckoutB = leg.winner === 'B' && roundIdx === vB.length - 1 && scoreB !== undefined;
                return (
                  <div key={roundIdx} className="contents" data-testid={`score-row-${legIdx}-${roundIdx}`}>
                    <div className={cn(
                      "text-right tabular-nums py-0.5 px-2",
                      isCheckoutA ? "bg-green-500 text-white dark:text-black font-bold" : ""
                    )}>
                      {scoreA !== undefined ? scoreA : ''}
                    </div>
                    <div className="text-center text-muted-foreground tabular-nums py-0.5">
                      {roundIdx + 1}
                    </div>
                    <div className={cn(
                      "text-left tabular-nums py-0.5 px-2",
                      isCheckoutB ? "bg-green-500 text-white dark:text-black font-bold" : ""
                    )}>
                      {scoreB !== undefined ? scoreB : ''}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="grid grid-cols-3 gap-0 text-xs border-t">
              <div className="text-right py-1 px-2">
                {loser === 'A' && (
                  <span className="inline-block bg-red-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded" data-testid={`remaining-${legIdx}`}>
                    {loserRemaining}
                  </span>
                )}
              </div>
              <div />
              <div className="text-left py-1 px-2">
                {loser === 'B' && (
                  <span className="inline-block bg-red-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded" data-testid={`remaining-${legIdx}`}>
                    {loserRemaining}
                  </span>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function CompletedMatchRow({ match, playerA, playerB, shareToken, scorerName, placeholderA, placeholderB }: {
  match: any;
  playerA: any;
  playerB: any;
  shareToken: string;
  scorerName?: string | null;
  placeholderA?: string;
  placeholderB?: string;
}) {
  const [statsOpen, setStatsOpen] = useState(false);
  const [scoresOpen, setScoresOpen] = useState(false);
  const [notes, setNotes] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const fetchPromiseRef = useRef<Promise<void> | null>(null);
  const isCompleted = match.status === 'COMPLETED';
  const isBye = isCompleted && (
    Boolean(playerA?.isBye || playerB?.isBye) ||
    (match.stage === 'KNOCKOUT' && Boolean(match.playerAId) !== Boolean(match.playerBId))
  );

  const fetchNotes = async () => {
    if (notes) return;
    if (fetchPromiseRef.current) return fetchPromiseRef.current;
    const promise = (async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/public/t/${shareToken}/match/${match.id}/notes`);
        if (res.ok) {
          setNotes(await res.json());
        }
      } catch { }
      setLoading(false);
    })();
    fetchPromiseRef.current = promise;
    return promise;
  };

  useEffect(() => { if (isCompleted && !isBye) fetchNotes(); }, []);

  const handleStatsClick = async () => {
    if (!isCompleted) return;
    const willOpen = !statsOpen;
    setStatsOpen(willOpen);
    if (willOpen) await fetchNotes();
  };

  const handleScoresClick = async () => {
    if (!isCompleted) return;
    const willOpen = !scoresOpen;
    setScoresOpen(willOpen);
    if (willOpen) await fetchNotes();
  };

  const threeDartAvgA = notes?.totalVisitsA > 0 ? (notes.totalScoredA / notes.totalVisitsA).toFixed(1) : '-';
  const threeDartAvgB = notes?.totalVisitsB > 0 ? (notes.totalScoredB / notes.totalVisitsB).toFixed(1) : '-';
  const firstNineAvgA = notes?.first9DartsA > 0 ? ((notes.first9PointsA / notes.first9DartsA) * 3).toFixed(1) : '-';
  const firstNineAvgB = notes?.first9DartsB > 0 ? ((notes.first9PointsB / notes.first9DartsB) * 3).toFixed(1) : '-';

  const statRows = notes ? [
    { label: '3-Dart Avg', valA: threeDartAvgA, valB: threeDartAvgB },
    { label: 'First 9 Avg', valA: firstNineAvgA, valB: firstNineAvgB },
    { label: 'Highest Finish', valA: notes.highestFinishA || '-', valB: notes.highestFinishB || '-' },
    { label: 'Highest Visit', valA: notes.highestVisitA || '-', valB: notes.highestVisitB || '-' },
    { label: '180s', valA: notes.ton80sA ?? '-', valB: notes.ton80sB ?? '-' },
    { label: '140+', valA: notes.ton40sA ?? '-', valB: notes.ton40sB ?? '-' },
    { label: '100+', valA: notes.tonsA ?? '-', valB: notes.tonsB ?? '-' },
    { label: 'Darts Thrown', valA: notes.totalVisitsA != null ? notes.totalVisitsA * 3 : '-', valB: notes.totalVisitsB != null ? notes.totalVisitsB * 3 : '-' },
    ...((notes.checkoutDartsUsedA != null || notes.checkoutDartsUsedB != null)
      ? [{ label: 'Checkout Darts Used', valA: notes.checkoutDartsUsedA ?? '-', valB: notes.checkoutDartsUsedB ?? '-' }]
      : []),
  ] : [];

  const hasLegHistory = notes && Array.isArray(notes.legHistory) && notes.legHistory.length > 0;

  return (
    <div data-testid={`match-row-${match.id}`}>
      <div
        className="flex items-center justify-between p-4"
        data-testid={`button-match-stats-${match.id}`}
      >
        <div className="flex-1 text-right font-medium">
          <span className={cn(
            match.winnerId === match.playerAId && match.playerAId ? "text-green-600 dark:text-green-400 font-bold" : "text-foreground",
            !playerA && "text-muted-foreground/60 font-normal"
          )}>
            {playerA?.name || (isBye ? "Bye" : (placeholderA || "TBD"))}
          </span>
        </div>

        <div className="flex items-center gap-3 px-6">
          <span className={cn(
            "text-xl font-bold",
            match.scoreA! > match.scoreB! && match.playerAId ? "text-primary" : "text-muted-foreground"
          )}>
            {match.scoreA || 0}
          </span>
          <span className="text-muted-foreground text-xs uppercase font-medium">vs</span>
          <span className={cn(
            "text-xl font-bold",
            match.scoreB! > match.scoreA! && match.playerBId ? "text-primary" : "text-muted-foreground"
          )}>
            {match.scoreB || 0}
          </span>
        </div>

        <div className="flex-1 text-left font-medium">
          <span className={cn(
            match.winnerId === match.playerBId && match.playerBId ? "text-green-600 dark:text-green-400 font-bold" : "text-foreground",
            !playerB && "text-muted-foreground/60 font-normal"
          )}>
            {playerB?.name || (isBye ? "Bye" : (placeholderB || "TBD"))}
          </span>
        </div>
      </div>

      {isCompleted && !isBye && (
        <div className="flex items-center justify-center gap-3 pb-3">
          <button
            onClick={handleStatsClick}
            className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
            data-testid={`button-match-stats-toggle-${match.id}`}
          >
            Stats
            <ChevronDown className={cn("w-3.5 h-3.5 transition-transform", statsOpen && "rotate-180")} />
          </button>
          {hasLegHistory && (
            <button
              onClick={handleScoresClick}
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
              data-testid={`button-match-scores-toggle-${match.id}`}
            >
              Match Scores
              <ChevronDown className={cn("w-3.5 h-3.5 transition-transform", scoresOpen && "rotate-180")} />
            </button>
          )}
        </div>
      )}

      {scorerName && (
        <div className="px-4 pb-1 text-[11px] text-muted-foreground text-center" data-testid={`public-match-scorer-${match.id}`}>
          Scorer: {scorerName}
        </div>
      )}

      {statsOpen && isCompleted && (
        <div className="border-t bg-muted/20 px-4 py-3">
          {loading && (
            <div className="flex items-center justify-center py-4">
              <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
            </div>
          )}
          {!loading && notes && statRows.length > 0 && (
            <div className="max-w-md mx-auto">
              <div className="grid grid-cols-3 gap-1 text-sm">
                <div className="text-right font-bold text-xs text-muted-foreground pb-1">{playerA?.name}</div>
                <div className="text-center font-bold text-xs text-muted-foreground pb-1">Match Stats</div>
                <div className="text-left font-bold text-xs text-muted-foreground pb-1">{playerB?.name}</div>
                {statRows.map(({ label, valA, valB }) => {
                  const aNum = parseFloat(String(valA));
                  const bNum = parseFloat(String(valB));
                  const aWins = !isNaN(aNum) && !isNaN(bNum) && aNum > bNum;
                  const bWins = !isNaN(aNum) && !isNaN(bNum) && bNum > aNum;
                  return (
                    <div key={label} className="contents">
                      <div className={cn("text-right tabular-nums py-0.5", aWins && "text-green-600 dark:text-green-400 font-semibold")}>{valA}</div>
                      <div className="text-center text-muted-foreground text-xs py-0.5">{label}</div>
                      <div className={cn("text-left tabular-nums py-0.5", bWins && "text-green-600 dark:text-green-400 font-semibold")}>{valB}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {!loading && !notes && (
            <p className="text-sm text-muted-foreground text-center py-2">No detailed stats available for this match</p>
          )}
        </div>
      )}

      {scoresOpen && isCompleted && (
        <div className="border-t bg-muted/20 px-4 py-3">
          {loading && (
            <div className="flex items-center justify-center py-4">
              <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
            </div>
          )}
          {!loading && hasLegHistory && (
            <div className="max-w-md mx-auto">
              <LegScoresContent legHistory={notes.legHistory} playerAName={playerA?.name || 'Player A'} playerBName={playerB?.name || 'Player B'} />
            </div>
          )}
          {!loading && !hasLegHistory && (
            <p className="text-sm text-muted-foreground text-center py-2">No score breakdown available</p>
          )}
        </div>
      )}
    </div>
  );
}

function KnockoutMatchCard({ match, playerA, playerB, label, isCompleted, shareToken, hideScorer, placeholderA, placeholderB }: {
  match: any;
  playerA: any;
  playerB: any;
  label: string;
  isCompleted: boolean;
  shareToken: string;
  hideScorer?: boolean;
  placeholderA?: string;
  placeholderB?: string;
}) {
  const [statsOpen, setStatsOpen] = useState(false);
  const [scoresOpen, setScoresOpen] = useState(false);
  const [notes, setNotes] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const fetchPromiseRef = useRef<Promise<void> | null>(null);

  const fetchNotes = async () => {
    if (notes) return;
    if (fetchPromiseRef.current) return fetchPromiseRef.current;
    const promise = (async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/public/t/${shareToken}/match/${match.id}/notes`);
        if (res.ok) setNotes(await res.json());
      } catch { }
      setLoading(false);
    })();
    fetchPromiseRef.current = promise;
    return promise;
  };

  useEffect(() => { if (isCompleted) fetchNotes(); }, []);

  const handleStatsClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!isCompleted) return;
    const willOpen = !statsOpen;
    setStatsOpen(willOpen);
    if (willOpen) await fetchNotes();
  };

  const handleScoresClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!isCompleted) return;
    const willOpen = !scoresOpen;
    setScoresOpen(willOpen);
    if (willOpen) await fetchNotes();
  };

  const threeDartAvgA = notes?.totalVisitsA > 0 ? (notes.totalScoredA / notes.totalVisitsA).toFixed(1) : '-';
  const threeDartAvgB = notes?.totalVisitsB > 0 ? (notes.totalScoredB / notes.totalVisitsB).toFixed(1) : '-';
  const firstNineAvgA = notes?.first9DartsA > 0 ? ((notes.first9PointsA / notes.first9DartsA) * 3).toFixed(1) : '-';
  const firstNineAvgB = notes?.first9DartsB > 0 ? ((notes.first9PointsB / notes.first9DartsB) * 3).toFixed(1) : '-';
  const statRows = notes ? [
    { label: '3-Dart Avg', valA: threeDartAvgA, valB: threeDartAvgB },
    { label: 'First 9 Avg', valA: firstNineAvgA, valB: firstNineAvgB },
    { label: 'Highest Finish', valA: notes.highestFinishA || '-', valB: notes.highestFinishB || '-' },
    { label: 'Highest Visit', valA: notes.highestVisitA || '-', valB: notes.highestVisitB || '-' },
    { label: '180s', valA: notes.ton80sA ?? '-', valB: notes.ton80sB ?? '-' },
    { label: '140+', valA: notes.ton40sA ?? '-', valB: notes.ton40sB ?? '-' },
    { label: '100+', valA: notes.tonsA ?? '-', valB: notes.tonsB ?? '-' },
    { label: 'Darts Thrown', valA: notes.totalVisitsA != null ? notes.totalVisitsA * 3 : '-', valB: notes.totalVisitsB != null ? notes.totalVisitsB * 3 : '-' },
    ...((notes.checkoutDartsUsedA != null || notes.checkoutDartsUsedB != null)
      ? [{ label: 'Checkout Darts Used', valA: notes.checkoutDartsUsedA ?? '-', valB: notes.checkoutDartsUsedB ?? '-' }]
      : []),
  ] : [];

  const hasLegHistory = notes && Array.isArray(notes.legHistory) && notes.legHistory.length > 0;

  return (
    <Card
      className={cn(
        "overflow-hidden flex flex-col h-full",
        isCompleted ? "border border-muted-foreground/20" : "border-2 border-dashed border-primary/40"
      )}
      data-testid={`knockout-match-${match.id}`}
    >
      <CardHeader className={cn("border-b py-2.5 px-4", isCompleted ? "bg-muted/30" : "bg-primary/5")}>
        <CardTitle className="text-sm flex items-center gap-2">
          {isCompleted ? (
            <Check className="w-4 h-4 text-green-500" />
          ) : (
            <span className="w-2.5 h-2.5 bg-amber-500 rounded-full" />
          )}
          {label}
          {!isCompleted && (
            <span className="text-xs text-muted-foreground ml-auto">Next Up</span>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="py-4 px-4 flex-1 flex flex-col">
        {isCompleted ? (
          <div className="flex items-center justify-between text-center">
            <div className="flex-1">
              <p className={cn(
                "text-lg font-bold",
                match.winnerId === match.playerAId && match.playerAId ? "text-green-600 dark:text-green-400" : "text-foreground",
                !playerA && "text-muted-foreground/60 font-normal"
              )}>
                {playerA?.name || placeholderA || "TBD"}
              </p>
            </div>
            <div className="flex items-center gap-3 px-3">
              <span className={cn("text-2xl font-bold tabular-nums", match.winnerId === match.playerAId && match.playerAId ? "text-green-600 dark:text-green-400" : "text-muted-foreground")}>{match.scoreA || 0}</span>
              <span className="text-muted-foreground text-xs uppercase font-medium">vs</span>
              <span className={cn("text-2xl font-bold tabular-nums", match.winnerId === match.playerBId && match.playerBId ? "text-green-600 dark:text-green-400" : "text-muted-foreground")}>{match.scoreB || 0}</span>
            </div>
            <div className="flex-1">
              <p className={cn(
                "text-lg font-bold",
                match.winnerId === match.playerBId && match.playerBId ? "text-green-600 dark:text-green-400" : "text-foreground",
                !playerB && "text-muted-foreground/60 font-normal"
              )}>
                {playerB?.name || placeholderB || "TBD"}
              </p>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center text-center">
            <div className="text-xl font-bold flex items-center justify-center">
              <span className={cn(!playerA && "text-muted-foreground/60 font-normal")}>{playerA?.name || placeholderA || "TBD"}</span>
              <span className="text-muted-foreground text-sm uppercase font-medium tracking-wider mx-3">vs</span>
              <span className={cn(!playerB && "text-muted-foreground/60 font-normal")}>{playerB?.name || placeholderB || "TBD"}</span>
            </div>
          </div>
        )}
        {isCompleted && (
          <div className="flex items-center justify-center gap-3 mt-2 mb-1">
            <button
              onClick={handleStatsClick}
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
              data-testid={`button-knockout-stats-${match.id}`}
            >
              Stats
              <ChevronDown className={cn("w-3.5 h-3.5 transition-transform", statsOpen && "rotate-180")} />
            </button>
            {hasLegHistory && (
              <button
                onClick={handleScoresClick}
                className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                data-testid={`button-knockout-scores-${match.id}`}
              >
                Match Scores
                <ChevronDown className={cn("w-3.5 h-3.5 transition-transform", scoresOpen && "rotate-180")} />
              </button>
            )}
          </div>
        )}
        {match.scorerName && !hideScorer && (
          <div className="pt-2 text-[11px] text-muted-foreground text-center" data-testid={`knockout-scorer-${match.id}`}>
            Scorer: {match.scorerName}
          </div>
        )}
      </CardContent>
      {statsOpen && isCompleted && (
        <div className="border-t bg-muted/20 px-4 py-3">
          {loading && (
            <div className="flex items-center justify-center py-4">
              <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
            </div>
          )}
          {!loading && notes && statRows.length > 0 && (
            <div className="max-w-sm mx-auto">
              <div className="grid grid-cols-3 gap-1 text-sm">
                <div className="text-right font-bold text-xs text-muted-foreground pb-1">{playerA?.name}</div>
                <div className="text-center font-bold text-xs text-muted-foreground pb-1">Match Stats</div>
                <div className="text-left font-bold text-xs text-muted-foreground pb-1">{playerB?.name}</div>
                {statRows.map(({ label: sl, valA, valB }) => {
                  const aNum = parseFloat(String(valA));
                  const bNum = parseFloat(String(valB));
                  const aWins = !isNaN(aNum) && !isNaN(bNum) && aNum > bNum;
                  const bWins = !isNaN(aNum) && !isNaN(bNum) && bNum > aNum;
                  return (
                    <div key={sl} className="contents">
                      <div className={cn("text-right tabular-nums py-0.5", aWins && "text-green-600 dark:text-green-400 font-semibold")}>{valA}</div>
                      <div className="text-center text-muted-foreground text-xs py-0.5">{sl}</div>
                      <div className={cn("text-left tabular-nums py-0.5", bWins && "text-green-600 dark:text-green-400 font-semibold")}>{valB}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {!loading && !notes && (
            <p className="text-sm text-muted-foreground text-center py-2">No detailed stats available for this match</p>
          )}
        </div>
      )}
      {scoresOpen && isCompleted && (
        <div className="border-t bg-muted/20 px-4 py-3">
          {loading && (
            <div className="flex items-center justify-center py-4">
              <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
            </div>
          )}
          {!loading && hasLegHistory && (
            <div className="max-w-sm mx-auto">
              <LegScoresContent legHistory={notes.legHistory} playerAName={playerA?.name || 'Player A'} playerBName={playerB?.name || 'Player B'} />
            </div>
          )}
          {!loading && !hasLegHistory && (
            <p className="text-sm text-muted-foreground text-center py-2">No score breakdown available</p>
          )}
        </div>
      )}
    </Card>
  );
}

function LiveMatchCard({ match, ls, playerA, playerB, headerLabel, hideScorer }: {
  match: any;
  ls: LiveScoring | undefined;
  playerA: any;
  playerB: any;
  headerLabel: React.ReactNode;
  hideScorer?: boolean;
}) {
  return (
    <Card className="border-2 border-primary shadow-xl overflow-hidden" data-testid={`live-match-${match.id}`}>
      <CardHeader className="bg-primary/10 border-b py-2.5 px-4">
        <CardTitle className="text-sm flex items-center gap-2">
          <span className="w-2.5 h-2.5 bg-green-500 rounded-full animate-pulse" />
          {headerLabel}
          {ls && (
            <span className="text-xs text-muted-foreground ml-auto">
              Leg {(ls.legsWonA + ls.legsWonB + 1)} / Best of {ls.bestOf}
            </span>
          )}
        </CardTitle>
        {ls && (
          <div className="flex items-center justify-between mt-2">
            <span className={cn(
              "truncate max-w-[38%] text-xl font-black",
              !(ls.playerAName || playerA?.name) && "text-muted-foreground/60 font-normal"
            )}>
              {ls.playerAName || playerA?.name || 'TBD'}
            </span>
            <span className="text-primary font-black font-mono shrink-0 px-3 text-2xl tabular-nums">{ls.legsWonA} — {ls.legsWonB}</span>
            <span className={cn(
              "truncate max-w-[38%] text-right text-xl font-black",
              !(ls.playerBName || playerB?.name) && "text-muted-foreground/60 font-normal"
            )}>
              {ls.playerBName || playerB?.name || 'TBD'}
            </span>
          </div>
        )}
      </CardHeader>
      <CardContent className="pt-3 pb-4 px-4">
        {ls ? (
          <div>
            {ls.lastLegResult && (
              <div className="mb-3 rounded-lg bg-primary/10 border border-primary/30 px-3 py-2 text-center">
                <p className="text-xs font-bold uppercase tracking-wider text-primary mb-0.5">Leg Won</p>
                <p className="text-sm font-black truncate">{ls.lastLegResult.winnerName}</p>
                {ls.lastLegResult.checkout > 0 && (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    CO {ls.lastLegResult.checkout} &middot; {ls.lastLegResult.checkoutDarts} dart{ls.lastLegResult.checkoutDarts !== 1 ? 's' : ''}
                  </p>
                )}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <div
                className={cn(
                  "rounded-lg p-3 transition-all",
                  ls.currentThrower === 'A'
                    ? "bg-red-600/15 ring-2 ring-red-500/50"
                    : "bg-green-600/15 ring-2 ring-green-500/50"
                )}
                data-testid="live-panel-a"
              >
                <div className="h-3.5 mb-0.5">
                  {ls.currentThrower === 'A' && (
                    <div className="flex items-center gap-1">
                      <Crosshair className="w-3 h-3 text-red-500" />
                      <span className="text-[9px] font-bold uppercase tracking-wider text-red-500">Throwing</span>
                    </div>
                  )}
                </div>
                <p className="text-xs font-bold truncate">{ls.playerAName}</p>
                <p className="text-4xl font-bold tabular-nums leading-none mt-1" data-testid="live-remaining-a">{ls.remainingA}</p>
                <div className="mt-2 space-y-0.5 text-[11px] text-muted-foreground">
                  <div className="flex justify-between">
                    <span>Avg</span>
                    <span className="font-medium tabular-nums text-foreground">{ls.avgA}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Last</span>
                    <span className="font-medium tabular-nums text-foreground">{ls.lastScoreA !== null ? ls.lastScoreA : '-'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Darts</span>
                    <span className="font-medium tabular-nums text-foreground">{ls.dartsA}</span>
                  </div>
                </div>
              </div>
              <div
                className={cn(
                  "rounded-lg p-3 transition-all",
                  ls.currentThrower === 'B'
                    ? "bg-red-600/15 ring-2 ring-red-500/50"
                    : "bg-green-600/15 ring-2 ring-green-500/50"
                )}
                data-testid="live-panel-b"
              >
                <div className="h-3.5 mb-0.5">
                  {ls.currentThrower === 'B' && (
                    <div className="flex items-center gap-1">
                      <Crosshair className="w-3 h-3 text-red-500" />
                      <span className="text-[9px] font-bold uppercase tracking-wider text-red-500">Throwing</span>
                    </div>
                  )}
                </div>
                <p className="text-xs font-bold truncate">{ls.playerBName}</p>
                <p className="text-4xl font-bold tabular-nums leading-none mt-1" data-testid="live-remaining-b">{ls.remainingB}</p>
                <div className="mt-2 space-y-0.5 text-[11px] text-muted-foreground">
                  <div className="flex justify-between">
                    <span>Avg</span>
                    <span className="font-medium tabular-nums text-foreground">{ls.avgB}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Last</span>
                    <span className="font-medium tabular-nums text-foreground">{ls.lastScoreB !== null ? ls.lastScoreB : '-'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Darts</span>
                    <span className="font-medium tabular-nums text-foreground">{ls.dartsB}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center min-h-[100px] gap-3 py-2">
            <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-green-600 dark:text-green-400">
              <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse" />
              Match About to Start
            </span>
            <div className="text-xl font-black flex items-center gap-3">
              <span className={cn(!(playerA?.name) && "text-muted-foreground/60 font-normal")}>{playerA?.name || "TBD"}</span>
              <span className="text-muted-foreground text-sm font-medium">vs</span>
              <span className={cn(!(playerB?.name) && "text-muted-foreground/60 font-normal")}>{playerB?.name || "TBD"}</span>
            </div>
          </div>
        )}
        {match.scorerName && !hideScorer && (
          <p className="mt-2 text-[11px] text-muted-foreground text-center" data-testid={`public-live-scorer-${match.id}`}>
            Scorer: {match.scorerName}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

export default function PublicView() {
  const { shareToken } = useParams();
  const { data, isLoading, error, refetch } = usePublicTournament(shareToken || "");
  const { socket, joinPublic, on } = useSocket();
  const [liveScorings, setLiveScorings] = useState<Map<number, LiveScoring>>(new Map());
  const [activeCompetition, setActiveCompetition] = useState<'main' | '3rd-place' | 'all-live'>('main');
  const matchesRef = useRef(data?.matches);
  matchesRef.current = data?.matches;

  useEffect(() => {
    if (!shareToken) return;
    joinPublic(shareToken);
    const handleReconnect = () => {
      joinPublic(shareToken);
      refetch();
    };
    socket.on("connect", handleReconnect);
    return () => { socket.off("connect", handleReconnect); };
  }, [shareToken, joinPublic, socket, refetch]);

  useEffect(() => {
    const cleanup1 = on("match:updated", (updatedMatch: any) => {
      if (updatedMatch?.id) {
        queryClient.setQueryData(
          [api.public.get.path, shareToken],
          (old: any) => {
            if (!old) return old;
            return {
              ...old,
              matches: (old.matches ?? []).map((m: any) =>
                m.id === updatedMatch.id ? { ...m, ...updatedMatch } : m
              ),
            };
          }
        );
      }
      refetch();
    });
    const cleanup2 = on("tournament:updated", () => refetch());
    const cleanup3 = on("leg:scoring", (incoming: LiveScoring) => {
      setLiveScorings(prev => {
        const next = new Map(prev);
        next.set(incoming.matchId, incoming);
        return next;
      });
    });
    return () => { cleanup1(); cleanup2(); cleanup3(); };
  }, [on, refetch, shareToken]);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-10 h-10 animate-spin text-primary" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center text-center p-4">
        <h1 className="text-2xl font-bold">Tournament Not Found</h1>
        <p className="text-muted-foreground mt-2">This link is no longer valid. Ask the organiser for an updated link.</p>
      </div>
    );
  }

  const { tournament, players, matches, groups, playerWinningLegDarts = {}, playerRecordedWinningLegs = {}, tournamentsAttended = {} } = data as any;
  const realPlayersCount = (players as any[]).filter((p: any) => !p.isBye).length;

  const ptsWin = (tournament.settings as any)?.pointsForWin ?? 2;
  const ptsLoss = (tournament.settings as any)?.pointsForLoss ?? 0;

  const augmentedPlayers = (players as any[]).map((p: any) => ({
    ...p,
    winningLegDarts: (playerWinningLegDarts as Record<number, number>)[p.id] ?? null,
    recordedWinningLegs: (playerRecordedWinningLegs as Record<number, number>)[p.id] ?? null,
    tournamentsAttended: (tournamentsAttended as Record<string, number>)[p.name?.replace(/\s+/g, ' ').toLowerCase().trim()] ?? 0,
  }));

  const computeStandings = (playerList: any[], matchList: typeof matches) => {
    return calcStandings(playerList, matchList, ptsWin, ptsLoss);
  };

  const groupStandings = (groups as any[]).length > 0
    ? (groups as any[]).map((group: any) => {
        const groupMatches = (matches as any[]).filter((m: any) => m.groupId === group.id);
        const groupPlayerIds = new Set<number>();
        groupMatches.forEach((m: any) => {
          if (m.playerAId) groupPlayerIds.add(m.playerAId);
          if (m.playerBId) groupPlayerIds.add(m.playerBId);
        });
        const groupPlayers = augmentedPlayers.filter((p: any) => groupPlayerIds.has(p.id));
        return { group, standings: computeStandings(groupPlayers, groupMatches) };
      })
    : [{ group: null, standings: computeStandings(augmentedPlayers, matches) }];

  const knockoutRoundOrder: Record<string, number> = {
    'QF': 1,
    'Quarter Final': 1,
    'Quarter Finals': 1,
    'Quarter-Final': 1,
    'SF': 2,
    'Semi Final': 2,
    'Semi Finals': 2,
    'Semi-Final': 2,
    'F': 3,
    'Bronze Medal Match': 3,
    'Final': 4,
    'GF': 5,
    'Grand Final': 5,
  };

  const roundDisplayNames: Record<string, string> = {
    QF: 'Quarter-Final',
    SF: 'Semi-Final',
    BRONZE: 'Bronze Medal Match',
    F: 'Final',
    GF: 'Grand Final',
  };
  const tpRoundDisplayNames: Record<string, string> = {
    T34_R16: 'Round of 16',
    TP_QF: 'Quarter-Final',
    T34_QF: 'Quarter-Final',
    TP_SF: 'Semi-Final',
    T34_SF: 'Semi-Final',
    TP_F: 'Final',
    T34_F: 'Final',
  };
  const tpRoundSortOrder: Record<string, number> = { 'Round of 16': 0, 'Quarter-Final': 1, 'Semi-Final': 2, 'Final': 3 };

  const buildMainMatchesByRound = () => {
    const acc: Record<string, typeof matches> = {};
    for (const match of matches) {
      if (isConsolationRound(match.roundKey)) continue;
      const rawKey = match.groupId ? (groups.find(g => g.id === match.groupId)?.name || 'Group') : (match.roundKey || 'Other');
      const key = roundDisplayNames[rawKey] || rawKey;
      if (!acc[key]) acc[key] = [];
      acc[key].push(match);
    }
    return acc;
  };

  const buildTpMatchesByRound = () => {
    const acc: Record<string, typeof matches> = {};
    for (const match of matches) {
      if (!isConsolationRound(match.roundKey)) continue;
      const key = tpRoundDisplayNames[match.roundKey] || match.roundKey;
      if (!acc[key]) acc[key] = [];
      acc[key].push(match);
    }
    return acc;
  };

  const mainMatchesByRound = buildMainMatchesByRound();
  const tpMatchesByRound = buildTpMatchesByRound();

  const sortMainRoundEntries = (entries: [string, typeof matches][]) =>
    entries.sort(([a, aMatches], [b, bMatches]) => {
      const aIsGroup = groups.some(g => g.name === a);
      const bIsGroup = groups.some(g => g.name === b);
      const aAllCompleted = aMatches.every(m => m.status === 'COMPLETED');
      const bAllCompleted = bMatches.every(m => m.status === 'COMPLETED');
      if (aIsGroup && bIsGroup) {
        if (aAllCompleted && !bAllCompleted) return 1;
        if (!aAllCompleted && bAllCompleted) return -1;
        return a.localeCompare(b);
      }
      if (!aIsGroup && !bIsGroup) {
        const aOrder = knockoutRoundOrder[a] ?? 0;
        const bOrder = knockoutRoundOrder[b] ?? 0;
        if (aAllCompleted && bAllCompleted) return bOrder - aOrder;
        if (aAllCompleted && !bAllCompleted) return 1;
        if (!aAllCompleted && bAllCompleted) return -1;
        return aOrder - bOrder;
      }
      if (aIsGroup && aAllCompleted) return 1;
      if (bIsGroup && bAllCompleted) return -1;
      if (aIsGroup) return -1;
      return 1;
    });

  const sortTpRoundEntries = (entries: [string, typeof matches][]) =>
    entries.sort(([a, aMatches], [b, bMatches]) => {
      const aAllCompleted = aMatches.every(m => m.status === 'COMPLETED');
      const bAllCompleted = bMatches.every(m => m.status === 'COMPLETED');
      if (aAllCompleted && !bAllCompleted) return 1;
      if (!aAllCompleted && bAllCompleted) return -1;
      return (tpRoundSortOrder[a] ?? 0) - (tpRoundSortOrder[b] ?? 0);
    });

  const sortedMainRoundEntries = sortMainRoundEntries(Object.entries(mainMatchesByRound));
  const sortedTpRoundEntries = sortTpRoundEntries(Object.entries(tpMatchesByRound));

  const sortedRoundEntries = activeCompetition === '3rd-place' ? sortedTpRoundEntries : sortedMainRoundEntries;

  for (const [, roundMatches] of sortedRoundEntries) {
    roundMatches.sort((a, b) => {
      const aCompleted = a.status === 'COMPLETED' ? 1 : 0;
      const bCompleted = b.status === 'COMPLETED' ? 1 : 0;
      if (aCompleted !== bCompleted) return aCompleted - bCompleted;
      if (aCompleted && bCompleted) return (b.order || 0) - (a.order || 0);
      return (a.order || 0) - (b.order || 0);
    });
  }

  const getPlayer = (id: number | null) => players.find(p => p.id === id) || null;

  const { theme, toggleTheme } = useTheme();

  const groupStageMatches = matches.filter(m => m.stage === 'GROUP');
  const knockoutStageMatches = matches.filter(m => m.stage !== 'GROUP');
  const groupsFinished = groupStageMatches.length > 0 && groupStageMatches.every(m => m.status === 'COMPLETED');

  const liveMatches = matches
    .filter(m => m.status === 'IN_PROGRESS')
    .sort((a, b) => {
      const groupA = a.groupId ? (groups.find(g => g.id === a.groupId)?.name || '') : '';
      const groupB = b.groupId ? (groups.find(g => g.id === b.groupId)?.name || '') : '';
      return groupA.localeCompare(groupB);
    });

  const getRoundDisplayName = (rk: string) => {
    const names: Record<string, string> = {
      QF: 'Quarter Final',
      SF: 'Semi Final',
      BRONZE: 'Bronze Medal Match',
      F: 'Final',
      GF: 'Grand Final',
    };
    return names[rk] || rk;
  };

  const groupSlots = groups.length > 0 && !groupsFinished
    ? groups
        .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
        .map(group => {
          const gMatches = matches
            .filter(m => m.groupId === group.id)
            .sort((a, b) => (a.order || 0) - (b.order || 0));
          const allDone = gMatches.length > 0 && gMatches.every(m => m.status === 'COMPLETED');
          const liveMatch = gMatches.find(m => m.status === 'IN_PROGRESS');
          const nextPending = gMatches.find(m => m.status === 'PENDING' || m.status === 'NOT_STARTED');
          const currentMatch = liveMatch || nextPending || null;
          return { group, currentMatch, isLive: !!liveMatch, allDone };
        })
    : [];

    const hasThirdPlaceBracket = (tournament.settings as any)?.enableThirdPlaceBracket === true;
    const hasThirdAndFourthPlaceBracket = (tournament.settings as any)?.enableThirdAndFourthPlaceBracket === true;
    const hasConsolationBracket = hasThirdPlaceBracket || hasThirdAndFourthPlaceBracket;
    const consolationLabel = hasThirdAndFourthPlaceBracket
      ? '3rd & 4th Place Consolation Bracket'
      : '3rd Place Tournament';
    const mainKoMatches = knockoutStageMatches.filter(m => !isConsolationRound(m.roundKey));
    const tpKoMatches = knockoutStageMatches.filter(m => isConsolationRound(m.roundKey));

    type KnockoutCard = { match?: typeof matches[0]; isLive: boolean; label: string; allDone?: boolean };

    const buildKnockoutCards = (
      koMatches: typeof matches,
      orderMap: Record<string, number>,
      getDisplayName: (rk: string) => string
    ): KnockoutCard[] => {
      const cards: KnockoutCard[] = [];
      if (!groupsFinished || koMatches.length === 0) return cards;
      const rounds = Array.from(new Set(koMatches.map(m => m.roundKey))) as string[];
      rounds.sort((a, b) => (orderMap[a] || 0) - (orderMap[b] || 0));
      let currentRoundKey: string | null = null;
      for (const rk of rounds) {
        const roundMatches = koMatches.filter(m => m.roundKey === rk);
        if (!roundMatches.every(m => m.status === 'COMPLETED')) {
          currentRoundKey = rk;
          break;
        }
      }
      if (!currentRoundKey) currentRoundKey = rounds[rounds.length - 1];
      const currentRoundMatches = koMatches
        .filter(m => m.roundKey === currentRoundKey)
        .sort((a, b) => (a.order || 0) - (b.order || 0));
      currentRoundMatches.forEach((match, j) => {
        const roundName = getDisplayName(currentRoundKey!);
        cards.push({ match, isLive: match.status === 'IN_PROGRESS', label: `${roundName}${currentRoundMatches.length > 1 ? ` ${j + 1}` : ''}` });
      });
      return cards;
    };

    const koOrder: Record<string, number> = { R16: 0, QF: 1, SF: 2, BRONZE: 3, F: 4, GF: 5 };
    const tpKoOrder: Record<string, number> = { T34_R16: 0, TP_QF: 1, T34_QF: 1, TP_SF: 2, T34_SF: 2, TP_F: 3, T34_F: 3 };
    const tpRoundNames: Record<string, string> = {
      T34_R16: 'Round of 16',
      TP_QF: 'Quarter Final',
      T34_QF: 'Quarter Final',
      TP_SF: 'Semi Final',
      T34_SF: 'Semi Final',
      TP_F: 'Final',
      T34_F: 'Final',
    };

    const mainKnockoutCards = buildKnockoutCards(mainKoMatches, koOrder, getRoundDisplayName);
    const tpKnockoutCards = buildKnockoutCards(tpKoMatches, tpKoOrder, rk => tpRoundNames[rk] || rk);

    const knockoutRounds = Array.from(new Set(mainKoMatches.map(m => m.roundKey))) as string[];
    knockoutRounds.sort((a, b) => (koOrder[a] || 0) - (koOrder[b] || 0));

    const publicSlotLabels: Record<number, { a: string; b: string }> = (() => {
      const labels: Record<number, { a: string; b: string }> = {};
      const orderedGroups = [...groups].sort((a: any, b: any) => a.id - b.id);
      if (orderedGroups.length === 0) return labels;

      const tSettings = (tournament.settings as any) || {};
      const buildBracketLabels = (
        bracketMatches: any[],
        orderMap: Record<string, number>,
        roundNameFn: (rk: string) => string,
        isConsolation: boolean,
      ) => {
        const sorted = [...bracketMatches]
          .filter(m => m.roundKey !== 'BRONZE')
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        if (sorted.length === 0) return;
        const rKeys = Array.from(new Set(sorted.map(m => m.roundKey))) as string[];
        rKeys.sort((a, b) => (orderMap[a] || 0) - (orderMap[b] || 0));
        const firstRound = sorted.filter(m => m.roundKey === rKeys[0]);
        const refs: Record<number, string> = {};

        if (isConsolation && !isThirdFourthPlaceRound(rKeys[0])) {
          const fullCount = orderedGroups.length - firstRound.length;
          firstRound.forEach((m, idx) => {
            const isFull = idx < fullCount;
            const grpA = orderedGroups[isFull ? idx * 2 : fullCount + idx];
            const grpB = isFull ? orderedGroups[idx * 2 + 1] : undefined;
            labels[m.id] = {
              a: grpA ? `3rd ${grpA.name}` : 'TBD',
              b: grpB ? `3rd ${grpB.name}` : 'Bye',
            };
            refs[m.id] = `${roundNameFn(rKeys[0])} ${idx + 1}`;
          });
        } else {
          const pairings = getGroupToKnockoutPairings(
            orderedGroups.length,
            firstRound.length,
            tSettings,
          );
          firstRound.forEach((m, idx) => {
            const pairing = pairings[idx];
            labels[m.id] = pairing
              ? {
                  a: formatKnockoutSlotLabel(orderedGroups[pairing.aGroupIdx]?.name, pairing.aPos, isConsolation),
                  b: pairing.bGroupIdx < 0
                    ? 'Bye'
                    : formatKnockoutSlotLabel(orderedGroups[pairing.bGroupIdx]?.name, pairing.bPos, isConsolation),
                }
              : { a: 'TBD', b: 'TBD' };
            refs[m.id] = `${roundNameFn(rKeys[0])} ${idx + 1}`;
          });
        }

        for (let r = 1; r < rKeys.length; r++) {
          const prev = sorted.filter(m => m.roundKey === rKeys[r - 1]);
          const curr = sorted.filter(m => m.roundKey === rKeys[r]);
          curr.forEach((m, idx) => {
            const p1 = prev[idx * 2];
            const p2 = prev[idx * 2 + 1];
            labels[m.id] = {
              a: p1 ? `Winner of ${refs[p1.id]}` : 'TBD',
              b: p2 ? `Winner of ${refs[p2.id]}` : 'TBD',
            };
            refs[m.id] = (rKeys[r] === 'F' || rKeys[r] === 'TP_F' || rKeys[r] === 'T34_F')
              ? (isConsolation ? 'Consolation Final' : 'Final')
              : `${roundNameFn(rKeys[r])} ${idx + 1}`;
          });
        }
      };

      buildBracketLabels(mainKoMatches, koOrder, getRoundDisplayName, false);
      buildBracketLabels(tpKoMatches, tpKoOrder, rk => tpRoundNames[rk] || rk, true);
      const bronze = mainKoMatches.find(m => m.roundKey === 'BRONZE');
      if (bronze) {
        labels[bronze.id] = { a: 'Loser of Semi Final 1', b: 'Loser of Semi Final 2' };
      }
      return labels;
    })();

  const hasGroupMatches = groupStageMatches.length > 0;
  const showGroupSlots = hasGroupMatches && !groupsFinished && groupSlots.length > 0;
  const showKnockoutSection = groupsFinished && (mainKnockoutCards.length > 0 || tpKnockoutCards.length > 0);
  const showTpTab = hasConsolationBracket;

  return (
    <div className="min-h-screen bg-background">
      {/* Public Header */}
      <div className="bg-primary text-primary-foreground py-6 px-4 shadow-lg">
        <div className="container max-w-6xl mx-auto flex items-center justify-between">
          <div className="shrink-0">
            <img src={tkoLogoFull} alt="TKO" className="h-12 md:h-14" data-testid="img-tko-logo" />
            <p className="text-primary-foreground/70 text-xs mt-1 tracking-wide whitespace-nowrap">The Ultimate Tournament Generator</p>
          </div>
          <button
            onClick={toggleTheme}
            className="p-2 rounded-lg hover:bg-white/10 transition-colors"
            data-testid="button-toggle-theme-public"
          >
            {theme === "light" ? <Moon className="w-5 h-5" /> : <Sun className="w-5 h-5" />}
          </button>
        </div>
      </div>

      <div className="container max-w-6xl mx-auto px-4 pb-12">
        <div className="flex flex-wrap items-center gap-3 py-4 border-b">
          <h1 className="text-xl md:text-2xl font-display font-bold" data-testid="text-tournament-name">{tournament.name}</h1>
          <Badge variant="outline">
            {tournament.type.replace('_', ' ')}
          </Badge>
          <span className="text-muted-foreground text-sm">
            {tournament.status === "NOT_STARTED"
              ? `${realPlayersCount} / ${(tournament.settings as any)?.targetCapacity ?? realPlayersCount} Players Registered`
              : `${realPlayersCount} Players`}
          </span>
          {(() => {
            const activeLiveCount = activeCompetition === 'all-live'
              ? liveMatches.length
              : activeCompetition === '3rd-place'
                ? liveMatches.filter(m => isConsolationRound(m.roundKey)).length
                : liveMatches.filter(m => !isConsolationRound(m.roundKey)).length;
            return activeLiveCount > 0 ? (
              <span className="flex items-center gap-1 text-sm">
                <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse" />
                {activeLiveCount} Live {activeLiveCount === 1 ? 'Game' : 'Games'}
              </span>
            ) : null;
          })()}
        </div>

        {tournament.status === "NOT_STARTED" && matches.length === 0 ? (
          <Card className="mt-8 border-2 border-dashed" data-testid="public-prestart-card">
            <CardContent className="py-12 text-center space-y-2">
              <Trophy className="w-10 h-10 text-primary/60 mx-auto mb-2" />
              <h2 className="text-xl font-display font-bold">Tournament Has Not Started Yet</h2>
              <p className="text-sm text-muted-foreground max-w-md mx-auto">
                Groups, brackets, and live match scores will appear here automatically once the organiser starts the tournament.
              </p>
            </CardContent>
          </Card>
        ) : (
        <>
        {showTpTab && (
          <div className="flex flex-wrap gap-2 pt-4 mb-4" data-testid="competition-toggle">
            <button
              onClick={() => setActiveCompetition('all-live')}
              data-testid="button-competition-all-live"
              className={cn(
                "px-4 py-2 rounded-lg text-sm font-semibold border-2 transition-colors flex items-center gap-2",
                activeCompetition === 'all-live'
                  ? "bg-green-600 text-white border-green-600"
                  : "bg-background text-foreground border-border hover:bg-muted"
              )}
            >
              All Live
              {liveMatches.length > 0 && (
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 bg-green-400 rounded-full animate-pulse" />
                  <span className={cn("text-xs font-bold", activeCompetition === 'all-live' ? "text-white" : "text-green-600")}>{liveMatches.length}</span>
                </span>
              )}
            </button>
            <button
              onClick={() => setActiveCompetition('main')}
              data-testid="button-competition-main"
              className={cn(
                "px-4 py-2 rounded-lg text-sm font-semibold border-2 transition-colors",
                activeCompetition === 'main'
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-background text-foreground border-border hover:bg-muted"
              )}
            >
              Main Tournament
            </button>
            <button
              onClick={() => setActiveCompetition('3rd-place')}
              data-testid="button-competition-3rd"
              className={cn(
                "px-4 py-2 rounded-lg text-sm font-semibold border-2 transition-colors flex items-center gap-2",
                activeCompetition === '3rd-place'
                  ? "bg-amber-500 text-white border-amber-500"
                  : "bg-background text-foreground border-border hover:bg-muted"
              )}
            >
              {consolationLabel}
              {liveMatches.filter(m => isConsolationRound(m.roundKey)).length > 0 && (
                <span className="w-2 h-2 bg-green-400 rounded-full animate-pulse" />
              )}
            </button>
          </div>
        )}

        {showGroupSlots && activeCompetition === 'main' && (
          <div className="mb-8">
            <div className="flex items-center gap-2 mb-4">
              <span className="w-3 h-3 bg-green-500 rounded-full animate-pulse" />
              <h2 className="text-xl font-display font-bold">Live Games</h2>
              {liveMatches.length > 0 && (
                <Badge variant="secondary" className="ml-1">{liveMatches.length}</Badge>
              )}
            </div>
            <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
              {groupSlots.map(({ group, currentMatch, isLive, allDone }) => {
                if (allDone) {
                  return (
                    <Card key={`completed-${group.id}`} className="border-2 border-dashed" data-testid={`completed-group-${group.id}`}>
                      <CardContent className="py-12 text-center">
                        <Trophy className="w-12 h-12 text-yellow-500 mx-auto mb-4" />
                        <h2 className="text-xl font-bold mb-2">{group.name} Complete</h2>
                        <p className="text-muted-foreground">Waiting on other matches to finish</p>
                      </CardContent>
                    </Card>
                  );
                }

                if (!currentMatch) {
                  return (
                    <Card key={`waiting-${group.id}`} className="border border-dashed border-muted-foreground/30 shadow-none">
                      <CardHeader className="bg-muted/30 border-b py-2.5 px-4">
                        <CardTitle className="text-sm flex items-center gap-2 text-muted-foreground">
                          {group.name}
                        </CardTitle>
                      </CardHeader>
                      <CardContent className="flex items-center justify-center py-8 px-4">
                        <p className="text-sm text-muted-foreground text-center">No matches scheduled yet</p>
                      </CardContent>
                    </Card>
                  );
                }

                const playerA = getPlayer(currentMatch.playerAId);
                const playerB = getPlayer(currentMatch.playerBId);

                if (isLive) {
                  const ls = liveScorings.get(currentMatch.id);
                  return (
                    <LiveMatchCard
                      key={currentMatch.id}
                      match={currentMatch}
                      ls={ls}
                      playerA={playerA}
                      playerB={playerB}
                      headerLabel={group.name || 'Live'}
                    />
                  );
                }

                return (
                  <KnockoutMatchCard
                    key={currentMatch.id}
                    match={currentMatch}
                    playerA={playerA}
                    playerB={playerB}
                    label={group.name || 'Group'}
                    isCompleted={false}
                    shareToken={shareToken || ''}
                  />
                );
              })}
            </div>
          </div>
        )}

        {activeCompetition === 'all-live' && (
          <div className="mb-8">
            <div className="flex items-center gap-2 mb-4">
              <span className="w-3 h-3 bg-green-500 rounded-full animate-pulse" />
              <h2 className="text-xl font-display font-bold">All Live Games</h2>
              {liveMatches.length > 0 && (
                <Badge variant="default" className="ml-1 bg-green-600">{liveMatches.length} Live</Badge>
              )}
            </div>

            {liveMatches.length === 0 ? (
              <Card className="border-2 border-dashed">
                <CardContent className="py-16 text-center">
                  <span className="w-12 h-12 rounded-full border-2 border-muted-foreground/30 flex items-center justify-center mx-auto mb-4">
                    <span className="w-3 h-3 bg-muted-foreground/30 rounded-full" />
                  </span>
                  <p className="text-muted-foreground font-medium">No live games right now</p>
                  <p className="text-sm text-muted-foreground/60 mt-1">Check back when matches are in progress</p>
                </CardContent>
              </Card>
            ) : (
              <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
                {liveMatches.map((match: any) => {
                  const ls = liveScorings.get(match.id);
                  const isGroupMatch = !!match.groupId;
                  const isTpMatch = isConsolationRound(match.roundKey);
                  const isBronzeMatch = match.roundKey === 'BRONZE';
                  const contextLabel = isGroupMatch
                    ? 'Group Stage'
                    : isTpMatch
                      ? (isThirdFourthPlaceRound(match.roundKey) ? '3rd & 4th Place' : '3rd Place')
                      : isBronzeMatch ? 'Bronze Medal Match' : 'Main Bracket';
                  const contextColor = isGroupMatch
                    ? 'bg-muted text-muted-foreground border-border'
                    : isTpMatch
                      ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-400/40'
                      : isBronzeMatch
                        ? 'bg-orange-700/10 text-orange-800 dark:text-orange-300 border-orange-700/40'
                        : 'bg-primary/10 text-primary border-primary/30';
                  const playerA = getPlayer(match.playerAId);
                  const playerB = getPlayer(match.playerBId);
                  const headerLabel = (
                    <span className="flex items-center gap-2 w-full">
                      <span className={cn("inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold border", contextColor)}>
                        {contextLabel}
                      </span>
                      {match.boardNumber && (
                        <span className="text-xs text-muted-foreground ml-auto">Board {match.boardNumber}</span>
                      )}
                    </span>
                  );
                  return (
                    <LiveMatchCard
                      key={match.id}
                      match={match}
                      ls={ls}
                      playerA={playerA}
                      playerB={playerB}
                      headerLabel={headerLabel}
                    />
                  );
                })}
              </div>
            )}
          </div>
        )}

        {showKnockoutSection && activeCompetition !== 'all-live' && (
          <div className="mb-8">
            <div className="flex items-center gap-2 mb-4">
              <Trophy className={cn("w-5 h-5", activeCompetition === '3rd-place' ? "text-amber-500" : "text-yellow-500")} />
              <h2 className="text-xl font-display font-bold">
                {activeCompetition === '3rd-place' ? (hasThirdAndFourthPlaceBracket ? '3rd & 4th Place Consolation Bracket' : '3rd Place Bracket') : 'Knockout Stage'}
              </h2>
              {(() => {
                const koLiveCount = activeCompetition === '3rd-place'
                  ? liveMatches.filter(m => isConsolationRound(m.roundKey)).length
                  : liveMatches.filter(m => !isConsolationRound(m.roundKey)).length;
                return koLiveCount > 0 ? (
                  <Badge variant="default" className="ml-1 bg-green-600">{koLiveCount} Live</Badge>
                ) : null;
              })()}
            </div>

            {(() => {
              const activeCards = activeCompetition === '3rd-place' ? tpKnockoutCards : mainKnockoutCards;
              if (activeCards.length === 0) {
                return (
                  <Card className="border-2 border-dashed border-amber-300 dark:border-amber-700">
                    <CardContent className="py-12 text-center">
                      <Trophy className="w-10 h-10 text-amber-400 mx-auto mb-4" />
                      <p className="text-muted-foreground text-sm">Waiting for match info</p>
                    </CardContent>
                  </Card>
                );
              }
              return (
                <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
                  {activeCards.map(({ match, isLive, label, allDone }, idx) => {
                    if (allDone) {
                      return (
                        <Card key={`ko-done-${idx}`} className="border-2 border-dashed" data-testid={`completed-ko-${label.replace(/\s+/g, '-').toLowerCase()}`}>
                          <CardContent className="py-12 text-center">
                            <Trophy className="w-12 h-12 text-yellow-500 mx-auto mb-4" />
                            <h2 className="text-xl font-bold mb-2">{label} Complete</h2>
                            <p className="text-muted-foreground">Waiting on other matches to finish</p>
                          </CardContent>
                        </Card>
                      );
                    }
                    const ls = liveScorings.get(match!.id);
                    const isKnockout = match!.stage === 'KNOCKOUT';
                    const isFirstKnockoutRound = isKnockout && match!.roundKey === knockoutRounds[0];
                    const effectiveHideNames = isFirstKnockoutRound && !groupsFinished;
                    const playerA = effectiveHideNames ? null : getPlayer(match!.playerAId);
                    const playerB = effectiveHideNames ? null : getPlayer(match!.playerBId);
                    const hideScorer = isKnockout && !groupsFinished;
                    const isCompleted = match!.status === 'COMPLETED';
                    if (isLive) {
                      return <LiveMatchCard key={match!.id} match={match!} ls={ls} playerA={playerA} playerB={playerB} headerLabel={label} hideScorer={hideScorer} />;
                    }
                    const slotLabel = publicSlotLabels[match!.id];
                    return (
                      <KnockoutMatchCard
                        key={match!.id}
                        match={match!}
                        playerA={playerA}
                        playerB={playerB}
                        label={label}
                        isCompleted={isCompleted}
                        shareToken={shareToken || ''}
                        hideScorer={hideScorer}
                        placeholderA={slotLabel?.a}
                        placeholderB={slotLabel?.b}
                      />
                    );
                  })}
                </div>
              );
            })()}
          </div>
        )}

        {activeCompetition !== 'all-live' && activeCompetition === 'main' ? (
          <Tabs defaultValue="standings" className="space-y-6">
            <TabsList className="grid w-full grid-cols-3 lg:w-[600px]">
              <TabsTrigger value="standings">Standings</TabsTrigger>
              <TabsTrigger value="matches">Matches</TabsTrigger>
              <TabsTrigger value="leaderboard">Leaderboard</TabsTrigger>
            </TabsList>

            <TabsContent value="standings" className="space-y-6">
              {groupStandings.map(({ group, standings }) => (
                <Card key={group?.id ?? 'all'} className="shadow-md overflow-hidden" data-testid={`standings-${group?.id ?? 'all'}`}>
                  <CardHeader className="py-4 px-4 border-b">
                    <CardTitle className="text-foreground flex items-center gap-2 text-lg font-bold">
                      {group ? group.name : 'Standings'}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="p-0">
                    <table className="w-full table-fixed">
                      <thead className="bg-muted/50">
                        <tr>
                          <th className="w-[6%] py-3 px-3 text-center text-sm font-medium text-muted-foreground">#</th>
                          <th className="w-[24%] py-3 px-3 text-left text-sm font-medium text-muted-foreground">Player</th>
                          <th className="w-[10%] py-3 px-2 text-center text-sm font-medium text-muted-foreground">P</th>
                          <th className="w-[10%] py-3 px-2 text-center text-sm font-medium text-muted-foreground">W</th>
                          <th className="w-[10%] py-3 px-2 text-center text-sm font-medium text-muted-foreground">L</th>
                          <th className="w-[10%] py-3 px-2 text-center text-sm font-medium text-muted-foreground">LW</th>
                          <th className="w-[10%] py-3 px-2 text-center text-sm font-medium text-muted-foreground">LL</th>
                          <th className="w-[10%] py-3 px-2 text-center text-sm font-medium text-muted-foreground">+/-</th>
                          <th className="w-[10%] py-3 px-2 text-center text-sm font-medium text-muted-foreground">Pts</th>
                        </tr>
                      </thead>
                      <tbody>
                        {standings.map((player, idx) => {
                          const mainQualifier = idx < 2;
                          const thirdPlaceQualifier =
                            (hasThirdPlaceBracket && idx === 2) ||
                            (hasThirdAndFourthPlaceBracket && (idx === 2 || idx === 3));
                          const highlighted = mainQualifier || thirdPlaceQualifier;
                          const qualifierRowStyle = mainQualifier
                            ? "bg-green-50 dark:bg-green-950/30"
                            : thirdPlaceQualifier
                              ? "bg-amber-50 dark:bg-amber-950/30"
                              : "";
                          const qualifierDotStyle = mainQualifier
                            ? "bg-green-500"
                            : thirdPlaceQualifier
                              ? "bg-amber-500"
                              : "";
                          const qualifierTextStyle = mainQualifier
                            ? "text-green-700 dark:text-green-400"
                            : thirdPlaceQualifier
                              ? "text-amber-800 dark:text-amber-300"
                              : "";
                          const qualifierPointsStyle = mainQualifier
                            ? "text-green-600 dark:text-green-400"
                            : thirdPlaceQualifier
                              ? "text-amber-700 dark:text-amber-300"
                              : "text-muted-foreground";
                          return (
                            <tr key={player.id} className={cn("border-b last:border-0 hover:bg-muted/40 transition-colors", qualifierRowStyle)} data-testid={`row-standing-${player.id}`}>
                              <td className="py-4 px-3 text-sm text-muted-foreground font-medium">
                                <div className="flex items-center justify-center gap-1.5 text-center">
                                  {highlighted && <div className={cn("w-2 h-2 rounded-full", qualifierDotStyle)} />}
                                  {idx + 1}
                                </div>
                              </td>
                              <td className={cn("py-4 px-3 font-bold text-sm truncate", qualifierTextStyle)}>{player.name}</td>
                              <td className="py-4 px-2 text-center text-sm tabular-nums">{player.played}</td>
                              <td className="py-4 px-2 text-center text-sm tabular-nums text-green-600 dark:text-green-400 font-medium">{player.won}</td>
                              <td className="py-4 px-2 text-center text-sm tabular-nums text-destructive font-medium">{player.lost}</td>
                              <td className="py-4 px-2 text-center text-sm tabular-nums">{player.legsFor}</td>
                              <td className="py-4 px-2 text-center text-sm tabular-nums">{player.legsAgainst}</td>
                              <td className={cn(
                                "py-4 px-2 text-center text-sm tabular-nums font-medium",
                                player.diff > 0 ? "text-green-600" : player.diff < 0 ? "text-destructive" : ""
                              )}>
                                {player.diff > 0 ? `+${player.diff}` : player.diff}
                              </td>
                              <td className={cn(
                                "py-4 px-2 text-center font-bold text-base",
                                qualifierPointsStyle
                              )}>{player.pts}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </CardContent>
                </Card>
              ))}
              <div className="rounded-lg border border-border bg-muted/30 px-5 py-4 space-y-3">
                <p className="text-xs font-bold uppercase tracking-wider text-foreground">Standings Criteria</p>
                <p className="text-sm text-muted-foreground">Group standings are determined by the following criteria, applied in order:</p>
                <ol className="space-y-1.5 text-sm">
                  <li><span className="font-bold text-foreground">1. Points</span><span className="text-muted-foreground"> — {ptsWin} for a win. The player with the most points is ranked highest.</span></li>
                  <li><span className="font-bold text-foreground">2. Leg Difference</span><span className="text-muted-foreground"> — If tied on points, the player with the better leg difference (legs won minus legs lost) is ranked higher.</span></li>
                  <li><span className="font-bold text-foreground">3. Legs Won</span><span className="text-muted-foreground"> — If still tied, the player with the most legs won is ranked higher.</span></li>
                  <li><span className="font-bold text-foreground">4. Head-to-Head</span><span className="text-muted-foreground"> — If still tied, the result between the tied players is used. The same criteria (points, leg difference, legs won) are applied to only the matches played between the tied players.</span></li>
                  <li><span className="font-bold text-foreground">5. Average Darts Per Leg Won</span><span className="text-muted-foreground"> — If still tied, the player who checks out in fewer darts on average (across all group legs they won) is ranked higher.</span></li>
                  <li><span className="font-bold text-foreground">6. Tournaments Attended</span><span className="text-muted-foreground"> — If still tied, the player who has attended more tournaments in this league is ranked higher.</span></li>
                </ol>
                <p className="text-xs text-muted-foreground/60 pt-1">If players remain tied after all criteria, they share the same effective position.</p>
              </div>
            </TabsContent>

            <TabsContent value="matches" className="space-y-6">
              {sortedRoundEntries.map(([roundName, roundMatches]) => (
                <Card key={roundName} className="overflow-hidden">
                  <CardHeader className="bg-muted/50 border-b">
                    <CardTitle className="text-lg">{roundName}</CardTitle>
                  </CardHeader>
                  <CardContent className="p-0">
                    <div className="divide-y">
                      {roundMatches.map((match) => {
                        const isKnockout = !match.groupId;
                        const isFirstKnockoutRound = isKnockout && match.roundKey === knockoutRounds[0];
                        const hideNames = isFirstKnockoutRound && !groupsFinished;
                        const playerA = hideNames ? null : getPlayer(match.playerAId);
                        const playerB = hideNames ? null : getPlayer(match.playerBId);
                        const hideScorer = isKnockout && !groupsFinished;
                        const slotLabel = publicSlotLabels[match.id];
                        return (
                          <CompletedMatchRow
                            key={match.id}
                            match={match}
                            playerA={playerA}
                            playerB={playerB}
                            shareToken={shareToken || ''}
                            scorerName={hideScorer ? null : (match.scorerName || null)}
                            placeholderA={slotLabel?.a}
                            placeholderB={slotLabel?.b}
                          />
                        );
                      })}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </TabsContent>

            <TabsContent value="leaderboard">
              {(() => {
                const roundPriority: Record<string, number> = { 'F': 5, 'SF': 4, 'QF': 3, 'R16': 2, 'R32': 1, 'group': 0 };

                const getPlayerBestRound = (playerId: number) => {
                  let bestRound = 'group';
                  let bestPriority = 0;
                  let wonFinal = false;
                  let bronzePlace: 3 | 4 | null = null;
                  const playerMatches = matches.filter((m: any) => m.playerAId === playerId || m.playerBId === playerId);
                  for (const m of playerMatches) {
                    if (m.stage === 'KNOCKOUT' && !isConsolationRound(m.roundKey)) {
                      const p = roundPriority[m.roundKey] || 0;
                      if (p > bestPriority) { bestPriority = p; bestRound = m.roundKey; }
                    }
                    if (m.roundKey === 'F' && m.status === 'COMPLETED' && m.winnerId === playerId) wonFinal = true;
                    if ((tournament.settings as any)?.enableBronzeMedalMatch &&
                        m.roundKey === 'BRONZE' && m.status === 'COMPLETED') {
                      bronzePlace = m.winnerId === playerId ? 3 : 4;
                    }
                  }
                  return { bestRound, wonFinal, bronzePlace };
                };

                const getLabel = (bestRound: string, wonFinal: boolean, bronzePlace: 3 | 4 | null) => {
                  if (bestRound === 'F') return wonFinal ? 'Champion' : 'Runner-Up';
                  if (bronzePlace === 3) return '3rd Place (Bronze Medal)';
                  if (bronzePlace === 4) return '4th Place';
                  if (bestRound === 'SF') return 'Semi-Finalist';
                  if (bestRound === 'QF') return 'Quarter-Finalist';
                  if (bestRound === 'R16') return 'R16';
                  if (bestRound === 'R32') return 'R32';
                  return 'Group Stage';
                };

                const getBadgeColor = (bestRound: string, wonFinal: boolean, bronzePlace: 3 | 4 | null) => {
                  if (bestRound === 'F' && wonFinal) return 'bg-yellow-500/20 text-yellow-700 dark:text-yellow-400 border-yellow-500/30';
                  if (bestRound === 'F') return 'bg-gray-200/50 text-gray-700 dark:bg-gray-700/50 dark:text-gray-300 border-gray-400/30';
                  if (bronzePlace === 3) return 'bg-orange-800 text-white border-orange-900';
                  if (bronzePlace === 4) return 'bg-orange-100 text-orange-900 dark:bg-orange-950/60 dark:text-orange-200 border-orange-300 dark:border-orange-800';
                  if (bestRound === 'SF') return 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400 border-orange-400/30';
                  if (bestRound === 'QF') return 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400 border-blue-400/30';
                  if (bestRound === 'R16') return 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400 border-purple-400/30';
                  if (bestRound === 'R32') return 'bg-teal-100 text-teal-700 dark:bg-teal-900/30 dark:text-teal-400 border-teal-400/30';
                  return 'bg-muted text-muted-foreground border-border';
                };

                const isV2Policy = (tournament.settings as any)?.consolationPointsPolicy === 'v2';
                const getPoints = (bestRound: string, wonFinal: boolean, bronzePlace: 3 | 4 | null) => {
                  if (bestRound === 'F' && wonFinal) return 40;
                  if (bestRound === 'F') return 30;
                  if (bronzePlace === 3) return isV2Policy ? 20 : 25;
                  if (bronzePlace === 4) return 20;
                  if (bestRound === 'SF') return 20;
                  if (bestRound === 'QF') return 10;
                  if (bestRound === 'R16') return 8;
                  if (bestRound === 'R32') return 6;
                  return 5;
                };

                const getTotalLegsWon = (playerId: number) => {
                  let total = 0;
                  for (const m of matches) {
                    if (m.status !== 'COMPLETED' || isConsolationRound(m.roundKey) || m.roundKey === 'BRONZE') continue;
                    if (m.playerAId === playerId) total += (m.scoreA || 0);
                    if (m.playerBId === playerId) total += (m.scoreB || 0);
                  }
                  return total;
                };

                const leaderboard = players.map((p: any) => {
                  const { bestRound, wonFinal, bronzePlace } = getPlayerBestRound(p.id);
                  return {
                    ...p,
                    bestRound,
                    wonFinal,
                    bronzePlace,
                    label: getLabel(bestRound, wonFinal, bronzePlace),
                    badgeColor: getBadgeColor(bestRound, wonFinal, bronzePlace),
                    points: getPoints(bestRound, wonFinal, bronzePlace),
                    legsWon: getTotalLegsWon(p.id),
                  };
                }).sort((a: any, b: any) => b.points - a.points || b.legsWon - a.legsWon);

                return (
                  <Card className="shadow-md overflow-hidden">
                    <CardHeader className="py-4 px-4 border-b">
                      <CardTitle className="text-foreground text-lg font-bold">Leaderboard</CardTitle>
                    </CardHeader>
                    <CardContent className="p-0">
                      <Table>
                        <TableHeader>
                          <TableRow className="hover:bg-transparent border-b border-muted-foreground/20">
                            <TableHead className="w-[48px] px-3 font-bold text-muted-foreground/70">#</TableHead>
                            <TableHead className="px-3 font-bold text-muted-foreground/70">Player</TableHead>
                            <TableHead className="text-center px-2 font-bold text-muted-foreground/70">Position</TableHead>
                            <TableHead className="text-center px-2 font-bold text-muted-foreground/70">Legs</TableHead>
                            <TableHead className="text-center px-3 font-black text-muted-foreground/70">Pts</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {leaderboard.map((player: any, idx: number) => (
                            <TableRow key={player.id} data-testid={`leaderboard-row-${player.id}`} className="border-b border-muted-foreground/10 hover:bg-muted/5 transition-colors">
                              <TableCell className="font-bold text-muted-foreground px-3 py-3 text-sm">
                                <div className="flex items-center gap-1.5">
                                  {idx + 1}
                                  {player.wonFinal && <Trophy className="w-3.5 h-3.5 text-yellow-500" />}
                                </div>
                              </TableCell>
                              <TableCell className="px-3 py-3 font-semibold text-sm">{player.name}</TableCell>
                              <TableCell className="text-center px-2 py-3">
                                <span className={cn("inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border whitespace-nowrap", player.badgeColor)}>
                                  {player.label === 'Group Stage' ? 'Group' : player.label}
                                </span>
                              </TableCell>
                              <TableCell className="text-center font-semibold px-2 py-3 text-sm text-muted-foreground/90">{player.legsWon}</TableCell>
                              <TableCell className="text-center font-bold text-green-500 dark:text-green-400 text-base px-3 py-3">{player.points}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </CardContent>
                  </Card>
                );
              })()}
            </TabsContent>
          </Tabs>
        ) : activeCompetition === '3rd-place' ? (
          <Tabs defaultValue="matches" className="space-y-6">
            <TabsList className="grid w-full grid-cols-2 lg:w-[400px]">
              <TabsTrigger value="matches">Matches</TabsTrigger>
              <TabsTrigger value="leaderboard">Leaderboard</TabsTrigger>
            </TabsList>

            <TabsContent value="matches" className="space-y-6">
              {sortedRoundEntries.length === 0 ? (
                <Card className="border-2 border-dashed border-amber-300 dark:border-amber-700">
                  <CardContent className="py-12 text-center">
                    <Trophy className="w-10 h-10 text-amber-400 mx-auto mb-4" />
                    <p className="text-muted-foreground text-sm">Waiting for match info</p>
                  </CardContent>
                </Card>
              ) : sortedRoundEntries.map(([roundName, roundMatches]) => (
                <Card key={roundName} className="overflow-hidden border-amber-200 dark:border-amber-800">
                  <CardHeader className="bg-amber-50/50 dark:bg-amber-900/10 border-b border-amber-200 dark:border-amber-800">
                    <CardTitle className="text-lg text-amber-800 dark:text-amber-300">{roundName}</CardTitle>
                  </CardHeader>
                  <CardContent className="p-0">
                    <div className="divide-y">
                      {roundMatches.map((match) => {
                        const playerA = getPlayer(match.playerAId);
                        const playerB = getPlayer(match.playerBId);
                        const slotLabel = publicSlotLabels[match.id];
                        return (
                          <CompletedMatchRow
                            key={match.id}
                            match={match}
                            playerA={playerA}
                            playerB={playerB}
                            shareToken={shareToken || ''}
                            scorerName={match.scorerName || null}
                            placeholderA={slotLabel?.a}
                            placeholderB={slotLabel?.b}
                          />
                        );
                      })}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </TabsContent>

            <TabsContent value="leaderboard">
              {(() => {
                const isV2Policy = (tournament.settings as any)?.consolationPointsPolicy === 'v2';
                const tpPriority: Record<string, number> = {
                  'TP_F': 4, 'T34_F': 4,
                  'TP_SF': 3, 'T34_SF': 3,
                  'TP_QF': 2, 'T34_QF': 2,
                  'T34_R16': 1,
                };

                const tpPlayerIds = new Set<number>();
                for (const m of matches) {
                  if (!isConsolationRound(m.roundKey)) continue;
                  if (m.playerAId) tpPlayerIds.add(m.playerAId);
                  if (m.playerBId) tpPlayerIds.add(m.playerBId);
                }

                const getTpBestRound = (playerId: number) => {
                  let bestRound = hasThirdAndFourthPlaceBracket ? 'T34_QF' : 'TP_QF';
                  let bestPriority = 0;
                  let wonFinal = false;
                  for (const m of matches) {
                    if (!isConsolationRound(m.roundKey)) continue;
                    if (m.playerAId !== playerId && m.playerBId !== playerId) continue;
                    const p = tpPriority[m.roundKey] || 0;
                    if (p > bestPriority) { bestPriority = p; bestRound = m.roundKey; }
                    if ((m.roundKey === 'TP_F' || m.roundKey === 'T34_F') && m.status === 'COMPLETED' && m.winnerId === playerId) wonFinal = true;
                  }
                  return { bestRound, wonFinal };
                };

                const getTpLabel = (bestRound: string, wonFinal: boolean) => {
                  if (bestRound === 'TP_F' || bestRound === 'T34_F') return wonFinal ? 'Winner' : 'Runner-Up';
                  if (bestRound === 'TP_SF' || bestRound === 'T34_SF') return 'Semi-Finalist';
                  if (bestRound === 'TP_QF' || bestRound === 'T34_QF') return 'Quarter-Finalist';
                  return 'Round of 16';
                };

                const getTpBadgeColor = (bestRound: string, wonFinal: boolean) => {
                  if ((bestRound === 'TP_F' || bestRound === 'T34_F') && wonFinal) return 'bg-amber-500 text-white border-amber-600';
                  if (bestRound === 'TP_F' || bestRound === 'T34_F') return 'bg-amber-400 text-white border-amber-500';
                  if (bestRound === 'TP_SF' || bestRound === 'T34_SF') return 'bg-amber-300 text-amber-900 border-amber-400';
                  return 'bg-amber-200 text-amber-900 border-amber-300';
                };

                const getTpPoints = (bestRound: string, wonFinal: boolean) => {
                  if (isV2Policy) {
                    if ((bestRound === 'TP_F' || bestRound === 'T34_F') && wonFinal) return 20;
                    if (bestRound === 'TP_F' || bestRound === 'T34_F') return 15;
                    if (bestRound === 'TP_SF' || bestRound === 'T34_SF') return 10;
                    if (bestRound === 'TP_QF' || bestRound === 'T34_QF') return 8;
                    return 6;
                  }
                  if ((bestRound === 'TP_F' || bestRound === 'T34_F') && wonFinal) return 7.5;
                  if (bestRound === 'TP_F' || bestRound === 'T34_F') return 7;
                  if (bestRound === 'TP_SF' || bestRound === 'T34_SF') return 6.5;
                  return 6;
                };

                const getTpLegsWon = (playerId: number) => {
                  let total = 0;
                  for (const m of matches) {
                    if (!isConsolationRound(m.roundKey) || m.status !== 'COMPLETED') continue;
                    if (m.playerAId === playerId) total += (m.scoreA || 0);
                    if (m.playerBId === playerId) total += (m.scoreB || 0);
                  }
                  return total;
                };

                const tpLeaderboard = players
                  .filter((p: any) => tpPlayerIds.has(p.id))
                  .map((p: any) => {
                    const { bestRound, wonFinal } = getTpBestRound(p.id);
                    return {
                      ...p,
                      bestRound,
                      wonFinal,
                      label: getTpLabel(bestRound, wonFinal),
                      points: getTpPoints(bestRound, wonFinal),
                      legsWon: getTpLegsWon(p.id),
                    };
                  })
                  .sort((a: any, b: any) => b.points - a.points || b.legsWon - a.legsWon);

                if (tpLeaderboard.length === 0) {
                  return (
                    <Card className="border-2 border-dashed border-amber-300 dark:border-amber-700">
                      <CardContent className="py-12 text-center">
                        <Trophy className="w-10 h-10 text-amber-400 mx-auto mb-4" />
                        <p className="text-muted-foreground text-sm">Waiting for match info</p>
                      </CardContent>
                    </Card>
                  );
                }

                return (
                  <Card className="shadow-md overflow-hidden border-amber-200 dark:border-amber-800">
                    <CardHeader className="py-4 px-4 border-b border-amber-200 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-900/10">
                      <CardTitle className="text-amber-800 dark:text-amber-300 text-lg font-bold">
                        {hasThirdAndFourthPlaceBracket ? '3rd & 4th Place Leaderboard' : '3rd Place Leaderboard'}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="p-0">
                      <Table>
                        <TableHeader>
                          <TableRow className="hover:bg-transparent border-b border-muted-foreground/20">
                            <TableHead className="w-[48px] px-3 font-bold text-muted-foreground/70">#</TableHead>
                            <TableHead className="px-3 font-bold text-muted-foreground/70">Player</TableHead>
                            <TableHead className="text-center px-2 font-bold text-muted-foreground/70">Position</TableHead>
                            <TableHead className="text-center px-2 font-bold text-muted-foreground/70">Legs</TableHead>
                            <TableHead className="text-center px-3 font-black text-muted-foreground/70">Pts</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {tpLeaderboard.map((player: any, idx: number) => (
                            <TableRow key={player.id} data-testid={`tp-leaderboard-row-${player.id}`} className="border-b border-muted-foreground/10 hover:bg-muted/5 transition-colors">
                              <TableCell className="font-bold text-muted-foreground px-3 py-3 text-sm">
                                <div className="flex items-center gap-1.5">
                                  {idx + 1}
                                  {player.wonFinal && <Trophy className="w-3.5 h-3.5 text-amber-500" />}
                                </div>
                              </TableCell>
                              <TableCell className="px-3 py-3 font-semibold text-sm">{player.name}</TableCell>
                              <TableCell className="text-center px-2 py-3">
                                <span className={cn("inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border whitespace-nowrap", getTpBadgeColor(player.bestRound, player.wonFinal))}>
                                  {player.label}
                                </span>
                              </TableCell>
                              <TableCell className="text-center font-semibold px-2 py-3 text-sm text-muted-foreground/90">{player.legsWon}</TableCell>
                              <TableCell className="text-center font-bold text-amber-500 text-base px-3 py-3">{player.points}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </CardContent>
                  </Card>
                );
              })()}
            </TabsContent>
          </Tabs>
        ) : null}
        </>
        )}
      </div>
    </div>
  );
}
