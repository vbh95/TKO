import { useState, useRef, useEffect } from "react";
import { useParams, Link, useLocation } from "wouter";
import { QRCodeSVG } from "qrcode.react";
import { useTournament, useTournamentShare, useBulkUpdatePlayers, useDeleteTournament } from "@/hooks/use-tournaments";
import { useUser } from "@/hooks/use-auth";
import { calcStandings } from "@/lib/standings";
import {
  formatKnockoutSlotLabel,
  getGroupToKnockoutPairings,
  isConsolationRound,
  isThirdFourthPlaceRound,
} from "@shared/third-fourth-place-bracket";
import {
  formatGroupSizeSummary,
  getEffectiveTournamentCapacity,
  isByePlayer,
  validateAttendanceForStart,
} from "@shared/bye-utils";
import { getGroupStageProgress, selectBoardPendingQueue } from "@shared/board-queue";
import { LayoutShell } from "@/components/layout-shell";
import { MatchScoreInput } from "@/components/match-score-input";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Medal } from "lucide-react";
import { 
  Loader2, 
  Share2, 
  Settings, 
  Trophy, 
  Copy, 
  Check, 
  ExternalLink,
  Users,
  Target,
  Radio,
  TabletSmartphone,
  Wifi,
  WifiOff,
  QrCode,
  Trash2,
  ChevronDown,
  Pencil,
  Eye,
  Crosshair,
  Download,
  ClipboardList,
  Plus,
  RefreshCw,
  UserPlus,
  X,
  UserCheck,
  Calendar,
  Lock,
  Unlock,
  Link as LinkIcon,
  Monitor,
  ShieldAlert,
  Play,
  ArrowUp,
  ArrowDown
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useSocket } from "@/hooks/use-socket";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { Match, Player, GroupMembership, BoardSession } from "@shared/schema";
import { cn } from "@/lib/utils";
import { PostMatchOverlaySettings } from "@/components/post-match-overlay-settings";
import { PreStartConfigEditor } from "@/components/tournament-config-editor";

function InlineScorerEdit({ matchId, tournamentId, currentName, isLegacy }: { matchId: number; tournamentId: number; currentName: string | null; isLegacy?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(currentName || '');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setValue(currentName || '');
  }, [currentName]);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  const save = async () => {
    setEditing(false);
    const trimmed = value.trim();
    if (trimmed === (currentName || '')) return;
    try {
      await apiRequest('PATCH', `/api/matches/${matchId}/scorer`, { scorerName: trimmed || null });
      queryClient.invalidateQueries({ queryKey: ['/api/tournaments/:id', tournamentId] });
    } catch {}
  };

  if (isLegacy) {
    return (
      <div className="flex items-center gap-1 truncate text-[11px] text-muted-foreground uppercase font-bold tracking-wider" data-testid={`match-scorer-${matchId}`}>
        <ClipboardList className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate">Scorer: N/A</span>
      </div>
    );
  }

  return (
    <div className="mt-2 pt-2 border-t border-dashed text-[11px] text-muted-foreground uppercase font-bold tracking-wider truncate" data-testid={`match-scorer-${matchId}`}>
      {editing ? (
        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <ClipboardList className="w-3.5 h-3.5 shrink-0" />
          <span className="shrink-0">Scorer:</span>
          <input
            ref={inputRef}
            className="bg-transparent border-b border-primary/50 outline-none text-xs text-foreground w-full max-w-[120px] px-0.5"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { setValue(currentName || ''); setEditing(false); } }}
            data-testid={`input-scorer-${matchId}`}
          />
        </div>
      ) : (
        <button
          className="flex items-center gap-1 hover:text-foreground transition-colors truncate w-full"
          onClick={(e) => { e.stopPropagation(); setEditing(true); }}
          data-testid={`button-edit-scorer-${matchId}`}
        >
          <ClipboardList className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">Scorer: {currentName || "None"}</span>
          <Pencil className="w-3 h-3 ml-0.5 opacity-50 shrink-0" />
        </button>
      )}
    </div>
  );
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

function AdminMatchStats({ matchId, playerAName, playerBName }: { matchId: number; playerAName: string; playerBName: string }) {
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
        const res = await fetch(`/api/matches/${matchId}/notes`, { credentials: 'include' });
        if (res.ok) {
          setNotes(await res.json());
        }
      } catch {}
      setLoading(false);
    })();
    fetchPromiseRef.current = promise;
    return promise;
  };

  useEffect(() => { fetchNotes(); }, []);

  const handleStatsToggle = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const willOpen = !statsOpen;
    setStatsOpen(willOpen);
    if (willOpen) await fetchNotes();
  };

  const handleScoresToggle = async (e: React.MouseEvent) => {
    e.stopPropagation();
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
    <div onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-center gap-3 mt-1">
        <button
          onClick={handleStatsToggle}
          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
          data-testid={`button-match-stats-${matchId}`}
        >
          Stats
          <ChevronDown className={cn("w-3 h-3 transition-transform", statsOpen && "rotate-180")} />
        </button>
        {hasLegHistory && (
          <button
            onClick={handleScoresToggle}
            className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
            data-testid={`button-match-scores-${matchId}`}
          >
            Match Scores
            <ChevronDown className={cn("w-3 h-3 transition-transform", scoresOpen && "rotate-180")} />
          </button>
        )}
      </div>
      {statsOpen && (
        <div className="mt-2 border-t pt-2">
          {loading && (
            <div className="flex items-center justify-center py-2">
              <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
            </div>
          )}
          {!loading && notes && statRows.length > 0 && (
            <div className="grid grid-cols-3 gap-0.5 text-xs">
              <div className="text-right font-semibold text-muted-foreground truncate">{playerAName}</div>
              <div className="text-center font-semibold text-muted-foreground">Match Stats</div>
              <div className="text-left font-semibold text-muted-foreground truncate">{playerBName}</div>
              {statRows.map(({ label, valA, valB }) => {
                const aNum = parseFloat(String(valA));
                const bNum = parseFloat(String(valB));
                const aWins = !isNaN(aNum) && !isNaN(bNum) && aNum > bNum;
                const bWins = !isNaN(aNum) && !isNaN(bNum) && bNum > aNum;
                return (
                  <div key={label} className="contents">
                    <div className={cn("text-right tabular-nums py-0.5", aWins && "text-green-600 dark:text-green-400 font-semibold")}>{valA}</div>
                    <div className="text-center text-muted-foreground py-0.5">{label}</div>
                    <div className={cn("text-left tabular-nums py-0.5", bWins && "text-green-600 dark:text-green-400 font-semibold")}>{valB}</div>
                  </div>
                );
              })}
            </div>
          )}
          {!loading && !notes && (
            <p className="text-xs text-muted-foreground text-center py-1">No stats available</p>
          )}
        </div>
      )}
      {scoresOpen && (
        <div className="mt-2 border-t pt-2">
          {loading && (
            <div className="flex items-center justify-center py-2">
              <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
            </div>
          )}
          {!loading && hasLegHistory && (
            <LegScoresContent legHistory={notes.legHistory} playerAName={playerAName} playerBName={playerBName} />
          )}
          {!loading && !hasLegHistory && (
            <p className="text-xs text-muted-foreground text-center py-1">No score breakdown available</p>
          )}
        </div>
      )}
    </div>
  );
}

export default function TournamentDetail() {
  const { id } = useParams();
  const [, setLocation] = useLocation();
  const tournamentId = parseInt(id || "0");
  const { data, isLoading } = useTournament(tournamentId);
  const { enableShare, regenerateShare } = useTournamentShare(tournamentId);
  const { mutate: bulkUpdate, isPending: isUpdatingPlayers } = useBulkUpdatePlayers(tournamentId);
  const deleteTournamentMutation = useDeleteTournament();
  const { toast } = useToast();
  const { data: leaguesList = [] } = useQuery<Array<{ id: number; name: string }>>({
    queryKey: ['/api/leagues'],
  });

  const { data: currentUser } = useUser();
  const { joinTournament, on, socket } = useSocket();
  const [boardStatuses, setBoardStatuses] = useState<Record<number, boolean>>({});
  const [newCollabEmail, setNewCollabEmail] = useState("");
  const [addingCollab, setAddingCollab] = useState(false);

  const [selectedMatch, setSelectedMatch] = useState<Match | null>(null);
  const [copied, setCopied] = useState(false);
  const [bulkInput, setBulkInput] = useState("");
  const [isBulkDialogOpen, setIsBulkDialogOpen] = useState(false);
  const [isDevicesDialogOpen, setIsDevicesDialogOpen] = useState(false);
  const [isSettingsDialogOpen, setIsSettingsDialogOpen] = useState(false);
  const [isShareDialogOpen, setIsShareDialogOpen] = useState(false);
  const [renameName, setRenameName] = useState("");
  const [selectedLeagueId, setSelectedLeagueId] = useState<string>("none");
  const [editingPlayerId, setEditingPlayerId] = useState<number | null>(null);
  const [editingPlayerName, setEditingPlayerName] = useState("");
  const [deletePlayerTarget, setDeletePlayerTarget] = useState<{ id: number; name: string } | null>(null);
  const [isCreateMatchOpen, setIsCreateMatchOpen] = useState(false);
  const [newMatchPlayerA, setNewMatchPlayerA] = useState<string>("");
  const [newMatchPlayerB, setNewMatchPlayerB] = useState<string>("");
  const [newMatchStage, setNewMatchStage] = useState<string>("GROUP");
  const [newMatchGroupId, setNewMatchGroupId] = useState<string>("");
  const [isCreatingMatch, setIsCreatingMatch] = useState(false);
  const [isRecalculating, setIsRecalculating] = useState(false);
  const [isRecalcConfirmOpen, setIsRecalcConfirmOpen] = useState(false);
  const [superUserPendingAction, setSuperUserPendingAction] = useState<{ label: string; fn: () => void } | null>(null);
  const [resetMatchTarget, setResetMatchTarget] = useState<any>(null);
  const [pendingBoardAssign, setPendingBoardAssign] = useState<{
    matchId: number;
    boardNumber: number | null;
    playerAName: string;
    playerBName: string;
    groupName: string;
  } | null>(null);
  const [editingKnockoutMatchId, setEditingKnockoutMatchId] = useState<number | null>(null);
  const [liveScorings, setLiveScorings] = useState<Map<number, {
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
  }>>(new Map());

  const { data: collaborators = [] } = useQuery<Array<{ id: number; userId: number; name: string; email: string; invitedByUserId: number | null; createdAt: string | null }>>({
    queryKey: ['/api/tournaments/:id/collaborators', tournamentId],
    queryFn: async () => {
      const res = await fetch(`/api/tournaments/${tournamentId}/collaborators`);
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!tournamentId,
  });

  const [newPlayerName, setNewPlayerName] = useState("");
  const [isAddingPlayer, setIsAddingPlayer] = useState(false);
  const [isBulkAddOpen, setIsBulkAddOpen] = useState(false);
  const [bulkAddInput, setBulkAddInput] = useState("");
  const [isStartDialogOpen, setIsStartDialogOpen] = useState(false);
  const [isStartingTournament, setIsStartingTournament] = useState(false);
  const [activeTab, setActiveTab] = useState<string | null>(null);

  useEffect(() => {
    if (data?.tournament) {
      setRenameName(data.tournament.name);
      setSelectedLeagueId(data.tournament.leagueId?.toString() || "none");
      if (activeTab === null) {
        const isNotStarted = data.tournament.status === "NOT_STARTED" && !data.tournament.isLegacy;
        setActiveTab(isNotStarted ? "players" : "live");
      }
    }
  }, [data?.tournament, activeTab]);

  const addCollaboratorMutation = useMutation({
    mutationFn: async (email: string) => {
      const res = await fetch(`/api/tournaments/${tournamentId}/collaborators`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || 'Failed to add collaborator');
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/tournaments/:id/collaborators', tournamentId] });
      setNewCollabEmail("");
      toast({ title: "Collaborator added", description: "They can now manage this tournament." });
    },
    onError: (err: Error) => {
      toast({ title: "Could not add collaborator", description: err.message, variant: "destructive" });
    },
  });

  const removeCollaboratorMutation = useMutation({
    mutationFn: async (userId: number) => {
      const res = await fetch(`/api/tournaments/${tournamentId}/collaborators/${userId}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || 'Failed to remove co-admin');
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/tournaments/:id/collaborators', tournamentId] });
      toast({ title: "Co-admin removed" });
    },
    onError: (err: Error) => {
      toast({ title: "Could not remove co-admin", description: err.message, variant: "destructive" });
    },
  });

  useEffect(() => {
    if (tournamentId) joinTournament(tournamentId);
  }, [tournamentId, joinTournament]);

  useEffect(() => {
    const cleanup1 = on("match:updated", (updatedMatch: any) => {
      if (updatedMatch?.id) {
        queryClient.setQueryData(
          ['/api/tournaments/:id', tournamentId],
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
      queryClient.invalidateQueries({ queryKey: ['/api/tournaments/:id', tournamentId] });
    });
    const cleanup2 = on("board:status", (status: { boardNumber: number; online: boolean }) => {
      setBoardStatuses(prev => ({ ...prev, [status.boardNumber]: status.online }));
    });
    const cleanup3 = on("leg:scoring", (incoming: any) => {
      setLiveScorings(prev => {
        const next = new Map(prev);
        next.set(incoming.matchId, incoming);
        return next;
      });
    });
    const cleanup4 = on("tournament:updated", () => {
      queryClient.invalidateQueries({ queryKey: ['/api/tournaments/:id', tournamentId] });
    });
    return () => { cleanup1(); cleanup2(); cleanup3(); cleanup4(); };
  }, [on, tournamentId]);

  if (isLoading || !data) {
    return (
      <LayoutShell>
        <div className="flex items-center justify-center h-[60vh]">
          <Loader2 className="w-10 h-10 animate-spin text-primary" />
        </div>
      </LayoutShell>
    );
  }

  const { tournament, players, matches, groups, groupMemberships = [], ownerName = '', isOwner = true, isCollaborator = false, isSuperUserViewing = false, playerWinningLegDarts = {}, playerRecordedWinningLegs = {}, tournamentsAttended = {} } = data as any;

  const realPlayers = (players as Player[]).filter((p: any) => !isByePlayer(p));
  const byePlayers = (players as Player[]).filter((p: any) => isByePlayer(p));
  const isPreStart = tournament.status === "NOT_STARTED" && !tournament.isLegacy;
  const targetCapacity = getEffectiveTournamentCapacity(tournament, realPlayers.length);
  const unfilledPositions = Math.max(0, targetCapacity - realPlayers.length);
  const startValidation = validateAttendanceForStart(
    tournament.type,
    tournament.settings as any,
    realPlayers.length,
    targetCapacity,
  );
  const orderedPreStartPlayers = [...realPlayers].sort((a, b) => {
    const seedA = a.seed ?? Number.MAX_SAFE_INTEGER;
    const seedB = b.seed ?? Number.MAX_SAFE_INTEGER;
    if (seedA !== seedB) return seedA - seedB;
    return a.id - b.id;
  });

  const augmentedPlayers = (players as any[]).map((p: any) => ({
    ...p,
    winningLegDarts: playerWinningLegDarts[p.id] ?? null,
    recordedWinningLegs: playerRecordedWinningLegs[p.id] ?? null,
    tournamentsAttended: tournamentsAttended[p.name?.replace(/\s+/g, ' ').toLowerCase().trim()] ?? 0,
  }));

  const handleAddSinglePlayer = async () => {
    const trimmed = newPlayerName.trim();
    if (!trimmed) return;
    setIsAddingPlayer(true);
    try {
      await apiRequest("POST", `/api/tournaments/${tournamentId}/players`, { name: trimmed });
      setNewPlayerName("");
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
      toast({ title: "Player Registered", description: `${trimmed} has been added.` });
    } catch (err: any) {
      toast({ title: "Could not add player", description: err?.message || "Failed to register player.", variant: "destructive" });
    } finally {
      setIsAddingPlayer(false);
    }
  };

  const handleBulkAddPlayers = async () => {
    const names = bulkAddInput.split("\n").map(n => n.trim()).filter(n => n.length > 0);
    if (names.length === 0) return;
    setIsAddingPlayer(true);
    try {
      await apiRequest("POST", `/api/tournaments/${tournamentId}/players/bulk`, {
        players: names.map(name => ({ name })),
        replace: false,
      });
      setBulkAddInput("");
      setIsBulkAddOpen(false);
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
      toast({ title: "Players Added", description: `${names.length} player${names.length === 1 ? "" : "s"} registered.` });
    } catch (err: any) {
      toast({ title: "Could not add players", description: err?.message || "Failed to register players.", variant: "destructive" });
    } finally {
      setIsAddingPlayer(false);
    }
  };

  const handleSwapPlayerSeed = async (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= orderedPreStartPlayers.length) return;
    const current = orderedPreStartPlayers[index];
    const neighbor = orderedPreStartPlayers[targetIdx];
    const currentSeed = current.seed ?? index + 1;
    const neighborSeed = neighbor.seed ?? targetIdx + 1;
    try {
      await Promise.all([
        apiRequest("PATCH", `/api/tournaments/${tournamentId}/players/${current.id}`, { seed: neighborSeed }),
        apiRequest("PATCH", `/api/tournaments/${tournamentId}/players/${neighbor.id}`, { seed: currentSeed }),
      ]);
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
    } catch {
      toast({ title: "Error", description: "Failed to reorder players.", variant: "destructive" });
    }
  };

  const handleStartTournament = async () => {
    setIsStartingTournament(true);
    try {
      const res = await apiRequest("POST", `/api/tournaments/${tournamentId}/start`, {});
      const result = await res.json();
      setIsStartDialogOpen(false);
      setActiveTab("live");
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments"] });
      toast({
        title: "Tournament Started",
        description: result.byeCount > 0
          ? `Started with ${result.realPlayerCount} players and ${result.byeCount} automatic BYE${result.byeCount === 1 ? "" : "s"}.`
          : `Started with ${result.realPlayerCount} players.`,
      });
    } catch (err: any) {
      toast({
        title: "Could not start tournament",
        description: err?.message || "Failed to start tournament.",
        variant: "destructive",
      });
    } finally {
      setIsStartingTournament(false);
    }
  };

  const withSuperUserConfirm = (label: string, fn: () => void) => {
    if (isSuperUserViewing) {
      setSuperUserPendingAction({ label, fn });
    } else {
      fn();
    }
  };

  const handleCopyLink = () => {
    const url = `${window.location.origin}/public/t/${tournament.shareToken}`;
    navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    toast({ title: "Link copied to clipboard" });
  };

  const maxPlayers = targetCapacity;

  const handleBulkUpdate = () => {
    const names = bulkInput.split("\n").map(n => n.trim()).filter(n => n !== "");
    if (names.length < 2) {
      toast({ title: "Validation Error", description: "Need at least 2 players", variant: "destructive" });
      return;
    }
    if (names.length > maxPlayers) {
      toast({ title: "Validation Error", description: `Cannot exceed ${maxPlayers} players (tournament size).`, variant: "destructive" });
      return;
    }

    bulkUpdate({ 
      players: names.map(name => ({ name })), 
      replace: true 
    }, {
      onSuccess: () => {
        toast({ title: "Players Updated", description: `Successfully updated ${names.length} players.` });
        setIsBulkDialogOpen(false);
      }
    });
  };

  const handleDeletePlayer = async (playerId: number) => {
    try {
      await apiRequest("DELETE", `/api/tournaments/${tournamentId}/players/${playerId}`);
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
      toast({ title: "Player Removed", description: "Player has been removed from the tournament." });
    } catch {
      toast({ title: "Error", description: "Failed to remove player.", variant: "destructive" });
    }
  };

  const getPlayer = (id: number | null) => players.find((p: Player) => p.id === id) || null;

  const groupMatchData = (() => {
    const groupMatches = matches.filter((m: any) => m.stage === "GROUP");
    const nonGroupMatches = matches.filter((m: any) => m.stage !== "GROUP" && !isConsolationRound(m.roundKey));

    const byGroup: { group: any; rounds: { roundKey: string; matches: any[] }[] }[] = [];

    if (groups.length > 0) {
      for (const group of groups) {
        const gMatches = groupMatches.filter((m: any) => m.groupId === group.id);
        const roundKeys = Array.from(new Set(gMatches.map((m: any) => m.roundKey))) as string[];
        roundKeys.sort((a: string, b: string) => {
          const numA = parseInt(a.replace("R", "")) || 0;
          const numB = parseInt(b.replace("R", "")) || 0;
          return numA - numB;
        });
        const rounds = roundKeys.map(rk => ({
          roundKey: rk,
          matches: gMatches.filter((m: any) => m.roundKey === rk).sort((a: any, b: any) => a.order - b.order),
        }));
        byGroup.push({ group, rounds });
      }
    }

    const nonGroupRounds: { roundKey: string; matches: any[] }[] = [];
    if (nonGroupMatches.length > 0) {
      const roundOrder: Record<string, number> = { R32: 1, R16: 2, QF: 3, SF: 4, BRONZE: 4.5, F: 5 };
      const roundKeys = Array.from(new Set(nonGroupMatches.map((m: any) => m.roundKey))) as string[];
      roundKeys.sort((a: string, b: string) => (roundOrder[a] || 0) - (roundOrder[b] || 0));
      for (const rk of roundKeys) {
        nonGroupRounds.push({
          roundKey: rk,
          matches: nonGroupMatches.filter((m: any) => m.roundKey === rk).sort((a: any, b: any) => a.order - b.order),
        });
      }
    }

    return { byGroup, nonGroupRounds };
  })();

  const settings = (tournament.settings || {}) as any;
  const ptsWin = settings.pointsForWin ?? 2;
  const ptsLoss = settings.pointsForLoss ?? 0;

  const computeStandings = (playerList: Player[], matchList: typeof matches) => {
    return calcStandings(playerList, matchList, ptsWin, ptsLoss);
  };

  const getRoundDisplayName = (roundKey: string): string => {
    switch (roundKey) {
      case 'QF': return 'Quarter-Finals';
      case 'SF': return 'Semi-Finals';
      case 'BRONZE': return 'Bronze Medal Match';
      case 'F': return 'Final';
      case 'R16': return 'Round of 16';
      case 'R32': return 'Round of 32';
      default: return roundKey;
    }
  };

  const knockoutSlotLabels = (() => {
    const knockoutMatches = matches.filter((m: any) =>
      m.stage === 'KNOCKOUT' &&
      !isConsolationRound(m.roundKey) &&
      m.roundKey !== 'BRONZE',
    );
    if (knockoutMatches.length === 0) return {};

    const sorted = [...knockoutMatches].sort((a: any, b: any) => a.order - b.order);
    const roundKeys = [] as string[];
    for (const m of sorted) {
      if (!roundKeys.includes(m.roundKey)) roundKeys.push(m.roundKey);
    }

    const labels: Record<number, { a: string; b: string }> = {};
    const matchRefs: Record<number, string> = {};

    const bronzeMatch = matches.find((match: any) =>
      match.stage === 'KNOCKOUT' && match.roundKey === 'BRONZE',
    );
    if (bronzeMatch) {
      labels[bronzeMatch.id] = {
        a: 'Loser of Semi Final 1',
        b: 'Loser of Semi Final 2',
      };
    }
    if (groups.length === 0) return labels;

    const firstRoundKey = roundKeys[0];
    const firstRoundMatches = sorted.filter((m: any) => m.roundKey === firstRoundKey);
    const orderedGroups = [...groups].sort((a: any, b: any) => a.id - b.id);
    const slotPairings = getGroupToKnockoutPairings(
      orderedGroups.length,
      firstRoundMatches.length,
      settings,
    );

    firstRoundMatches.forEach((match: any, idx: number) => {
      const pairing = slotPairings[idx];
      labels[match.id] = pairing
        ? {
            a: formatKnockoutSlotLabel(orderedGroups[pairing.aGroupIdx]?.name, pairing.aPos, false),
            b: pairing.bGroupIdx < 0
              ? 'Bye'
              : formatKnockoutSlotLabel(orderedGroups[pairing.bGroupIdx]?.name, pairing.bPos, false),
          }
        : { a: 'TBD', b: 'TBD' };
      matchRefs[match.id] = `${getRoundDisplayName(firstRoundKey)} ${idx + 1}`;
    });

    for (let r = 1; r < roundKeys.length; r++) {
      const prevMatches = sorted.filter((m: any) => m.roundKey === roundKeys[r - 1]);
      const currentMatches = sorted.filter((m: any) => m.roundKey === roundKeys[r]);

      currentMatches.forEach((match: any, idx: number) => {
        const prev1 = prevMatches[idx * 2];
        const prev2 = prevMatches[idx * 2 + 1];

        labels[match.id] = {
          a: prev1 ? `Winner of ${matchRefs[prev1.id]}` : 'TBD',
          b: prev2 ? `Winner of ${matchRefs[prev2.id]}` : 'TBD',
        };
        matchRefs[match.id] = roundKeys[r] === 'F'
          ? 'Final'
          : `${getRoundDisplayName(roundKeys[r])} ${idx + 1}`;
      });
    }

    return labels;
  })();

  const tpMatchData = (() => {
    const tpMatches = matches.filter((m: any) => isConsolationRound(m.roundKey));
    if (tpMatches.length === 0) return [];
    const tpRoundOrder: Record<string, number> = {
      'T34_R16': 1,
      'TP_QF': 2,
      'T34_QF': 2,
      'TP_SF': 3,
      'T34_SF': 3,
      'TP_F': 4,
      'T34_F': 4,
    };
    const roundKeys = Array.from(new Set(tpMatches.map((m: any) => m.roundKey))) as string[];
    roundKeys.sort((a, b) => (tpRoundOrder[a] || 0) - (tpRoundOrder[b] || 0));
    return roundKeys.map(rk => ({
      roundKey: rk,
      matches: tpMatches.filter((m: any) => m.roundKey === rk).sort((a: any, b: any) => a.order - b.order),
    }));
  })();

  const getTpRoundDisplayName = (roundKey: string): string => {
    switch (roundKey) {
      case 'T34_R16': return 'Round of 16';
      case 'TP_QF':
      case 'T34_QF': return 'Quarter-Finals';
      case 'TP_SF':
      case 'T34_SF': return 'Semi-Finals';
      case 'TP_F':
      case 'T34_F': return 'Final';
      default: return roundKey;
    }
  };

  const tpSlotLabels = (() => {
    const labels: Record<number, { a: string; b: string }> = {};
    const tpFirstRound = tpMatchData[0];
    if (!tpFirstRound || groups.length === 0) return labels;
    const matchRefs: Record<number, string> = {};
    const isT34 = isThirdFourthPlaceRound(tpFirstRound.roundKey);
    const orderedGroups = [...groups].sort((a: any, b: any) => a.id - b.id);
    const t34Pairings = isT34
      ? getGroupToKnockoutPairings(orderedGroups.length, tpFirstRound.matches.length, settings)
      : [];
    const fullMatches = orderedGroups.length - tpFirstRound.matches.length;
    tpFirstRound.matches.forEach((match: any, idx: number) => {
      if (isT34) {
        const pairing = t34Pairings[idx];
        labels[match.id] = pairing
          ? {
              a: formatKnockoutSlotLabel(orderedGroups[pairing.aGroupIdx]?.name, pairing.aPos, true),
              b: pairing.bGroupIdx < 0
                ? 'Bye'
                : formatKnockoutSlotLabel(orderedGroups[pairing.bGroupIdx]?.name, pairing.bPos, true),
            }
          : { a: 'TBD', b: 'TBD' };
      } else {
        const isFullMatch = idx < fullMatches;
        const grpA = orderedGroups[isFullMatch ? idx * 2 : fullMatches + idx];
        const grpB = isFullMatch ? orderedGroups[idx * 2 + 1] : undefined;
        labels[match.id] = {
          a: grpA ? `3rd ${grpA.name}` : 'TBD',
          b: grpB ? `3rd ${grpB.name}` : 'Bye',
        };
      }
      matchRefs[match.id] = `${getTpRoundDisplayName(tpFirstRound.roundKey)} ${idx + 1}`;
    });
    for (let r = 1; r < tpMatchData.length; r++) {
      const prevMatches = tpMatchData[r - 1].matches;
      const currentMatches = tpMatchData[r].matches;
      currentMatches.forEach((match: any, idx: number) => {
        const prev1 = prevMatches[idx * 2];
        const prev2 = prevMatches[idx * 2 + 1];
        labels[match.id] = {
          a: prev1 ? `Winner of ${matchRefs[prev1.id]}` : 'TBD',
          b: prev2 ? `Winner of ${matchRefs[prev2.id]}` : 'TBD',
        };
        matchRefs[match.id] = (tpMatchData[r].roundKey === 'TP_F' || tpMatchData[r].roundKey === 'T34_F')
          ? 'Consolation Final'
          : `${getTpRoundDisplayName(tpMatchData[r].roundKey)} ${idx + 1}`;
      });
    }
    return labels;
  })();

  const groupStandings = groups.length > 0
    ? groups.map((group: any) => {
        const memberPlayerIds = groupMemberships
          .filter((gm: any) => gm.groupId === group.id)
          .map((gm: any) => gm.playerId);
        const groupPlayers = augmentedPlayers.filter((p: any) => memberPlayerIds.includes(p.id));
        const groupMatches = matches.filter((m: any) => m.groupId === group.id);
        return {
          group,
          standings: computeStandings(groupPlayers, groupMatches),
        };
      })
    : [{ group: { name: "All Players" }, standings: computeStandings(augmentedPlayers, matches) }];

  const handleResetMatch = async (matchId: number) => {
    try {
      await apiRequest("POST", `/api/tournaments/${tournamentId}/matches/${matchId}/reset`);
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
      setResetMatchTarget(null);
      toast({ title: "Match Reset", description: "The match result has been cleared." });
    } catch {
      toast({ title: "Error", description: "Failed to reset match.", variant: "destructive" });
    }
  };

  const handleCreateMatch = async () => {
    if (!newMatchPlayerA || !newMatchPlayerB) {
      toast({ title: "Error", description: "Both players must be selected", variant: "destructive" });
      return;
    }
    setIsCreatingMatch(true);
    try {
      await apiRequest("POST", `/api/tournaments/${tournamentId}/matches`, {
        playerAId: parseInt(newMatchPlayerA),
        playerBId: parseInt(newMatchPlayerB),
        stage: newMatchStage,
        groupId: newMatchGroupId ? parseInt(newMatchGroupId) : null,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
      toast({ title: "Match Created", description: "The manual match has been added." });
      setIsCreateMatchOpen(false);
      setNewMatchPlayerA("");
      setNewMatchPlayerB("");
    } catch {
      toast({ title: "Error", description: "Failed to create match.", variant: "destructive" });
    } finally {
      setIsCreatingMatch(false);
    }
  };

  const handleDeleteMatch = async (matchId: number) => {
    try {
      await apiRequest("DELETE", `/api/tournaments/${tournamentId}/matches/${matchId}`);
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
      toast({ title: "Match Deleted", description: "Match has been removed." });
    } catch {
      toast({ title: "Error", description: "Failed to delete match.", variant: "destructive" });
    }
  };

  const handleRecalculateMatches = async () => {
    setIsRecalculating(true);
    try {
      await apiRequest("POST", `/api/tournaments/${tournamentId}/matches/recalculate`);
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
      toast({ title: "Matches Recalculated", description: "Group matches have been regenerated based on current group assignments." });
    } catch {
      toast({ title: "Error", description: "Failed to recalculate matches.", variant: "destructive" });
    } finally {
      setIsRecalculating(false);
    }
  };

  const handleUpdateMatchPlayer = async (matchId: number, slot: 'A' | 'B', playerId: number) => {
    try {
      const body = slot === 'A' ? { playerAId: playerId } : { playerBId: playerId };
      await apiRequest("PATCH", `/api/tournaments/${tournamentId}/matches/${matchId}/players`, body);
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
      toast({ title: "Player Updated", description: "Match player has been changed." });
    } catch {
      toast({ title: "Error", description: "Failed to update match player.", variant: "destructive" });
    }
  };

  const handleAssignBoard = async (matchId: number, boardNumber: number | null) => {
    try {
      await apiRequest("PATCH", `/api/tournaments/${tournamentId}/matches/${matchId}/board`, { boardNumber });
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
      toast({ title: boardNumber ? `Sent to Board ${boardNumber}` : "Default board restored" });
    } catch (error) {
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to assign board.",
        variant: "destructive",
      });
    }
  };

  const allSortedGroups = [...groups].sort((a: any, b: any) => a.name.localeCompare(b.name));
  const validBoardRotation = settings.groupScheduleMode === 'board_rotation' &&
    Number.isInteger(settings.numberOfBoards) &&
    settings.numberOfBoards > 0 &&
    allSortedGroups.length === settings.numberOfBoards * 2;
  const sortedGroupsForBoards = validBoardRotation
    ? Array.from(
        { length: settings.numberOfBoards as number },
        (_, index) => allSortedGroups[index % allSortedGroups.length],
      )
    : allSortedGroups;
  const numBoards = groups.length > 0
    ? (validBoardRotation ? settings.numberOfBoards as number : groups.length)
    : Math.max(
        1,
        Number.isInteger(settings.numBoards) ? settings.numBoards : 0,
        ...matches
          .filter((match: any) => match.stage !== 'GROUP')
          .reduce((roundCounts: Map<string, number>, match: any) => {
            const key = `${match.stage}:${match.roundKey}`;
            roundCounts.set(key, (roundCounts.get(key) || 0) + 1);
            return roundCounts;
          }, new Map<string, number>())
          .values(),
      );
  const getNaturalBoardNumber = (groupId: number | null) => {
    if (!groupId) return null;
    const idx = allSortedGroups.findIndex((group: any) => group.id === groupId);
    return idx < 0 ? null : validBoardRotation ? Math.floor(idx / 2) + 1 : idx + 1;
  };
  const getCurrentBoardNumber = (match: any) =>
    match.boardNumber ?? match.effectiveBoardNumber ??
    (match.stage === 'GROUP' ? getNaturalBoardNumber(match.groupId) : null);
  const groupStageProgress = getGroupStageProgress(matches);
  const renderKnockoutBoardControl = (
    match: any,
    playerAName: string,
    playerBName: string,
    bracketName: string,
  ) => {
    const currentBoardNumber = getCurrentBoardNumber(match);
    if (match.status !== "PENDING" || !groupStageProgress.isComplete) {
      return currentBoardNumber ? (
        <Badge variant="outline" className="text-xs gap-1">
          <Monitor className="w-3 h-3" /> Board {currentBoardNumber}
        </Badge>
      ) : null;
    }
    if (numBoards <= 1 || !match.playerAId || !match.playerBId) {
      return currentBoardNumber ? (
        <Badge variant="outline" className="text-xs gap-1">
          <Monitor className="w-3 h-3" /> Board {currentBoardNumber}
        </Badge>
      ) : null;
    }

    return (
      <Select
        value={currentBoardNumber ? String(currentBoardNumber) : "default"}
        onValueChange={(value) => {
          const board = value === "default" ? null : parseInt(value, 10);
          setPendingBoardAssign({
            matchId: match.id,
            boardNumber: board,
            playerAName,
            playerBName,
            groupName: bracketName,
          });
        }}
      >
        <SelectTrigger
          className="h-7 w-auto text-xs gap-1 px-2 border-green-400 text-green-600"
          onClick={(event) => event.stopPropagation()}
          data-testid={`select-board-${match.id}`}
        >
          <Monitor className="w-3 h-3" />
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="default">Default</SelectItem>
          {Array.from({ length: numBoards }, (_, index) => index + 1).map(board => (
            <SelectItem key={board} value={String(board)}>Board {board}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  };

  const renderGroupMatches = () => (
    <div className="space-y-8">
      {groupMatchData.byGroup.map(({ group, rounds }) => (
        <div key={group.id} className="space-y-4">
          <h2 className="text-xl font-bold text-primary" data-testid={`group-header-${group.id}`}>{group.name}</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {rounds.map(({ roundKey, matches: roundMatches }) => (
              <Card key={roundKey} className="overflow-hidden" data-testid={`round-card-${group.id}-${roundKey}`}>
                <div className="bg-primary px-4 py-2 flex items-center justify-between">
                  <span className="text-primary-foreground font-bold text-sm">
                    Round {roundKey.replace("R", "")}
                  </span>
                </div>
                        <CardContent className="p-3 space-y-2">
                          {roundMatches.map((match: any) => {
                            const playerA = getPlayer(match.playerAId);
                            const playerB = getPlayer(match.playerBId);
                            return (
                              <div
                                key={match.id}
                                onClick={() => withSuperUserConfirm('enter or edit scores for this match', () => setSelectedMatch(match))}
                                className={cn(
                                  "rounded-lg border p-3 cursor-pointer transition-all hover:shadow-md hover:border-primary/50",
                                  match.status === 'COMPLETED' ? "bg-muted/30" : "bg-card"
                                )}
                                data-testid={`match-card-${match.id}`}
                              >
                                <div className="flex items-center justify-between">
                                  <div className="flex-1 space-y-2">
                                    <div className={cn(
                                      "text-base font-bold",
                                      match.status === 'COMPLETED' && match.winnerId === playerA?.id && "text-primary font-black"
                                    )}>
                                      {playerA?.name || "TBD"}
                                    </div>
                                    <div className={cn(
                                      "text-base font-bold",
                                      match.status === 'COMPLETED' && match.winnerId === playerB?.id && "text-primary font-black"
                                    )}>
                                      {playerB?.name || "TBD"}
                                    </div>
                                  </div>
                                  <div className="flex flex-col items-center gap-2 ml-4">
                                    <div className={cn(
                                      "w-8 h-8 flex items-center justify-center rounded text-base font-black",
                                      match.status === 'COMPLETED' && match.scoreA! > match.scoreB! ? "bg-primary text-primary-foreground" : "bg-muted"
                                    )}>
                                      {match.scoreA || 0}
                                    </div>
                                    <div className={cn(
                                      "w-8 h-8 flex items-center justify-center rounded text-base font-black",
                                      match.status === 'COMPLETED' && match.scoreB! > match.scoreA! ? "bg-primary text-primary-foreground" : "bg-muted"
                                    )}>
                                      {match.scoreB || 0}
                                    </div>
                                  </div>
                                </div>
                                <div className="flex items-center justify-between mt-3">
                                  <div className="flex-1">
                                    <InlineScorerEdit
                                      matchId={match.id}
                                      tournamentId={tournamentId}
                                      currentName={match.scorerName || null}
                                      isLegacy={tournament.isLegacy || false}
                                    />
                                  </div>
                                  <div className="flex items-center gap-2">
                                    {match.status === 'PENDING' && numBoards > 1 && match.playerAId && match.playerBId && (
                                      <Select
                                        value={getCurrentBoardNumber(match) ? String(getCurrentBoardNumber(match)) : "default"}
                                        onValueChange={(val) => {
                                          const bn = val === "default" ? null : parseInt(val);
                                          const gName = groups.find((g: any) => g.id === match.groupId)?.name || 'Group';
                                          setPendingBoardAssign({
                                            matchId: match.id,
                                            boardNumber: bn,
                                            playerAName: playerA?.name || 'TBD',
                                            playerBName: playerB?.name || 'TBD',
                                            groupName: gName,
                                          });
                                        }}
                                      >
                                        <SelectTrigger
                                          className={cn(
                                            "h-7 w-auto text-xs gap-1 px-2",
                                            match.boardNumber && match.boardNumber !== getNaturalBoardNumber(match.groupId)
                                              ? "border-orange-400 text-orange-600"
                                              : match.boardNumber
                                                ? "border-green-400 text-green-600"
                                                : ""
                                          )}
                                          onClick={(e) => e.stopPropagation()}
                                          data-testid={`select-board-${match.id}`}
                                        >
                                          <Monitor className="w-3 h-3" />
                                          <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                          <SelectItem value="default">Default</SelectItem>
                                          {Array.from({ length: numBoards }, (_, i) => i + 1).map((bn) => (
                                            <SelectItem key={bn} value={String(bn)}>Board {bn}</SelectItem>
                                          ))}
                                        </SelectContent>
                                      </Select>
                                    )}
                                    {match.boardNumber && match.boardNumber !== getNaturalBoardNumber(match.groupId) && match.status !== 'PENDING' && (
                                      <Badge variant="outline" className="text-xs text-orange-600 border-orange-300 gap-1">
                                        <Monitor className="w-3 h-3" /> Board {match.boardNumber}
                                      </Badge>
                                    )}
                                    {match.status === 'COMPLETED' && !tournament.isLegacy && (
                                      <Button
                                        size="icon"
                                        variant="ghost"
                                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          withSuperUserConfirm('reset this match', () => setResetMatchTarget(match));
                                        }}
                                        data-testid={`button-reset-match-${match.id}`}
                                        title="Reset Match"
                                      >
                                        <RefreshCw className="w-4 h-4" />
                                      </Button>
                                    )}
                                  </div>
                                </div>
                                {match.status === 'COMPLETED' && (
                                  <AdminMatchStats
                                    matchId={match.id}
                                    playerAName={playerA?.name || "TBD"}
                                    playerBName={playerB?.name || "TBD"}
                                  />
                                )}
                              </div>
                            );
                          })}
                        </CardContent>
              </Card>
            ))}
          </div>
        </div>
      ))}
    </div>
  );

  const renderKnockoutMatches = () => (
    <div className="space-y-8">
      {groupMatchData.nonGroupRounds.map(({ roundKey, matches: roundMatches }, roundIdx) => (
        <div key={roundKey} className="space-y-4">
          <h2 className="text-xl font-bold text-primary" data-testid={`knockout-round-header-${roundKey}`}>
            {getRoundDisplayName(roundKey)}
          </h2>
          <div className={cn(
            "grid gap-4",
            roundMatches.length === 1 ? "grid-cols-1 max-w-md mx-auto" : "grid-cols-1 md:grid-cols-2"
          )}>
            {roundMatches.map((match: any, matchIdx: number) => {
              const playerA = getPlayer(match.playerAId);
              const playerB = getPlayer(match.playerBId);
              const slotLabel = knockoutSlotLabels[match.id];
              const isBye = match.status === 'COMPLETED' && Boolean(match.playerAId) !== Boolean(match.playerBId);
              const labelA = playerA?.name || (isBye ? 'Bye' : slotLabel?.a || 'TBD');
              const labelB = playerB?.name || (isBye ? 'Bye' : slotLabel?.b || 'TBD');
              const isEditingThis = editingKnockoutMatchId === match.id && tournament.isLegacy;
              const isBronzeMedalMatch = roundKey === 'BRONZE';

              return (
                <Card
                  key={match.id}
                  onClick={() => { if (!isEditingThis) withSuperUserConfirm('enter or edit scores for this match', () => setSelectedMatch(match)); }}
                  className={cn(
                    "overflow-hidden cursor-pointer transition-all hover:shadow-md hover:border-primary/50",
                    match.status === 'COMPLETED' ? "bg-muted/30" : "bg-card"
                  )}
                  data-testid={isBronzeMedalMatch ? `match-card-bronze-${match.id}` : `match-card-${match.id}`}
                >
                  <div className={cn("px-4 py-2 flex items-center justify-between gap-2", isBronzeMedalMatch ? "bg-orange-800" : "bg-primary")}>
                    <span className={cn("font-bold text-sm", isBronzeMedalMatch ? "text-white" : "text-primary-foreground")}>
                      {isBronzeMedalMatch
                        ? 'Bronze Medal Match'
                        : roundKey === 'F' ? 'Final' : `${getRoundDisplayName(roundKey)} ${matchIdx + 1}`}
                    </span>
                    {match.status === 'COMPLETED' && (
                      <Badge variant="secondary" className="text-xs">Completed</Badge>
                    )}
                  </div>
                  <CardContent className="p-3">
                    <div className="flex items-center justify-between">
                      <div className="flex-1 space-y-2">
                        <div className={cn(
                          "text-base font-bold",
                          match.status === 'COMPLETED' && match.winnerId === match.playerAId && match.playerAId && "text-primary font-black"
                        )}>
                          {isEditingThis ? (
                            <Select
                              value={match.playerAId?.toString() || ""}
                              onValueChange={(val) => handleUpdateMatchPlayer(match.id, 'A', parseInt(val))}
                            >
                              <SelectTrigger className="h-8" onClick={(e) => e.stopPropagation()} data-testid={`select-knockout-player-a-${match.id}`}>
                                <SelectValue placeholder="Select player" />
                              </SelectTrigger>
                              <SelectContent>
                                {players.map((p: Player) => (
                                  <SelectItem key={p.id} value={p.id.toString()}>{p.name}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          ) : labelA}
                        </div>
                        <div className={cn(
                          "text-base font-bold",
                          match.status === 'COMPLETED' && match.winnerId === match.playerBId && match.playerBId && "text-primary font-black"
                        )}>
                          {isEditingThis ? (
                            <Select
                              value={match.playerBId?.toString() || ""}
                              onValueChange={(val) => handleUpdateMatchPlayer(match.id, 'B', parseInt(val))}
                            >
                              <SelectTrigger className="h-8" onClick={(e) => e.stopPropagation()} data-testid={`select-knockout-player-b-${match.id}`}>
                                <SelectValue placeholder="Select player" />
                              </SelectTrigger>
                              <SelectContent>
                                {players.map((p: Player) => (
                                  <SelectItem key={p.id} value={p.id.toString()}>{p.name}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          ) : labelB}
                        </div>
                      </div>
                      <div className="flex flex-col items-center gap-2 ml-4">
                        <div className={cn(
                          "w-8 h-8 flex items-center justify-center rounded text-base font-black",
                          match.status === 'COMPLETED' && match.scoreA > match.scoreB ? "bg-primary text-primary-foreground" : "bg-muted"
                        )}>
                          {match.scoreA || 0}
                        </div>
                        <div className={cn(
                          "w-8 h-8 flex items-center justify-center rounded text-base font-black",
                          match.status === 'COMPLETED' && match.scoreB > match.scoreA ? "bg-primary text-primary-foreground" : "bg-muted"
                        )}>
                          {match.scoreB || 0}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center justify-between mt-3">
                      <div className="flex-1">
                        <InlineScorerEdit
                          matchId={match.id}
                          tournamentId={tournamentId}
                          currentName={match.scorerName || null}
                          isLegacy={tournament.isLegacy || false}
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        {renderKnockoutBoardControl(match, labelA, labelB, "Main knockout")}
                        {match.status === 'COMPLETED' && !tournament.isLegacy && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-8 w-8 text-muted-foreground hover:text-destructive"
                            onClick={(e) => {
                              e.stopPropagation();
                              withSuperUserConfirm('reset this match', () => setResetMatchTarget(match));
                            }}
                            data-testid={`button-reset-knockout-${match.id}`}
                            title="Reset Match"
                          >
                            <RefreshCw className="w-4 h-4" />
                          </Button>
                        )}
                      </div>
                    </div>
                    {match.status === 'COMPLETED' && (
                      <AdminMatchStats
                        matchId={match.id}
                        playerAName={labelA}
                        playerBName={labelB}
                      />
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      ))}
      {groupMatchData.nonGroupRounds.length === 0 && (
        <div className="text-center py-12 text-muted-foreground">
          <p className="text-lg font-medium">Knockout stage not yet generated</p>
          <p className="text-sm mt-1">Complete the group stage to advance players to the knockout rounds.</p>
        </div>
      )}
    </div>
  );

  const renderThirdPlaceMatches = () => (
    <div className="space-y-8">
      {tpMatchData.map(({ roundKey, matches: roundMatches }, roundIdx) => (
        <div key={roundKey} className="space-y-4">
          <h2 className="text-xl font-bold text-primary" data-testid={`tp-round-header-${roundKey}`}>
            {getTpRoundDisplayName(roundKey)}
          </h2>
          <div className={cn(
            "grid gap-4",
            roundMatches.length === 1 ? "grid-cols-1 max-w-md mx-auto" : "grid-cols-1 md:grid-cols-2"
          )}>
            {roundMatches.map((match: any, matchIdx: number) => {
              const playerA = getPlayer(match.playerAId);
              const playerB = getPlayer(match.playerBId);
              const slotLabel = tpSlotLabels[match.id];
              const isBye = match.status === 'COMPLETED' && Boolean(match.playerAId) !== Boolean(match.playerBId);
              const labelA = playerA?.name || (isBye ? 'Bye' : slotLabel?.a || 'TBD');
              const labelB = playerB?.name || (isBye ? 'Bye' : slotLabel?.b || 'TBD');
              return (
                <Card
                  key={match.id}
                  onClick={() => withSuperUserConfirm('enter or edit scores for this match', () => setSelectedMatch(match))}
                  className={cn(
                    "overflow-hidden cursor-pointer transition-all hover:shadow-md hover:border-primary/50",
                    match.status === 'COMPLETED' ? "bg-muted/30" : "bg-card"
                  )}
                  data-testid={`match-card-tp-${match.id}`}
                >
                  <div className="bg-amber-600 px-4 py-2 flex items-center justify-between gap-2">
                    <span className="text-white font-bold text-sm">
                      {roundKey === 'TP_F'
                        ? '3rd Place Final'
                        : roundKey === 'T34_F'
                          ? '3rd & 4th Place Final'
                          : `${getTpRoundDisplayName(roundKey)} ${matchIdx + 1}`}
                    </span>
                    {match.status === 'COMPLETED' && (
                      <Badge variant="secondary" className="text-xs">Completed</Badge>
                    )}
                  </div>
                  <CardContent className="p-3">
                    <div className="flex items-center justify-between">
                      <div className="flex-1 space-y-2">
                        <div className={cn(
                          "text-base font-bold",
                          match.status === 'COMPLETED' && match.winnerId === match.playerAId && match.playerAId && "text-primary font-black"
                        )}>
                          {labelA}
                        </div>
                        <div className={cn(
                          "text-base font-bold",
                          match.status === 'COMPLETED' && match.winnerId === match.playerBId && match.playerBId && "text-primary font-black"
                        )}>
                          {labelB}
                        </div>
                      </div>
                      <div className="flex flex-col items-center gap-2 ml-4">
                        <div className={cn(
                          "w-8 h-8 flex items-center justify-center rounded text-base font-black",
                          match.status === 'COMPLETED' && match.scoreA > match.scoreB ? "bg-primary text-primary-foreground" : "bg-muted"
                        )}>
                          {match.scoreA || 0}
                        </div>
                        <div className={cn(
                          "w-8 h-8 flex items-center justify-center rounded text-base font-black",
                          match.status === 'COMPLETED' && match.scoreB > match.scoreA ? "bg-primary text-primary-foreground" : "bg-muted"
                        )}>
                          {match.scoreB || 0}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center justify-between mt-3">
                      <div className="flex-1">
                        <InlineScorerEdit
                          matchId={match.id}
                          tournamentId={tournamentId}
                          currentName={match.scorerName || null}
                          isLegacy={tournament.isLegacy || false}
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        {renderKnockoutBoardControl(match, labelA, labelB, "3rd Place Consolation")}
                        {match.status === 'COMPLETED' && !tournament.isLegacy && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-8 w-8 text-muted-foreground hover:text-destructive"
                            onClick={(e) => {
                              e.stopPropagation();
                              withSuperUserConfirm('reset this match', () => setResetMatchTarget(match));
                            }}
                            data-testid={`button-reset-tp-${match.id}`}
                            title="Reset Match"
                          >
                            <RefreshCw className="w-4 h-4" />
                          </Button>
                        )}
                      </div>
                    </div>
                    {match.status === 'COMPLETED' && (
                      <AdminMatchStats
                        matchId={match.id}
                        playerAName={labelA}
                        playerBName={labelB}
                      />
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      ))}
      {tpMatchData.length === 0 && (
        <div className="text-center py-12 text-muted-foreground">
          <p className="text-lg font-medium">3rd place bracket not yet generated</p>
          <p className="text-sm mt-1">Complete the group stage to populate the consolation bracket.</p>
        </div>
      )}
    </div>
  );

  const isMultiStage = tournament.type === 'MULTI_STAGE';
  const liveMatches = matches.filter((m: any) => m.status === 'IN_PROGRESS');
  const hasThirdPlaceBracket = isMultiStage && settings.enableThirdPlaceBracket === true;
  const hasThirdAndFourthPlaceBracket = isMultiStage && settings.enableThirdAndFourthPlaceBracket === true;
  const hasConsolationBracket = hasThirdPlaceBracket || hasThirdAndFourthPlaceBracket;
  const consolationTitle = hasThirdAndFourthPlaceBracket ? "3rd & 4th Place" : "3rd Place";
  const tabCount = 4 + (isMultiStage ? 1 : 0) + (hasConsolationBracket ? 1 : 0);

  const matchesByOrder = [...matches].sort((a: any, b: any) => (a.order ?? 0) - (b.order ?? 0));

  const firstWaveR16Done = (() => {
    if (!hasThirdPlaceBracket) return true;
    const nbBoards = (settings.numberOfBoards as number) || 0;
    if (nbBoards < 2) return true;
    // Once any TP match has started or finished, the bracket is already running — no need to gate further
    const tpStarted = matchesByOrder.some((m: any) =>
      String(m.roundKey).startsWith('TP_') && (m.status === 'IN_PROGRESS' || m.status === 'COMPLETED')
    );
    if (tpStarted) return true;
    // Gate: wait until the first wave of main KO (all boards 1..N) is fully complete before allowing TP to show
    const mainKo = matchesByOrder.filter((m: any) => m.stage === 'KNOCKOUT' && !String(m.roundKey).startsWith('TP_'));
    const firstRoundKey = mainKo[0]?.roundKey;
    if (!firstRoundKey) return true;
    const firstWave = mainKo.filter((m: any) => m.roundKey === firstRoundKey && m.boardNumber && m.boardNumber <= nbBoards);
    return firstWave.length > 0 && firstWave.every((m: any) => m.status === 'COMPLETED');
  })();

  const boardSlots = sortedGroupsForBoards.map((group: any, idx: number) => {
    const boardNum = idx + 1;
    const activeMatch = matchesByOrder.find((m: any) =>
      m.status === 'IN_PROGRESS' &&
      getCurrentBoardNumber(m) === boardNum
    ) || null;
    const nextMatch = !activeMatch
      ? selectBoardPendingQueue(matchesByOrder, {
          boardNumber: boardNum,
          naturalGroupId: group.id,
          isBoardRotation: validBoardRotation,
          knockoutUnlocked: groupStageProgress.isComplete,
          getEffectiveBoard: getCurrentBoardNumber,
          isAllowed: (m: any) => !(String(m.roundKey).startsWith('TP_') && !firstWaveR16Done),
        }).nextUpMatch
      : null;
    return { boardNum, group, activeMatch, isLive: !!activeMatch, nextMatch };
  });

  return (
    <LayoutShell>
      <div className="space-y-8">
        {/* Header Section */}
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-3xl font-display font-bold tracking-tight">{tournament.name}</h1>
              <Badge variant="secondary" className="text-sm font-medium">
                {tournament.type}
              </Badge>
              {tournament.isLegacy && (
                <Badge variant="outline" className="text-sm font-medium bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-900/30 dark:text-amber-400 dark:border-amber-800">
                  Legacy
                </Badge>
              )}
            </div>
            {tournament.leagueId && (() => {
              const league = leaguesList.find((l: any) => l.id === tournament.leagueId);
              return league ? (
                <p className="flex items-center gap-1.5 mt-1 text-base font-medium text-muted-foreground" data-testid="text-tournament-league">
                  <Medal className="w-4 h-4 text-primary" />
                  {league.name}
                </p>
              ) : null;
            })()}
            {isCollaborator && (
              <div className="mt-4 flex items-center gap-2 px-3 py-2.5 rounded-lg bg-primary/5 border border-primary/20 text-sm text-muted-foreground">
                <UserCheck className="w-4 h-4 text-primary shrink-0" />
                <span>You are a <span className="font-medium text-foreground">collaborator</span> on this tournament, owned by <span className="font-medium text-foreground">{ownerName}</span>.</span>
              </div>
            )}
          </div>
          <div className="flex flex-col sm:flex-row items-center gap-3">
            <Button
              variant="outline"
              className="w-full sm:w-auto gap-2 shadow-sm"
              onClick={() => setIsDevicesDialogOpen(true)}
              data-testid="button-tablet-scoring"
            >
              <TabletSmartphone className="w-4 h-4" />
              Tablet Scoring
            </Button>
            <Button
              variant="outline"
              className="w-full sm:w-auto gap-2 shadow-sm"
              onClick={() => setIsShareDialogOpen(true)}
              data-testid="button-share-public"
            >
              <Share2 className="w-4 h-4" />
              Share Public Page
            </Button>
            <Button
              variant="outline"
              className="w-full sm:w-auto gap-2 shadow-sm"
              onClick={() => setIsSettingsDialogOpen(true)}
              data-testid="button-tournament-settings"
            >
              <Settings className="w-4 h-4" />
              Settings & Features
            </Button>
          </div>
        </div>

        {isPreStart && (
          <Card className="border-primary/30 bg-primary/5" data-testid="banner-prestart-tournament">
            <CardContent className="py-4 px-5 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge variant="outline" className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 font-semibold">
                    Pre-Start Setup
                  </Badge>
                  <span className="text-sm font-semibold text-foreground" data-testid="text-prestart-capacity-pill">
                    {realPlayers.length} / {targetCapacity} Players Registered
                  </span>
                  {unfilledPositions > 0 && (
                    <span className="text-xs text-muted-foreground">
                      ({unfilledPositions} unfilled → {unfilledPositions} automatic BYE{unfilledPositions === 1 ? "" : "s"} if started now)
                    </span>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  Register players in the Players tab or edit format settings anytime before starting. No matches or boards are assigned until you click Start Tournament.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0 w-full md:w-auto">
                <Button
                  size="sm"
                  className="gap-2 w-full md:w-auto"
                  onClick={() => setIsStartDialogOpen(true)}
                  disabled={!startValidation.ok}
                  data-testid="button-open-start-tournament"
                >
                  <Play className="w-4 h-4" />
                  Start Tournament
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        <Dialog open={isStartDialogOpen} onOpenChange={setIsStartDialogOpen}>
          <DialogContent className="sm:max-w-[460px]" data-testid="dialog-start-tournament">
            <DialogHeader>
              <DialogTitle>Start Tournament?</DialogTitle>
              <DialogDescription>
                Review attendance and automatic BYE allocations before generating final groups and fixtures.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 py-2">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-lg border p-3 bg-muted/30">
                  <p className="text-xs text-muted-foreground">Capacity</p>
                  <p className="text-xl font-bold" data-testid="text-start-summary-capacity">{targetCapacity}</p>
                </div>
                <div className="rounded-lg border p-3 bg-muted/30">
                  <p className="text-xs text-muted-foreground">Registered</p>
                  <p className="text-xl font-bold text-green-600 dark:text-green-400" data-testid="text-start-summary-real">{realPlayers.length}</p>
                </div>
                <div className="rounded-lg border p-3 bg-muted/30">
                  <p className="text-xs text-muted-foreground">Required BYEs</p>
                  <p className="text-xl font-bold text-amber-600 dark:text-amber-400" data-testid="text-start-summary-byes">{unfilledPositions}</p>
                </div>
              </div>
              {unfilledPositions > 0 ? (
                <p className="text-xs text-muted-foreground rounded-lg border border-amber-500/30 bg-amber-50/50 dark:bg-amber-950/20 p-3">
                  {unfilledPositions} BYE placeholder{unfilledPositions === 1 ? "" : "s"} will be distributed evenly across groups. All real-player vs BYE fixtures will be automatically completed using the configured match format before real play begins.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground rounded-lg border bg-muted/20 p-3">
                  Full attendance reached ({realPlayers.length} / {targetCapacity}). No BYE placeholders are required.
                </p>
              )}
              {!startValidation.ok && (
                <p className="text-xs text-destructive font-medium">{startValidation.message}</p>
              )}
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setIsStartDialogOpen(false)}>Cancel</Button>
              <Button
                onClick={handleStartTournament}
                disabled={isStartingTournament || !startValidation.ok}
                className="gap-2"
                data-testid="button-confirm-start-tournament"
              >
                {isStartingTournament ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                Confirm &amp; Start
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Tabs value={activeTab ?? (isPreStart ? "players" : "live")} onValueChange={setActiveTab} className="space-y-6">
          <TabsList className={cn("grid w-full", tabCount === 6 ? "lg:w-[720px] grid-cols-6" : tabCount === 5 ? "lg:w-[600px] grid-cols-5" : "lg:w-[600px] grid-cols-4")}>
            <TabsTrigger value="live" data-testid="tab-live" className="gap-1.5">
              <Radio className="w-3.5 h-3.5" />
              Live
              {liveMatches.length > 0 && (
                <span className="ml-1 w-5 h-5 rounded-full bg-green-500 text-white text-xs flex items-center justify-center font-bold">
                  {liveMatches.length}
                </span>
              )}
            </TabsTrigger>
            {isMultiStage ? (
              <>
                <TabsTrigger value="groups" data-testid="tab-groups">Groups</TabsTrigger>
                <TabsTrigger value="standings" data-testid="tab-standings">Standings</TabsTrigger>
                <TabsTrigger value="knockout" data-testid="tab-knockout">Knockout</TabsTrigger>
                {hasConsolationBracket && (
                  <TabsTrigger value="third-place" data-testid="tab-third-place">{consolationTitle}</TabsTrigger>
                )}
              </>
            ) : tournament.type === 'ROUND_ROBIN' ? (
              <>
                <TabsTrigger value="groups" data-testid="tab-groups">Matches</TabsTrigger>
                <TabsTrigger value="standings" data-testid="tab-standings">Standings</TabsTrigger>
              </>
            ) : (
              <TabsTrigger value="knockout" data-testid="tab-knockout">Matches</TabsTrigger>
            )}
            <TabsTrigger value="players" data-testid="tab-players">Players</TabsTrigger>
          </TabsList>

          <TabsContent value="live" className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {boardSlots.map(({ boardNum, group, activeMatch, isLive, nextMatch }) => {
                if (!isLive || !activeMatch) {
                  const nextPlayerA = nextMatch ? getPlayer(nextMatch.playerAId) : null;
                  const nextPlayerB = nextMatch ? getPlayer(nextMatch.playerBId) : null;
                  return (
                    <Card key={`board-${boardNum}`} className="border-2 border-dashed border-muted-foreground/30" data-testid={`board-slot-waiting-${boardNum}`}>
                      <CardHeader className="bg-muted/30 border-b py-2.5 px-4">
                        <CardTitle className="text-sm flex items-center gap-2 text-muted-foreground">
                          <span className="w-2.5 h-2.5 bg-muted-foreground/30 rounded-full" />
                          Board {boardNum} — {group.name}
                          {nextMatch && (
                            <div className="flex items-center gap-1.5 ml-auto">
                              {isConsolationRound(nextMatch.roundKey) && (
                                <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-amber-500 text-amber-600 dark:text-amber-400">
                                  {isThirdFourthPlaceRound(nextMatch.roundKey) ? "3rd & 4th Place" : "3rd Place"}
                                </Badge>
                              )}
                              {nextMatch.roundKey === 'BRONZE' && (
                                <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-orange-700 text-orange-800 dark:text-orange-300">Bronze Medal</Badge>
                              )}
                              <span className="text-xs">Next Up</span>
                            </div>
                          )}
                        </CardTitle>
                      </CardHeader>
                      <CardContent className="py-8 text-center">
                        {nextMatch ? (
                          <div className="flex flex-col items-center gap-3">
                            <div className="text-xl font-black flex items-center gap-3">
                              <span className={cn(!nextPlayerA && "text-muted-foreground/60 font-normal")}>{nextPlayerA?.name || "TBD"}</span>
                              <span className="text-muted-foreground text-sm font-medium">vs</span>
                              <span className={cn(!nextPlayerB && "text-muted-foreground/60 font-normal")}>{nextPlayerB?.name || "TBD"}</span>
                            </div>
                            {nextMatch.scorerName && (
                              <p className="text-[11px] text-muted-foreground" data-testid={`board-slot-next-scorer-${boardNum}`}>
                                Scorer: {nextMatch.scorerName}
                              </p>
                            )}
                          </div>
                        ) : (
                          <>
                            <Loader2 className="w-8 h-8 text-muted-foreground/40 mx-auto mb-3 animate-spin" />
                            <p className="text-muted-foreground font-medium">Waiting for match to start</p>
                          </>
                        )}
                      </CardContent>
                    </Card>
                  );
                }

                const match = activeMatch;
                const live = liveScorings.get(match.id);
                const playerA = getPlayer(match.playerAId);
                const playerB = getPlayer(match.playerBId);
                const isTPMatch = isConsolationRound(match.roundKey);
                const isBronzeMedalMatch = match.roundKey === 'BRONZE';
                const headerLabel = match.stage === 'GROUP'
                  ? `Board ${boardNum} — ${group.name}`
                  : isBronzeMedalMatch ? `Board ${boardNum} — Bronze Medal Match`
                  : match.roundKey === 'R16' ? `Board ${boardNum} — Round of 16`
                  : match.roundKey === 'QF' ? `Board ${boardNum} — Quarter Final`
                  : match.roundKey === 'SF' ? `Board ${boardNum} — Semi Final`
                  : match.roundKey === 'F' ? `Board ${boardNum} — Final`
                  : match.roundKey === 'TP_QF' ? `Board ${boardNum} — 3rd Place QF`
                  : match.roundKey === 'TP_SF' ? `Board ${boardNum} — 3rd Place SF`
                  : match.roundKey === 'TP_F' ? `Board ${boardNum} — 3rd Place Final`
                  : match.roundKey === 'T34_R16' ? `Board ${boardNum} — 3rd & 4th Place R16`
                  : match.roundKey === 'T34_QF' ? `Board ${boardNum} — 3rd & 4th Place QF`
                  : match.roundKey === 'T34_SF' ? `Board ${boardNum} — 3rd & 4th Place SF`
                  : match.roundKey === 'T34_F' ? `Board ${boardNum} — 3rd & 4th Place Final`
                  : `Board ${boardNum}`;

                return (
                  <Card key={match.id} className={cn("border-2 shadow-xl overflow-hidden", isTPMatch ? "border-amber-500" : isBronzeMedalMatch ? "border-orange-800" : "border-primary")} data-testid={`board-slot-live-${boardNum}`}>
                    <CardHeader className={cn("border-b py-2.5 px-4", isTPMatch ? "bg-amber-500/10" : isBronzeMedalMatch ? "bg-orange-700/10" : "bg-primary/10")}>
                      <CardTitle className="text-sm flex items-center gap-2">
                        <span className="w-2.5 h-2.5 bg-green-500 rounded-full animate-pulse" />
                        {headerLabel}
                        {isTPMatch && (
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-amber-500 text-amber-600 dark:text-amber-400 ml-0.5">
                            {isThirdFourthPlaceRound(match.roundKey) ? "3rd & 4th Place" : "3rd Place"}
                          </Badge>
                        )}
                        {isBronzeMedalMatch && (
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-orange-700 text-orange-800 dark:text-orange-300 ml-0.5">Bronze Medal</Badge>
                        )}
                        {live && (
                          <span className="text-xs text-muted-foreground ml-auto">
                            Leg {live.legsWonA + live.legsWonB + 1} / Best of {live.bestOf}
                          </span>
                        )}
                      </CardTitle>
                      {live && (
                        <div className="flex items-center justify-between mt-2">
                          <span className="truncate max-w-[38%] text-xl font-black">{live.playerAName || playerA?.name || 'TBD'}</span>
                          <span className={cn("font-black font-mono shrink-0 px-3 text-2xl tabular-nums", isTPMatch ? "text-amber-500" : isBronzeMedalMatch ? "text-orange-800 dark:text-orange-300" : "text-primary")}>
                            {live.legsWonA} — {live.legsWonB}
                          </span>
                          <span className="truncate max-w-[38%] text-right text-xl font-black">{live.playerBName || playerB?.name || 'TBD'}</span>
                        </div>
                      )}
                    </CardHeader>
                    <CardContent className="pt-3 pb-4 px-4 space-y-3">
                      {live ? (
                        <>
                          {live.lastLegResult && (
                            <div className={cn("rounded-lg border px-3 py-2 text-center", isTPMatch ? "bg-amber-500/10 border-amber-500/30" : "bg-primary/10 border-primary/30")}>
                              <p className={cn("text-xs font-bold uppercase tracking-wider mb-0.5", isTPMatch ? "text-amber-600 dark:text-amber-400" : "text-primary")}>Leg Won</p>
                              <p className="text-sm font-black truncate">{live.lastLegResult.winnerName}</p>
                              {live.lastLegResult.checkout > 0 && (
                                <p className="text-xs text-muted-foreground mt-0.5">
                                  CO {live.lastLegResult.checkout} &middot; {live.lastLegResult.checkoutDarts} dart{live.lastLegResult.checkoutDarts !== 1 ? 's' : ''}
                                </p>
                              )}
                            </div>
                          )}
                          <div className="grid grid-cols-2 gap-2">
                            <div className={cn("rounded-lg p-3 transition-all", live.currentThrower === 'A' ? "bg-red-600/15 ring-2 ring-red-500/50" : "bg-green-600/15 ring-2 ring-green-500/50")}>
                              <div className="h-3.5 mb-0.5">
                                {live.currentThrower === 'A' && (
                                  <div className="flex items-center gap-1">
                                    <Crosshair className="w-3 h-3 text-red-500" />
                                    <span className="text-[9px] font-bold uppercase tracking-wider text-red-500">Throwing</span>
                                  </div>
                                )}
                              </div>
                              <p className="text-xs font-bold truncate">{live.playerAName}</p>
                              <p className="text-4xl font-bold tabular-nums leading-none mt-1">{live.remainingA}</p>
                              <div className="mt-2 space-y-0.5 text-[11px] text-muted-foreground">
                                <div className="flex justify-between"><span>Avg</span><span className="font-medium tabular-nums text-foreground">{live.avgA}</span></div>
                                <div className="flex justify-between"><span>Last</span><span className="font-medium tabular-nums text-foreground">{live.lastScoreA !== null ? live.lastScoreA : '-'}</span></div>
                                <div className="flex justify-between"><span>Darts</span><span className="font-medium tabular-nums text-foreground">{live.dartsA}</span></div>
                              </div>
                            </div>
                            <div className={cn("rounded-lg p-3 transition-all", live.currentThrower === 'B' ? "bg-red-600/15 ring-2 ring-red-500/50" : "bg-green-600/15 ring-2 ring-green-500/50")}>
                              <div className="h-3.5 mb-0.5">
                                {live.currentThrower === 'B' && (
                                  <div className="flex items-center gap-1">
                                    <Crosshair className="w-3 h-3 text-red-500" />
                                    <span className="text-[9px] font-bold uppercase tracking-wider text-red-500">Throwing</span>
                                  </div>
                                )}
                              </div>
                              <p className="text-xs font-bold truncate">{live.playerBName}</p>
                              <p className="text-4xl font-bold tabular-nums leading-none mt-1">{live.remainingB}</p>
                              <div className="mt-2 space-y-0.5 text-[11px] text-muted-foreground">
                                <div className="flex justify-between"><span>Avg</span><span className="font-medium tabular-nums text-foreground">{live.avgB}</span></div>
                                <div className="flex justify-between"><span>Last</span><span className="font-medium tabular-nums text-foreground">{live.lastScoreB !== null ? live.lastScoreB : '-'}</span></div>
                                <div className="flex justify-between"><span>Darts</span><span className="font-medium tabular-nums text-foreground">{live.dartsB}</span></div>
                              </div>
                            </div>
                          </div>
                        </>
                      ) : (
                        <div className="flex flex-col items-center justify-center py-8 gap-3">
                          <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-green-600 dark:text-green-400">
                            <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse" />
                            Match About to Start
                          </span>
                          <div className="text-xl font-black flex items-center gap-3">
                            <span>{playerA?.name || "TBD"}</span>
                            <span className="text-muted-foreground text-sm font-medium">vs</span>
                            <span>{playerB?.name || "TBD"}</span>
                          </div>
                        </div>
                      )}
                      {match.scorerName && (
                        <p className="text-[11px] text-muted-foreground text-center" data-testid={`live-scorer-name-${match.id}`}>
                          Scorer: {match.scorerName}
                        </p>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </TabsContent>

          <TabsContent value="groups" className="space-y-6">
            {renderGroupMatches()}
          </TabsContent>

          <TabsContent value="standings" className="space-y-6">
            <div className="flex flex-col gap-6">
              <div className="flex items-center gap-2 px-1">
                <Trophy className="w-6 h-6 text-primary" />
                <h2 className="text-2xl font-bold tracking-tight">Group Standings</h2>
              </div>
              <div className="grid grid-cols-1 gap-8">
                {groupStandings.map(({ group, standings }) => (
                  <Card key={group.name} className="shadow-md overflow-hidden">
                    <CardHeader className="py-4 px-4 border-b">
                      <CardTitle className="text-foreground flex items-center gap-2 text-lg font-bold">
                        {group.name}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="p-0">
                      <Table className="table-fixed">
                      <TableHeader className="bg-muted/50">
                        <TableRow>
                          <TableHead className="w-[6%] py-3 px-3 text-center text-sm">#</TableHead>
                          <TableHead className="w-[24%] py-3 px-3 text-sm">Player</TableHead>
                          <TableHead className="w-[10%] text-center py-3 px-2 text-sm">P</TableHead>
                          <TableHead className="w-[10%] text-center py-3 px-2 text-sm">W</TableHead>
                          <TableHead className="w-[10%] text-center py-3 px-2 text-sm">L</TableHead>
                          <TableHead className="w-[10%] text-center py-3 px-2 text-sm">LW</TableHead>
                          <TableHead className="w-[10%] text-center py-3 px-2 text-sm">LL</TableHead>
                          <TableHead className="w-[10%] text-center py-3 px-2 text-sm">+/-</TableHead>
                          <TableHead className="w-[10%] text-center py-3 px-2 text-sm">Pts</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {standings.map((s: any, idx: number) => {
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
                          <TableRow key={s.id} className={cn(
                            qualifierRowStyle,
                            "hover:bg-muted/40 transition-colors"
                          )}>
                            <TableCell className="py-4 px-3 font-medium text-muted-foreground text-sm">
                              <div className="flex items-center justify-center gap-1.5">
                                {highlighted && <div className={cn("w-2 h-2 rounded-full", qualifierDotStyle)} />}
                                {idx + 1}
                              </div>
                            </TableCell>
                            <TableCell className={cn("py-4 px-3 font-bold text-sm", qualifierTextStyle)}>{s.name}</TableCell>
                            <TableCell className="py-4 px-2 text-center tabular-nums text-sm">{s.played}</TableCell>
                            <TableCell className="py-4 px-2 text-center tabular-nums text-green-600 dark:text-green-400 font-medium text-sm">{s.won}</TableCell>
                            <TableCell className="py-4 px-2 text-center tabular-nums text-destructive font-medium text-sm">{s.lost}</TableCell>
                            <TableCell className="py-4 px-2 text-center tabular-nums text-sm">{s.legsFor}</TableCell>
                            <TableCell className="py-4 px-2 text-center tabular-nums text-sm">{s.legsAgainst}</TableCell>
                            <TableCell className={cn(
                              "py-4 px-2 text-center tabular-nums font-medium text-sm",
                              s.diff > 0 ? "text-green-600" : s.diff < 0 ? "text-destructive" : ""
                            )}>
                              {s.diff > 0 ? `+${s.diff}` : s.diff}
                            </TableCell>
                            <TableCell className={cn(
                              "py-4 px-2 text-center font-bold text-base",
                              qualifierPointsStyle
                            )}>{s.pts}</TableCell>
                          </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>
              ))}
            </div>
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
            </div>
          </TabsContent>

          <TabsContent value="knockout" className="space-y-6">
            {renderKnockoutMatches()}
          </TabsContent>

          {hasConsolationBracket && (
            <TabsContent value="third-place" className="space-y-6">
              <div className="flex items-center gap-2 mb-2">
                <div className="w-3 h-3 rounded-full bg-amber-600" />
                <span className="text-sm font-medium text-muted-foreground">
                  {hasThirdAndFourthPlaceBracket ? "3rd & 4th Place Consolation Bracket" : "3rd Place Consolation Bracket"}
                </span>
              </div>
              {renderThirdPlaceMatches()}
            </TabsContent>
          )}

          <TabsContent value="players">
            {isPreStart ? (
              <div className="space-y-6" data-testid="prestart-players-workspace">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <Card>
                    <CardContent className="pt-4 pb-3 px-4">
                      <p className="text-xs text-muted-foreground">Configured Capacity</p>
                      <p className="text-2xl font-bold mt-1" data-testid="stat-configured-capacity">{targetCapacity}</p>
                      {(tournament.type === "ROUND_ROBIN" || tournament.type === "MULTI_STAGE") && settings.groupCount && (
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          {formatGroupSizeSummary(targetCapacity, settings.groupCount)}
                        </p>
                      )}
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="pt-4 pb-3 px-4">
                      <p className="text-xs text-muted-foreground">Registered Players</p>
                      <p className="text-2xl font-bold text-green-600 dark:text-green-400 mt-1" data-testid="stat-registered-players">
                        {realPlayers.length}
                      </p>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="pt-4 pb-3 px-4">
                      <p className="text-xs text-muted-foreground">Unfilled Positions</p>
                      <p className="text-2xl font-bold text-muted-foreground mt-1" data-testid="stat-unfilled-positions">
                        {unfilledPositions}
                      </p>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="pt-4 pb-3 px-4">
                      <p className="text-xs text-muted-foreground">BYEs If Started Now</p>
                      <p className="text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1" data-testid="stat-required-byes">
                        {unfilledPositions}
                      </p>
                    </CardContent>
                  </Card>
                </div>

                <Card>
                  <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <CardTitle className="flex items-center gap-2">
                        <Users className="w-5 h-5 text-primary" />
                        Player Registration
                      </CardTitle>
                      <p className="text-xs text-muted-foreground mt-1">
                        Add, rename, seed, or remove players before starting. Unfilled positions stay provisional until you start the tournament.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <Dialog open={isBulkAddOpen} onOpenChange={setIsBulkAddOpen}>
                        <DialogTrigger asChild>
                          <Button
                            variant="outline"
                            size="sm"
                            className="gap-2"
                            disabled={unfilledPositions <= 0}
                            data-testid="button-open-bulk-add"
                          >
                            <UserPlus className="w-4 h-4" />
                            Bulk Paste Players
                          </Button>
                        </DialogTrigger>
                        <DialogContent className="sm:max-w-[500px]">
                          <DialogHeader>
                            <DialogTitle>Bulk Add Players</DialogTitle>
                            <DialogDescription>
                              Paste player names below, one per line. Up to {unfilledPositions} more player{unfilledPositions === 1 ? "" : "s"} can be added (capacity: {targetCapacity}).
                            </DialogDescription>
                          </DialogHeader>
                          <div className="py-3">
                            <Textarea
                              value={bulkAddInput}
                              onChange={(e) => setBulkAddInput(e.target.value)}
                              className="min-h-[220px] font-mono"
                              placeholder={"Player 1\nPlayer 2\nPlayer 3"}
                              data-testid="textarea-bulk-add-players"
                            />
                          </div>
                          <DialogFooter>
                            <Button variant="ghost" onClick={() => setIsBulkAddOpen(false)}>Cancel</Button>
                            <Button
                              onClick={handleBulkAddPlayers}
                              disabled={isAddingPlayer || !bulkAddInput.trim()}
                              data-testid="button-confirm-bulk-add"
                            >
                              {isAddingPlayer && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                              Add Players
                            </Button>
                          </DialogFooter>
                        </DialogContent>
                      </Dialog>

                      <Button
                        size="sm"
                        className="gap-2"
                        onClick={() => setIsStartDialogOpen(true)}
                        disabled={!startValidation.ok}
                        data-testid="button-players-tab-start"
                      >
                        <Play className="w-4 h-4" />
                        Start Tournament
                      </Button>
                    </div>
                  </CardHeader>

                  <CardContent className="space-y-4">
                    {unfilledPositions > 0 ? (
                      <div className="flex gap-2">
                        <Input
                          placeholder="Enter player name..."
                          value={newPlayerName}
                          onChange={(e) => setNewPlayerName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              handleAddSinglePlayer();
                            }
                          }}
                          className="flex-1"
                          data-testid="input-register-player-name"
                        />
                        <Button
                          onClick={handleAddSinglePlayer}
                          disabled={isAddingPlayer || !newPlayerName.trim()}
                          className="gap-1.5"
                          data-testid="button-register-player"
                        >
                          {isAddingPlayer ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                          Add Player
                        </Button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-50/50 dark:bg-amber-950/20 px-3.5 py-2.5 text-xs">
                        <span className="text-foreground">
                          Tournament is at full capacity ({realPlayers.length} / {targetCapacity} players). Need more spots?
                        </span>
                        {isOwner && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            onClick={() => setIsSettingsDialogOpen(true)}
                            data-testid="button-increase-capacity-from-players"
                          >
                            Increase Capacity in Settings
                          </Button>
                        )}
                      </div>
                    )}

                    {orderedPreStartPlayers.length === 0 ? (
                      <div className="text-center py-10 border border-dashed rounded-xl text-muted-foreground space-y-2" data-testid="empty-prestart-players">
                        <Users className="w-8 h-8 mx-auto opacity-40" />
                        <p className="text-sm font-medium text-foreground">No players registered yet</p>
                        <p className="text-xs">
                          Add players above one by one or use Bulk Paste Players. You can register players anytime before the event.
                        </p>
                      </div>
                    ) : (
                      <div className="rounded-lg border divide-y">
                        {orderedPreStartPlayers.map((player: Player, idx: number) => (
                          <div
                            key={player.id}
                            className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-muted/30 transition-colors"
                            data-testid={`prestart-player-row-${player.id}`}
                          >
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <span className="w-7 h-7 rounded-md bg-muted flex items-center justify-center font-mono text-xs font-semibold text-muted-foreground shrink-0">
                                {idx + 1}
                              </span>
                              {editingPlayerId === player.id ? (
                                <div className="flex items-center gap-1.5 flex-1 max-w-xs">
                                  <Input
                                    value={editingPlayerName}
                                    onChange={(e) => setEditingPlayerName(e.target.value)}
                                    onKeyDown={async (e) => {
                                      if (e.key === "Enter" && editingPlayerName.trim()) {
                                        await apiRequest("PATCH", `/api/tournaments/${tournamentId}/players/${player.id}`, { name: editingPlayerName.trim() });
                                        queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
                                        setEditingPlayerId(null);
                                        toast({ title: "Player Updated" });
                                      }
                                      if (e.key === "Escape") setEditingPlayerId(null);
                                    }}
                                    className="h-8 text-sm"
                                    autoFocus
                                  />
                                  <Button
                                    size="icon"
                                    variant="ghost"
                                    className="h-8 w-8"
                                    onClick={async () => {
                                      if (!editingPlayerName.trim()) return;
                                      await apiRequest("PATCH", `/api/tournaments/${tournamentId}/players/${player.id}`, { name: editingPlayerName.trim() });
                                      queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
                                      setEditingPlayerId(null);
                                      toast({ title: "Player Updated" });
                                    }}
                                  >
                                    <Check className="w-4 h-4 text-green-600" />
                                  </Button>
                                </div>
                              ) : (
                                <span className="font-medium text-sm truncate">{player.name}</span>
                              )}
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-8 w-8 text-muted-foreground"
                                onClick={() => handleSwapPlayerSeed(idx, -1)}
                                disabled={idx === 0}
                                title="Move seed up"
                                data-testid={`button-seed-up-${player.id}`}
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-8 w-8 text-muted-foreground"
                                onClick={() => handleSwapPlayerSeed(idx, 1)}
                                disabled={idx === orderedPreStartPlayers.length - 1}
                                title="Move seed down"
                                data-testid={`button-seed-down-${player.id}`}
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-8 w-8 text-muted-foreground hover:text-foreground"
                                onClick={() => {
                                  setEditingPlayerId(player.id);
                                  setEditingPlayerName(player.name);
                                }}
                                title="Rename player"
                                data-testid={`button-prestart-edit-${player.id}`}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-8 w-8 text-muted-foreground hover:text-destructive"
                                onClick={() => handleDeletePlayer(player.id)}
                                title="Remove player"
                                data-testid={`button-prestart-delete-${player.id}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>
            ) : (() => {
              const isV2Policy = settings.consolationPointsPolicy === 'v2';
              const getPlayerBestRound = (playerId: number) => {
                const roundPriority: Record<string, number> = { 'F': 5, 'SF': 4, 'QF': 3, 'R16': 2, 'R32': 1, 'group': 0 };
                const tpPriority: Record<string, number> = {
                  'TP_F': 4, 'T34_F': 4,
                  'TP_SF': 3, 'T34_SF': 3,
                  'TP_QF': 2, 'T34_QF': 2,
                  'T34_R16': 1,
                };
                let bestRound = 'group';
                let bestPriority = 0;
                let tpBestRound = 'group';
                let tpBestPriority = 0;
                let wonFinal = false;
                let wonTpFinal = false;
                let bronzePlace: 3 | 4 | null = null;
                const allPlayerMatches = matches.filter(
                  (m: any) => m.playerAId === playerId || m.playerBId === playerId
                );
                for (const m of allPlayerMatches) {
                  if (m.stage === 'KNOCKOUT') {
                    if (!isConsolationRound(m.roundKey)) {
                      const priority = roundPriority[m.roundKey] || 0;
                      if (priority > bestPriority) {
                        bestPriority = priority;
                        bestRound = m.roundKey;
                      }
                    } else {
                      const priority = tpPriority[m.roundKey] || 0;
                      if (priority > tpBestPriority) {
                        tpBestPriority = priority;
                        tpBestRound = m.roundKey;
                      }
                    }
                  }
                  if (m.roundKey === 'F' && m.status === 'COMPLETED' && m.winnerId === playerId) {
                    wonFinal = true;
                  }
                  if ((m.roundKey === 'TP_F' || m.roundKey === 'T34_F') && m.status === 'COMPLETED' && m.winnerId === playerId) {
                    wonTpFinal = true;
                  }
                  if (settings.enableBronzeMedalMatch && m.roundKey === 'BRONZE' && m.status === 'COMPLETED') {
                    bronzePlace = m.winnerId === playerId ? 3 : 4;
                  }
                }
                if (bestRound === 'group' && tpBestPriority > 0) {
                  return { bestRound: tpBestRound, wonFinal: wonTpFinal, bronzePlace };
                }
                return { bestRound, wonFinal, bronzePlace };
              };

              const getPositionLabel = (bestRound: string, wonFinal: boolean, bronzePlace: 3 | 4 | null) => {
                if (bestRound === 'F') return wonFinal ? 'Champion' : 'Runner-Up';
                if (bronzePlace === 3) return '3rd Place (Bronze Medal)';
                if (bronzePlace === 4) return '4th Place';
                if (bestRound === 'SF') return 'Semi-Finalist';
                if (bestRound === 'QF') return 'Quarter-Finalist';
                if (bestRound === 'R16') return 'R16';
                if (bestRound === 'R32') return 'R32';
                if (bestRound === 'TP_F') return wonFinal ? '3rd Place Winner' : '3rd Place R-Up';
                if (bestRound === 'TP_SF') return '3rd Place SF';
                if (bestRound === 'TP_QF') return '3rd Place QF';
                if (bestRound === 'T34_F') return wonFinal ? 'Consolation Winner' : 'Consolation R-Up';
                if (bestRound === 'T34_SF') return 'Consolation SF';
                if (bestRound === 'T34_QF') return 'Consolation QF';
                if (bestRound === 'T34_R16') return 'Consolation R16';
                return 'Group Stage';
              };

              const getPositionBadgeColor = (bestRound: string, wonFinal: boolean, bronzePlace: 3 | 4 | null) => {
                if (bestRound === 'F' && wonFinal) return 'bg-yellow-500/20 text-yellow-700 dark:text-yellow-400 border-yellow-500/30';
                if (bestRound === 'F') return 'bg-gray-200/50 text-gray-700 dark:bg-gray-700/50 dark:text-gray-300 border-gray-400/30';
                if (bronzePlace === 3) return 'bg-orange-800 text-white border-orange-900';
                if (bronzePlace === 4) return 'bg-orange-100 text-orange-900 dark:bg-orange-950/60 dark:text-orange-200 border-orange-300 dark:border-orange-800';
                if (bestRound === 'SF') return 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400 border-orange-400/30';
                if (bestRound === 'QF') return 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400 border-blue-400/30';
                if (bestRound === 'R16') return 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400 border-purple-400/30';
                if (bestRound === 'R32') return 'bg-teal-100 text-teal-700 dark:bg-teal-900/30 dark:text-teal-400 border-teal-400/30';
                if ((bestRound === 'TP_F' || bestRound === 'T34_F') && wonFinal) return 'bg-amber-500 text-white border-amber-600';
                if (bestRound === 'TP_F' || bestRound === 'T34_F') return 'bg-amber-400 text-white border-amber-500';
                if (bestRound === 'TP_SF' || bestRound === 'T34_SF') return 'bg-amber-300 text-amber-900 border-amber-400';
                if (bestRound === 'TP_QF' || bestRound === 'T34_QF' || bestRound === 'T34_R16') return 'bg-amber-200 text-amber-900 border-amber-300';
                return 'bg-muted text-muted-foreground border-border';
              };

              const getPoints = (bestRound: string, wonFinal: boolean, bronzePlace: 3 | 4 | null) => {
                if (bestRound === 'F' && wonFinal) return 40;
                if (bestRound === 'F') return 30;
                if (bronzePlace === 3) return isV2Policy ? 20 : 25;
                if (bronzePlace === 4) return 20;
                if (bestRound === 'SF') return 20;
                if (bestRound === 'QF') return 10;
                if (bestRound === 'R16') return 8;
                if (bestRound === 'R32') return 6;
                if (isV2Policy) {
                  if ((bestRound === 'TP_F' || bestRound === 'T34_F') && wonFinal) return 20;
                  if (bestRound === 'TP_F' || bestRound === 'T34_F') return 15;
                  if (bestRound === 'TP_SF' || bestRound === 'T34_SF') return 10;
                  if (bestRound === 'TP_QF' || bestRound === 'T34_QF') return 8;
                  if (bestRound === 'T34_R16') return 6;
                }
                if ((bestRound === 'TP_F' || bestRound === 'T34_F') && wonFinal) return 7.5;
                if (bestRound === 'TP_F' || bestRound === 'T34_F') return 7;
                if (bestRound === 'TP_SF' || bestRound === 'T34_SF') return 6.5;
                if (bestRound === 'TP_QF' || bestRound === 'T34_QF' || bestRound === 'T34_R16') return 6;
                return 5;
              };

              const getTotalLegsWon = (playerId: number) => {
                let total = 0;
                for (const m of matches) {
                  if (m.status !== 'COMPLETED' || m.roundKey === 'BRONZE') continue;
                  if (m.playerAId === playerId) total += (m.scoreA || 0);
                  if (m.playerBId === playerId) total += (m.scoreB || 0);
                }
                return total;
              };

              const playerResults = realPlayers.map((p: Player) => {
                const { bestRound, wonFinal, bronzePlace } = getPlayerBestRound(p.id);
                return {
                  ...p,
                  bestRound,
                  wonFinal,
                  bronzePlace,
                  positionLabel: getPositionLabel(bestRound, wonFinal, bronzePlace),
                  positionBadgeColor: getPositionBadgeColor(bestRound, wonFinal, bronzePlace),
                  points: getPoints(bestRound, wonFinal, bronzePlace),
                  legsWon: getTotalLegsWon(p.id),
                };
              }).sort((a: any, b: any) => b.points - a.points || b.legsWon - a.legsWon);

              const getTpPlayerBestRound = (playerId: number) => {
                const tpPriority: Record<string, number> = {
                  'TP_F': 4, 'T34_F': 4,
                  'TP_SF': 3, 'T34_SF': 3,
                  'TP_QF': 2, 'T34_QF': 2,
                  'T34_R16': 1,
                };
                let bestRound = 'group';
                let bestPriority = 0;
                let wonTpFinal = false;
                const allPlayerMatches = matches.filter(
                  (m: any) => m.playerAId === playerId || m.playerBId === playerId
                );
                for (const m of allPlayerMatches) {
                  if (m.stage === 'KNOCKOUT' && isConsolationRound(m.roundKey)) {
                    const priority = tpPriority[m.roundKey] || 0;
                    if (priority > bestPriority) {
                      bestPriority = priority;
                      bestRound = m.roundKey;
                    }
                  }
                  if ((m.roundKey === 'TP_F' || m.roundKey === 'T34_F') && m.status === 'COMPLETED' && m.winnerId === playerId) {
                    wonTpFinal = true;
                  }
                }
                return { bestRound, wonTpFinal, inTp: bestPriority > 0 };
              };

              const getTpPositionLabel = (bestRound: string, wonTpFinal: boolean) => {
                if (bestRound === 'TP_F' || bestRound === 'T34_F') return wonTpFinal ? 'Consolation Winner' : 'Consolation R-Up';
                if (bestRound === 'TP_SF' || bestRound === 'T34_SF') return 'Consolation SF';
                if (bestRound === 'TP_QF' || bestRound === 'T34_QF') return 'Consolation QF';
                if (bestRound === 'T34_R16') return 'Consolation R16';
                return 'Group Stage';
              };

              const getTpBadgeColor = (bestRound: string, wonTpFinal: boolean) => {
                if ((bestRound === 'TP_F' || bestRound === 'T34_F') && wonTpFinal) return 'bg-amber-500 text-white border-amber-600';
                if (bestRound === 'TP_F' || bestRound === 'T34_F') return 'bg-amber-400 text-white border-amber-500';
                if (bestRound === 'TP_SF' || bestRound === 'T34_SF') return 'bg-amber-300 text-amber-900 border-amber-400';
                if (bestRound === 'TP_QF' || bestRound === 'T34_QF' || bestRound === 'T34_R16') return 'bg-amber-200 text-amber-900 border-amber-300';
                return 'bg-muted text-muted-foreground border-border';
              };

              const getTpPoints = (bestRound: string, wonTpFinal: boolean) => {
                if (isV2Policy) {
                  if ((bestRound === 'TP_F' || bestRound === 'T34_F') && wonTpFinal) return 20;
                  if (bestRound === 'TP_F' || bestRound === 'T34_F') return 15;
                  if (bestRound === 'TP_SF' || bestRound === 'T34_SF') return 10;
                  if (bestRound === 'TP_QF' || bestRound === 'T34_QF') return 8;
                  if (bestRound === 'T34_R16') return 6;
                  return 5;
                }
                if ((bestRound === 'TP_F' || bestRound === 'T34_F') && wonTpFinal) return 7.5;
                if (bestRound === 'TP_F' || bestRound === 'T34_F') return 7;
                if (bestRound === 'TP_SF' || bestRound === 'T34_SF') return 6.5;
                if (bestRound === 'TP_QF' || bestRound === 'T34_QF' || bestRound === 'T34_R16') return 6;
                return 5;
              };

              const tpPlayerResults = hasConsolationBracket
                ? realPlayers
                    .map((p: Player) => {
                      const { bestRound, wonTpFinal, inTp } = getTpPlayerBestRound(p.id);
                      return {
                        ...p,
                        bestRound,
                        wonTpFinal,
                        inTp,
                        positionLabel: getTpPositionLabel(bestRound, wonTpFinal),
                        points: getTpPoints(bestRound, wonTpFinal),
                        legsWon: getTotalLegsWon(p.id),
                      };
                    })
                    .filter((p: any) => p.inTp)
                    .sort((a: any, b: any) => b.points - a.points || b.legsWon - a.legsWon)
                : [];

              const handleSavePlayerName = async (playerId: number) => {
                if (!editingPlayerName.trim()) return;
                try {
                  await apiRequest("PATCH", `/api/tournaments/${tournamentId}/players/${playerId}`, { name: editingPlayerName.trim() });
                  queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
                  toast({ title: "Player Updated", description: "Player name has been updated." });
                  setEditingPlayerId(null);
                } catch {
                  toast({ title: "Error", description: "Failed to update player name.", variant: "destructive" });
                }
              };

              const hasGroups = groups && groups.length > 0;
              const getPlayerGroup = (playerId: number) => {
                const membership = groupMemberships.find((m: any) => m.playerId === playerId);
                if (!membership) return null;
                return groups.find((g: any) => g.id === membership.groupId) || null;
              };

              const handleGroupReassign = async (playerId: number, newGroupId: number) => {
                try {
                  await apiRequest("PATCH", `/api/tournaments/${tournamentId}/players/${playerId}/group`, { groupId: newGroupId });
                  queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournamentId] });
                  toast({ title: "Group Updated", description: "Player has been moved to a new group." });
                } catch {
                  toast({ title: "Error", description: "Failed to reassign group.", variant: "destructive" });
                }
              };

              const mainResultsCard = (
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between gap-2 flex-wrap">
                    <CardTitle>Tournament Results</CardTitle>
                    <div className="flex items-center gap-2 flex-wrap">
                      {tournament.isLegacy && (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            className="gap-2"
                            onClick={() => setIsRecalcConfirmOpen(true)}
                            disabled={isRecalculating}
                            data-testid="button-recalculate-matches"
                          >
                            <RefreshCw className={cn("w-4 h-4", isRecalculating && "animate-spin")} />
                            {isRecalculating ? "Recalculating..." : "Recalculate Matches"}
                          </Button>
                          <Dialog open={isRecalcConfirmOpen} onOpenChange={setIsRecalcConfirmOpen}>
                            <DialogContent className="sm:max-w-[425px]">
                              <DialogHeader>
                                <DialogTitle>Recalculate Matches?</DialogTitle>
                                <DialogDescription>
                                  This will reset all group stage matches and regenerate them based on current group assignments. All existing group match scores will be lost. This action cannot be undone.
                                </DialogDescription>
                              </DialogHeader>
                              <DialogFooter>
                                <Button variant="ghost" onClick={() => setIsRecalcConfirmOpen(false)}>Cancel</Button>
                                <Button
                                  variant="destructive"
                                  onClick={() => {
                                    setIsRecalcConfirmOpen(false);
                                    handleRecalculateMatches();
                                  }}
                                  data-testid="button-confirm-recalculate"
                                >
                                  Recalculate
                                </Button>
                              </DialogFooter>
                            </DialogContent>
                          </Dialog>
                        </>
                      )}
                      <Dialog open={isBulkDialogOpen} onOpenChange={setIsBulkDialogOpen}>
                        <DialogTrigger asChild>
                          <Button variant="outline" size="sm" className="gap-2" onClick={() => setBulkInput(players.map((p: Player) => p.name).join("\n"))}>
                            <Users className="w-4 h-4" />
                            Bulk Edit
                          </Button>
                        </DialogTrigger>
                        <DialogContent className="sm:max-w-[500px]">
                          <DialogHeader>
                            <DialogTitle>Bulk Edit Players</DialogTitle>
                            <DialogDescription>
                              Edit player names below. Enter one name per line.
                              {tournament.isLegacy && ` You can remove names to delete players. Maximum: ${players.length + 10} players.`}
                            </DialogDescription>
                          </DialogHeader>
                          <div className="py-4">
                            <Textarea
                              value={bulkInput}
                              onChange={(e) => setBulkInput(e.target.value)}
                              className="min-h-[300px] font-mono"
                              placeholder="Enter player names..."
                            />
                          </div>
                          <DialogFooter>
                            <Button variant="ghost" onClick={() => setIsBulkDialogOpen(false)}>Cancel</Button>
                            <Button onClick={() => withSuperUserConfirm('bulk update all player names', () => { bulkUpdate(bulkInput); setIsBulkDialogOpen(false); })} disabled={isUpdatingPlayers}>
                              {isUpdatingPlayers && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                              Save Changes
                            </Button>
                          </DialogFooter>
                        </DialogContent>
                      </Dialog>
                    </div>
                  </CardHeader>
                  <CardContent className="p-0 sm:p-6">
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow className="hover:bg-transparent border-b border-muted-foreground/20">
                            <TableHead className="w-[50px] px-2 text-sm sm:text-base font-bold text-muted-foreground/70">#</TableHead>
                            <TableHead className="px-2 text-sm sm:text-base font-bold text-muted-foreground/70">Player</TableHead>
                            {hasGroups && <TableHead className="text-center px-1 text-sm sm:text-base font-bold text-muted-foreground/70">Group</TableHead>}
                            <TableHead className="text-center px-1 text-sm sm:text-base font-bold text-muted-foreground/70">Position</TableHead>
                            <TableHead className="text-center px-1 text-sm sm:text-base font-bold text-muted-foreground/70">Legs Won</TableHead>
                            <TableHead className="text-center px-2 font-black text-sm sm:text-base text-muted-foreground/70">Points</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {playerResults.map((player: any, idx: number) => {
                            const playerGroup = hasGroups ? getPlayerGroup(player.id) : null;
                            return (
                            <TableRow key={player.id} data-testid={`player-result-row-${player.id}`} className="border-b border-muted-foreground/10 hover:bg-muted/5 transition-colors">
                              <TableCell className="font-bold text-muted-foreground px-2 py-3 text-sm">
                                <div className="flex items-center gap-2">
                                  {idx + 1}
                                  {player.wonFinal && <Trophy className={cn("w-4 h-4", player.bestRound?.startsWith('TP_') ? 'text-amber-500' : 'text-yellow-500')} />}
                                </div>
                              </TableCell>
                              <TableCell className="px-2 py-3">
                                {editingPlayerId === player.id ? (
                                  <div className="flex items-center gap-1">
                                    <Input
                                      value={editingPlayerName}
                                      onChange={(e) => setEditingPlayerName(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleSavePlayerName(player.id);
                                        if (e.key === 'Escape') setEditingPlayerId(null);
                                      }}
                                      className="h-8 w-24 sm:h-9 sm:w-40 text-sm sm:text-base"
                                      autoFocus
                                      data-testid={`input-player-name-${player.id}`}
                                    />
                                    <Button size="sm" variant="ghost" className="h-8 w-8 px-0" onClick={() => handleSavePlayerName(player.id)} data-testid={`button-save-player-${player.id}`}>
                                      <Check className="w-4 h-4 text-green-600" />
                                    </Button>
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-2 max-w-[120px] sm:max-w-none">
                                    <span className="font-semibold truncate text-sm sm:text-base">{player.name}</span>
                                    <button
                                      onClick={() => { setEditingPlayerId(player.id); setEditingPlayerName(player.name); }}
                                      className="text-muted-foreground/40 hover:text-foreground transition-colors shrink-0"
                                      data-testid={`button-edit-player-${player.id}`}
                                    >
                                      <Pencil className="w-4 h-4" />
                                    </button>
                                  </div>
                                )}
                              </TableCell>
                              {hasGroups && (
                                <TableCell className="text-center px-1 py-3">
                                  {tournament.isLegacy ? (
                                    <Select
                                      value={playerGroup?.id?.toString() || ""}
                                      onValueChange={(val) => handleGroupReassign(player.id, parseInt(val))}
                                    >
                                      <SelectTrigger className="h-8 w-24 sm:h-10 sm:w-32 text-xs sm:text-sm px-3 rounded-md border-muted-foreground/20 bg-transparent font-bold" data-testid={`select-group-${player.id}`}>
                                        <SelectValue placeholder="—" />
                                      </SelectTrigger>
                                      <SelectContent>
                                        {groups.map((g: any) => (
                                          <SelectItem key={g.id} value={g.id.toString()}>
                                            {g.name}
                                          </SelectItem>
                                        ))}
                                      </SelectContent>
                                    </Select>
                                  ) : (
                                    <Badge variant="outline" className="text-xs px-4 h-8 rounded-md border-muted-foreground/30 bg-transparent font-bold">{playerGroup?.name || "—"}</Badge>
                                  )}
                                </TableCell>
                              )}
                              <TableCell className="text-center px-1 py-3">
                                <span className={cn("inline-flex items-center px-3 py-1 rounded-full text-xs font-bold border whitespace-nowrap", player.positionBadgeColor)}>
                                  {player.positionLabel === 'Group Stage' ? 'Group' : player.positionLabel}
                                </span>
                              </TableCell>
                              <TableCell className="text-center font-semibold px-1 py-3 text-sm text-muted-foreground/90">{player.legsWon}</TableCell>
                              <TableCell className="text-center font-bold text-green-500 dark:text-green-400 text-base sm:text-lg px-2 py-3">{player.points}</TableCell>
                            </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  </CardContent>
                </Card>
              );

              if (!hasConsolationBracket) {
                return mainResultsCard;
              }

              return (
                <div className="space-y-4">
                  <Tabs defaultValue="main-results">
                    <TabsList className="w-full sm:w-auto">
                      <TabsTrigger value="main-results" className="flex-1 sm:flex-none" data-testid="tab-main-results">Main Tournament</TabsTrigger>
                      <TabsTrigger value="tp-results" className="flex-1 sm:flex-none" data-testid="tab-tp-results">
                        {hasThirdAndFourthPlaceBracket ? "3rd & 4th Place Bracket" : "3rd Place Bracket"}
                      </TabsTrigger>
                    </TabsList>
                    <TabsContent value="main-results" className="mt-4">
                      {mainResultsCard}
                    </TabsContent>
                    <TabsContent value="tp-results" className="mt-4">
                      <Card className="border-amber-500/30">
                        <CardHeader>
                          <CardTitle className="flex items-center gap-2">
                            <span className="inline-block w-2.5 h-2.5 rounded-full bg-amber-500" />
                            {hasThirdAndFourthPlaceBracket ? "3rd & 4th Place Bracket Results" : "3rd Place Bracket Results"}
                          </CardTitle>
                        </CardHeader>
                        <CardContent className="p-0 sm:p-6">
                          {tpPlayerResults.length === 0 ? (
                            <p className="text-center text-muted-foreground py-8 text-sm">No 3rd place bracket matches played yet.</p>
                          ) : (
                            <div className="overflow-x-auto">
                              <Table>
                                <TableHeader>
                                  <TableRow className="hover:bg-transparent border-b border-amber-500/20">
                                    <TableHead className="w-[50px] px-2 text-sm sm:text-base font-bold text-muted-foreground/70">#</TableHead>
                                    <TableHead className="px-2 text-sm sm:text-base font-bold text-muted-foreground/70">Player</TableHead>
                                    {hasGroups && <TableHead className="text-center px-1 text-sm sm:text-base font-bold text-muted-foreground/70">Group</TableHead>}
                                    <TableHead className="text-center px-1 text-sm sm:text-base font-bold text-muted-foreground/70">Position</TableHead>
                                    <TableHead className="text-center px-1 text-sm sm:text-base font-bold text-muted-foreground/70">Legs Won</TableHead>
                                    <TableHead className="text-center px-2 font-black text-sm sm:text-base text-muted-foreground/70">Points</TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {tpPlayerResults.map((player: any, idx: number) => {
                                    const playerGroup = hasGroups ? getPlayerGroup(player.id) : null;
                                    return (
                                      <TableRow key={player.id} data-testid={`tp-player-result-row-${player.id}`} className="border-b border-amber-500/10 hover:bg-amber-500/5 transition-colors">
                                        <TableCell className="font-bold text-muted-foreground px-2 py-3 text-sm">
                                          <div className="flex items-center gap-2">
                                            {idx + 1}
                                            {player.wonTpFinal && <Trophy className="w-4 h-4 text-amber-500" />}
                                          </div>
                                        </TableCell>
                                        <TableCell className="px-2 py-3">
                                          <span className="font-semibold text-sm sm:text-base">{player.name}</span>
                                        </TableCell>
                                        {hasGroups && (
                                          <TableCell className="text-center px-1 py-3">
                                            <Badge variant="outline" className="text-xs px-4 h-8 rounded-md border-amber-400/30 bg-transparent font-bold text-amber-600 dark:text-amber-500">{playerGroup?.name || "—"}</Badge>
                                          </TableCell>
                                        )}
                                        <TableCell className="text-center px-1 py-3">
                                          <span className={cn("inline-flex items-center px-3 py-1 rounded-full text-xs font-bold border whitespace-nowrap", getTpBadgeColor(player.bestRound, player.wonTpFinal))}>
                                            {player.positionLabel}
                                          </span>
                                        </TableCell>
                                        <TableCell className="text-center font-semibold px-1 py-3 text-sm text-muted-foreground/90">{player.legsWon}</TableCell>
                                        <TableCell className="text-center font-bold text-amber-500 dark:text-amber-400 text-base sm:text-lg px-2 py-3">{player.points}</TableCell>
                                      </TableRow>
                                    );
                                  })}
                                </TableBody>
                              </Table>
                            </div>
                          )}
                        </CardContent>
                      </Card>
                    </TabsContent>
                  </Tabs>
                </div>
              );
            })()}

            {isCollaborator && (
              <div className="mt-4 flex items-center gap-2 px-3 py-2.5 rounded-lg bg-primary/5 border border-primary/20 text-sm text-muted-foreground">
                <UserCheck className="w-4 h-4 text-primary shrink-0" />
                <span>You are a <span className="font-medium text-foreground">collaborator</span> on this tournament, owned by <span className="font-medium text-foreground">{ownerName}</span>.</span>
              </div>
            )}

            {isSuperUserViewing && (
              <div className="mt-4 flex items-center gap-2 px-3 py-2.5 rounded-lg bg-orange-500/10 border border-orange-500/30 text-sm text-orange-700 dark:text-orange-400">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>
                  <span className="font-medium text-foreground">Super User View</span> — you are managing this tournament on behalf of <span className="font-medium text-foreground">{ownerName}</span>. All structural changes require confirmation before being committed.
                </span>
              </div>
            )}
          </TabsContent>
        </Tabs>

        {selectedMatch && (
          <MatchScoreInput
            match={selectedMatch}
            playerA={getPlayer(selectedMatch.playerAId)}
            playerB={getPlayer(selectedMatch.playerBId)}
            isOpen={!!selectedMatch}
            onClose={() => setSelectedMatch(null)}
            tournamentId={tournamentId}
          />
        )}

        <SharePublicDialog
          open={isShareDialogOpen}
          onOpenChange={setIsShareDialogOpen}
          tournament={tournament}
          enableShare={enableShare}
          regenerateShare={regenerateShare}
          copied={copied}
          onCopyLink={handleCopyLink}
          toast={toast}
        />

        <TournamentSettingsDialog
          open={isSettingsDialogOpen}
          onOpenChange={setIsSettingsDialogOpen}
          tournament={tournament}
          playerCount={realPlayers.length}
          hasBegun={(data as any)?.hasBegun ?? true}
          isOwner={isOwner}
          isCollaborator={isCollaborator}
          isSuperUserViewing={isSuperUserViewing}
          ownerName={ownerName}
          leaguesList={leaguesList}
          selectedLeagueId={selectedLeagueId}
          setSelectedLeagueId={setSelectedLeagueId}
          renameName={renameName}
          setRenameName={setRenameName}
          collaborators={collaborators}
          newCollabEmail={newCollabEmail}
          setNewCollabEmail={setNewCollabEmail}
          addCollaboratorMutation={addCollaboratorMutation}
          removeCollaboratorMutation={removeCollaboratorMutation}
          deleteTournamentMutation={deleteTournamentMutation}
          tournamentId={tournamentId}
          setLocation={setLocation}
          setIsDevicesDialogOpen={setIsDevicesDialogOpen}
          enableShare={enableShare}
          regenerateShare={regenerateShare}
          toast={toast}
        />

        <BoardSessionsDialog
          open={isDevicesDialogOpen}
          onOpenChange={setIsDevicesDialogOpen}
          tournament={tournament}
          groups={groups}
          matches={matches}
          enableShare={enableShare}
          toast={toast}
          boardStatuses={boardStatuses}
        />

        <AlertDialog open={!!resetMatchTarget} onOpenChange={(open) => !open && setResetMatchTarget(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Reset Match</AlertDialogTitle>
              <AlertDialogDescription>
                Are you sure you want to reset this match? This will delete all match data, clear the result, and start the match again from scratch. This may also clear any downstream matches that depend on it.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-testid="button-cancel-reset-match">Cancel</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={() => handleResetMatch(resetMatchTarget.id)}
                data-testid="button-confirm-reset-match"
              >
                Reset Match
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog open={!!pendingBoardAssign} onOpenChange={(open) => !open && setPendingBoardAssign(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {pendingBoardAssign?.boardNumber
                  ? `Send match to Board ${pendingBoardAssign.boardNumber}`
                  : "Restore default board"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {pendingBoardAssign?.boardNumber
                  ? `${pendingBoardAssign?.playerAName} vs ${pendingBoardAssign?.playerBName} (${pendingBoardAssign?.groupName}) will be assigned to Board ${pendingBoardAssign.boardNumber}. Any match already in progress will remain unchanged.`
                  : `${pendingBoardAssign?.playerAName} vs ${pendingBoardAssign?.playerBName} (${pendingBoardAssign?.groupName}) will return to its default board assignment.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-testid="button-cancel-board-assign">Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  if (pendingBoardAssign) {
                    handleAssignBoard(pendingBoardAssign.matchId, pendingBoardAssign.boardNumber);
                  }
                  setPendingBoardAssign(null);
                }}
                data-testid="button-confirm-board-assign"
              >
                Confirm
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog open={!!superUserPendingAction} onOpenChange={(open) => { if (!open) setSuperUserPendingAction(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-orange-500" />
                Confirm Super User Action
              </AlertDialogTitle>
              <AlertDialogDescription>
                You are about to <span className="font-medium text-foreground">{superUserPendingAction?.label}</span> on a tournament you don't own. This change will be committed immediately and cannot be undone. Are you sure?
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={() => setSuperUserPendingAction(null)}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                className="bg-orange-600 hover:bg-orange-700 text-white"
                onClick={() => {
                  superUserPendingAction?.fn();
                  setSuperUserPendingAction(null);
                }}
              >
                Confirm
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </LayoutShell>
  );
}

function SharePublicDialog({ open, onOpenChange, tournament, enableShare, regenerateShare, copied, onCopyLink, toast }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tournament: any;
  enableShare: any;
  regenerateShare: any;
  copied: boolean;
  onCopyLink: () => void;
  toast: any;
}) {
  const shareUrl = tournament.shareToken ? `${window.location.origin}/public/t/${tournament.shareToken}` : '';

  const handleDownloadQR = () => {
    const svg = document.querySelector('#share-qr-container svg');
    if (!svg) return;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const svgData = new XMLSerializer().serializeToString(svg);
    const img = new Image();
    img.onload = () => {
      canvas.width = 600;
      canvas.height = 600;
      ctx!.fillStyle = '#ffffff';
      ctx!.fillRect(0, 0, 600, 600);
      ctx!.drawImage(img, 0, 0, 600, 600);
      const link = document.createElement('a');
      link.download = `${tournament.name.replace(/[^a-zA-Z0-9]/g, '_')}_QR.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    };
    img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svgData)));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Share2 className="w-4 h-4" />
            Share Tournament
          </DialogTitle>
          <DialogDescription>
            Anyone with the link can view live scores and standings.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {!tournament.shareToken ? (
            <div className="text-center py-6 space-y-3">
              <p className="text-sm text-muted-foreground">No public link has been generated yet.</p>
              <Button onClick={() => enableShare.mutate()} disabled={enableShare.isPending} className="gap-2">
                {enableShare.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Unlock className="w-4 h-4" />}
                Generate Public Link
              </Button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-col items-center" data-testid="section-share-qr">
                <div className="bg-white p-3 rounded-lg" id="share-qr-container">
                  <QRCodeSVG value={shareUrl} size={200} level="H" includeMargin={false} />
                </div>
                <Button variant="ghost" size="sm" className="mt-2 text-xs" onClick={handleDownloadQR} data-testid="button-download-qr">
                  <Download className="w-3 h-3 mr-1" /> Download QR Code
                </Button>
              </div>
              <div className="flex gap-2">
                <Input readOnly value={shareUrl} className="text-xs" data-testid="input-share-link" />
                <Button size="icon" variant="outline" onClick={onCopyLink} data-testid="button-copy-share-link">
                  {copied ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                </Button>
              </div>
              <div className="flex justify-between items-center">
                <Button variant="ghost" asChild className="px-0 text-sm">
                  <a href={`/public/t/${tournament.shareToken}`} target="_blank" rel="noopener noreferrer" data-testid="link-open-public-view">
                    Open Public View <ExternalLink className="w-3 h-3 ml-1" />
                  </a>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    regenerateShare.mutate(undefined, {
                      onSuccess: () => toast({ title: "New link generated. Old link is now invalid." }),
                    });
                  }}
                  disabled={regenerateShare.isPending}
                  data-testid="button-regenerate-share"
                >
                  <RefreshCw className={cn("w-3 h-3 mr-1", regenerateShare.isPending && "animate-spin")} />
                  Regenerate Link
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function TournamentSettingsDialog({
  open, onOpenChange, tournament, playerCount, hasBegun, isOwner, isCollaborator, isSuperUserViewing,
  ownerName,
  leaguesList, selectedLeagueId, setSelectedLeagueId,
  renameName, setRenameName,
  collaborators, newCollabEmail, setNewCollabEmail,
  addCollaboratorMutation, removeCollaboratorMutation, deleteTournamentMutation,
  tournamentId, setLocation, setIsDevicesDialogOpen, enableShare, regenerateShare, toast,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tournament: any;
  playerCount: number;
  hasBegun: boolean;
  isOwner: boolean;
  isCollaborator: boolean;
  isSuperUserViewing: boolean;
  ownerName: string;
  leaguesList: Array<{ id: number; name: string }>;
  selectedLeagueId: string;
  setSelectedLeagueId: (v: string) => void;
  renameName: string;
  setRenameName: (v: string) => void;
  collaborators: Array<{ id: number; userId: number; name: string; email: string }>;
  newCollabEmail: string;
  setNewCollabEmail: (v: string) => void;
  addCollaboratorMutation: any;
  removeCollaboratorMutation: any;
  deleteTournamentMutation: any;
  tournamentId: number;
  setLocation: (path: string) => void;
  setIsDevicesDialogOpen: (open: boolean) => void;
  enableShare: any;
  regenerateShare: any;
  toast: any;
}) {
  const [savingName, setSavingName] = useState(false);
  const [savingLeague, setSavingLeague] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [sharecopied, setShareCopied] = useState(false);

  const handleSaveName = async () => {
    if (!renameName.trim()) return;
    setSavingName(true);
    try {
      await apiRequest('PUT', `/api/tournaments/${tournamentId}`, { name: renameName.trim() });
      queryClient.invalidateQueries({ queryKey: ['/api/tournaments'] });
      queryClient.invalidateQueries({ queryKey: ['/api/tournaments/:id', tournamentId] });
      toast({ title: "Tournament renamed" });
    } catch {
      toast({ title: "Error", description: "Failed to rename.", variant: "destructive" });
    } finally {
      setSavingName(false);
    }
  };

  const handleSaveLeague = async () => {
    setSavingLeague(true);
    try {
      const lid = selectedLeagueId === "none" ? null : parseInt(selectedLeagueId);
      await apiRequest('PUT', `/api/tournaments/${tournamentId}/league`, { leagueId: lid });
      queryClient.invalidateQueries({ queryKey: ['/api/tournaments'] });
      queryClient.invalidateQueries({ queryKey: ['/api/tournaments/:id', tournamentId] });
      queryClient.invalidateQueries({ queryKey: ['/api/leagues'] });
      toast({ title: lid ? "Tournament added to league" : "Tournament removed from league" });
    } catch {
      toast({ title: "Error", description: "Failed to update league.", variant: "destructive" });
    } finally {
      setSavingLeague(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); setShowDeleteConfirm(false); }}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Settings className="w-4 h-4" />
            Tournament Settings
          </DialogTitle>
          <DialogDescription>
            {ownerName ? <>Owner: <span className="font-medium text-foreground">{ownerName}</span></> : "Manage tournament settings and collaborators."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-2">
          {/* Rename */}
          <div className="space-y-2">
            <Label className="text-sm font-semibold">Tournament Name</Label>
            <div className="flex gap-2">
              <Input
                data-testid="input-settings-rename"
                value={renameName}
                onChange={(e) => setRenameName(e.target.value)}
                placeholder="Tournament name"
                onKeyDown={(e) => { if (e.key === 'Enter') handleSaveName(); }}
              />
              <Button size="sm" onClick={handleSaveName} disabled={savingName || !renameName.trim()} data-testid="button-settings-save-name">
                {savingName ? <Loader2 className="w-4 h-4 animate-spin" /> : "Save"}
              </Button>
            </div>
          </div>

          <Separator />

          {/* League */}
          <div className="space-y-2">
            <Label className="text-sm font-semibold">League</Label>
            {leaguesList.length === 0 ? (
              <p className="text-sm text-muted-foreground">No leagues yet. Create one from the Leagues page first.</p>
            ) : (
              <div className="flex gap-2">
                <Select value={selectedLeagueId} onValueChange={setSelectedLeagueId}>
                  <SelectTrigger data-testid="select-settings-league" className="flex-1">
                    <SelectValue placeholder="Select league" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No league</SelectItem>
                    {leaguesList.map((l: any) => (
                      <SelectItem key={l.id} value={l.id.toString()}>{l.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button size="sm" onClick={handleSaveLeague} disabled={savingLeague} data-testid="button-settings-save-league">
                  {savingLeague ? <Loader2 className="w-4 h-4 animate-spin" /> : "Save"}
                </Button>
              </div>
            )}
          </div>

          <Separator />

          {/* Public Sharing */}
          <div className="space-y-2">
            <Label className="text-sm font-semibold">Public Sharing</Label>
            {tournament.shareToken ? (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">Your public spectator page is live. Share the link below.</p>
                <div className="flex gap-2">
                  <Input
                    readOnly
                    value={`${window.location.origin}/public/t/${tournament.shareToken}`}
                    className="text-xs h-8"
                    data-testid="input-settings-share-url"
                  />
                  <Button
                    size="icon"
                    variant="outline"
                    className="h-8 w-8 shrink-0"
                    onClick={() => {
                      navigator.clipboard.writeText(`${window.location.origin}/public/t/${tournament.shareToken}`);
                      setShareCopied(true);
                      setTimeout(() => setShareCopied(false), 2000);
                      toast({ title: "Link copied!" });
                    }}
                    data-testid="button-settings-copy-share"
                  >
                    {sharecopied ? <Check className="w-3 h-3 text-green-500" /> : <Copy className="w-3 h-3" />}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 shrink-0"
                    onClick={() => {
                      regenerateShare.mutate(undefined, {
                        onSuccess: () => toast({ title: "New link generated. Old link is now invalid." }),
                      });
                    }}
                    disabled={regenerateShare.isPending}
                    data-testid="button-settings-regenerate-share"
                  >
                    <RefreshCw className={cn("w-3 h-3 mr-1", regenerateShare.isPending && "animate-spin")} />
                    Regenerate
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">Allow anyone with the link to view scores and standings in real time.</p>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-2"
                  onClick={() => enableShare.mutate()}
                  disabled={enableShare.isPending}
                  data-testid="button-settings-enable-share"
                >
                  {enableShare.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Unlock className="w-4 h-4" />}
                  Enable Public Page
                </Button>
              </div>
            )}
          </div>

          {!tournament.isLegacy && (
            <>
              <Separator />
              <div className="space-y-2">
                <Label className="text-sm font-semibold">Tablet Scoring</Label>
                <p className="text-xs text-muted-foreground">Pair scorer tablets to boards for live scoring.</p>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-2"
                  data-testid="button-settings-tablet-scoring"
                  onClick={() => { onOpenChange(false); setIsDevicesDialogOpen(true); }}
                >
                  <TabletSmartphone className="w-4 h-4" />
                  Manage Tablets
                </Button>
              </div>
            </>
          )}

          {isOwner && !tournament.isLegacy && (
            <>
              <Separator />
              <PreStartConfigEditor
                tournament={tournament}
                playerCount={playerCount}
                hasBegun={hasBegun}
                onSaved={() => onOpenChange(false)}
              />
            </>
          )}

          {isOwner && (
            <>
              <Separator />
              <div className="space-y-3">
                <Label className="text-sm font-semibold">Collaborators</Label>
                <p className="text-xs text-muted-foreground">Invite other TKO users to help run this tournament. They can manage players, score matches, and use tablets.</p>
                {collaborators.length > 0 && (
                  <div className="space-y-2">
                    {collaborators.map((collab) => (
                      <div key={collab.userId} className="flex items-center justify-between p-2.5 rounded-lg bg-muted/40 border border-border/40">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                            <span className="text-xs font-bold text-primary">{collab.name.charAt(0).toUpperCase()}</span>
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-medium truncate" data-testid={`text-collab-name-${collab.userId}`}>{collab.name}</p>
                            <p className="text-xs text-muted-foreground truncate">{collab.email}</p>
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-muted-foreground hover:text-destructive shrink-0"
                          onClick={() => removeCollaboratorMutation.mutate(collab.userId)}
                          disabled={removeCollaboratorMutation.isPending}
                          data-testid={`button-remove-collab-${collab.userId}`}
                        >
                          <X className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex gap-2">
                  <Input
                    placeholder="Enter their TKO email address..."
                    value={newCollabEmail}
                    onChange={(e) => setNewCollabEmail(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && newCollabEmail.trim()) addCollaboratorMutation.mutate(newCollabEmail.trim()); }}
                    className="h-9 text-sm"
                    data-testid="input-settings-collab-email"
                  />
                  <Button
                    size="sm"
                    className="h-9 shrink-0"
                    onClick={() => { if (newCollabEmail.trim()) addCollaboratorMutation.mutate(newCollabEmail.trim()); }}
                    disabled={!newCollabEmail.trim() || addCollaboratorMutation.isPending}
                    data-testid="button-settings-add-collab"
                  >
                    {addCollaboratorMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <><UserPlus className="w-4 h-4 mr-1" />Add</>}
                  </Button>
                </div>
              </div>

              {!isSuperUserViewing && (<>
              <Separator />
              <div className="space-y-2">
                <Label className="text-sm font-semibold text-destructive">Danger Zone</Label>
                {!showDeleteConfirm ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="border-destructive/30 text-destructive hover:bg-destructive/10 gap-2"
                    data-testid="button-settings-delete"
                    onClick={() => setShowDeleteConfirm(true)}
                  >
                    <Trash2 className="w-4 h-4" />
                    Delete Tournament
                  </Button>
                ) : (
                  <div className="space-y-2 p-3 rounded-lg border border-destructive/30 bg-destructive/5">
                    <p className="text-sm text-destructive font-medium">Are you sure? This permanently deletes "{tournament.name}" and all its data.</p>
                    <div className="flex gap-2">
                      <Button variant="outline" size="sm" onClick={() => setShowDeleteConfirm(false)}>Cancel</Button>
                      <Button
                        variant="destructive"
                        size="sm"
                        disabled={deleteTournamentMutation.isPending}
                        data-testid="button-settings-confirm-delete"
                        onClick={() => {
                          deleteTournamentMutation.mutate(tournamentId, {
                            onSuccess: () => {
                              toast({ title: "Tournament deleted", description: `"${tournament.name}" has been removed.` });
                              setLocation("/tournaments");
                            },
                            onError: () => toast({ title: "Error", description: "Failed to delete tournament.", variant: "destructive" }),
                          });
                        }}
                      >
                        {deleteTournamentMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                        Yes, Delete Tournament
                      </Button>
                    </div>
                  </div>
                )}
              </div>
              </>)}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function BoardSessionsDialog({ open, onOpenChange, tournament, groups, matches, enableShare, toast, boardStatuses }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tournament: any;
  groups: any[];
  matches: any[];
  enableShare: any;
  toast: any;
  boardStatuses: Record<number, boolean>;
}) {
  const { data: boardSessions = [], refetch: refetchSessions } = useQuery<BoardSession[]>({
    queryKey: ['/api/tournaments', tournament.id, 'board-sessions'],
    queryFn: async () => {
      const res = await fetch(`/api/tournaments/${tournament.id}/board-sessions`, { credentials: 'include' });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: open,
  });

  const createSession = useMutation({
    mutationFn: async (boardNumber: number) => {
      const res = await apiRequest("POST", `/api/tournaments/${tournament.id}/board-sessions`, { boardNumber });
      return res.json();
    },
    onSuccess: () => {
      refetchSessions();
      toast({ title: "Scorer tablet session created" });
    },
    onError: () => {
      toast({ title: "Failed to create session", variant: "destructive" });
    },
  });

  const deleteSession = useMutation({
    mutationFn: async (sessionId: number) => {
      await apiRequest("DELETE", `/api/board-sessions/${sessionId}`);
    },
    onSuccess: () => {
      refetchSessions();
      toast({ title: "Session removed" });
    },
  });

  const sortedGroups = [...groups].sort((a: any, b: any) => a.name.localeCompare(b.name));
  const [overlaySettingsBoard, setOverlaySettingsBoard] = useState<number | null>(null);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto" data-testid="dialog-connected-devices">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <TabletSmartphone className="w-5 h-5 text-primary" />
            Tablet Scoring
          </DialogTitle>
          <DialogDescription>
            Create scorer tablet sessions for each board. Scan the QR code on a tablet to pair it as a scorer.
          </DialogDescription>
        </DialogHeader>

        {groups.length === 0 ? (() => {
          const koRoundLabels: Record<string, string> = { QF: 'Quarter Final', SF: 'Semi Final', BRONZE: 'Bronze Medal Match', F: 'Final', GF: 'Grand Final', R64: 'R64', R32: 'R32', R16: 'R16' };
          const knockoutMatches = [...matches].filter((m: any) => !m.groupId).sort((a: any, b: any) => a.order - b.order);
          const roundOrder: string[] = [];
          knockoutMatches.forEach((m: any) => { if (!roundOrder.includes(m.roundKey)) roundOrder.push(m.roundKey); });
          const currentRoundKey = roundOrder.find(rk => knockoutMatches.filter((m: any) => m.roundKey === rk).some((m: any) => m.status !== 'COMPLETED')) || roundOrder[0];
          const currentRoundMatches = knockoutMatches.filter((m: any) => m.roundKey === currentRoundKey);
          const roundLabel = currentRoundKey ? (koRoundLabels[currentRoundKey] || currentRoundKey) : '';

          if (currentRoundMatches.length === 0) {
            return (
              <div className="text-center py-6">
                <p className="text-sm text-muted-foreground">No matches found. Start the tournament to generate boards.</p>
              </div>
            );
          }

          const configuredBoards: number = (tournament.settings as any)?.numBoards || currentRoundMatches.length;

          return (
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground font-semibold uppercase tracking-wider">
                Current Round: {roundLabel}
              </p>
              {Array.from({ length: configuredBoards }, (_, i) => i + 1).map((boardNumber: number) => {
                // Per-round modular: board N owns matches at positions N-1, N-1+numBoards, …
                const boardRoundMatches = currentRoundMatches.filter((_m: any, i: number) => (i % configuredBoards) + 1 === boardNumber);
                const match = boardRoundMatches.find((m: any) => m.status === 'IN_PROGRESS')
                  || boardRoundMatches.find((m: any) => m.playerAId && m.playerBId)
                  || boardRoundMatches[0]
                  || null;
                const session = boardSessions.find((s: any) => s.boardNumber === boardNumber);
                const isPaired = session?.pairedAt != null;
                const pairUrl = session ? `${window.location.origin}/pair?token=${session.pairingToken}` : null;
                const playerAName = match?.playerA?.name || 'TBD';
                const playerBName = match?.playerB?.name || 'TBD';
                const overlayUrl = match ? `${window.location.origin}/overlay/${match.id}` : null;

                return (
                  <div key={boardNumber} className="border rounded-xl p-4 space-y-3" data-testid={`device-board-${boardNumber}`}>
                    <div className="flex items-center justify-between">
                      <div>
                        <h3 className="font-bold text-sm">Board {boardNumber}</h3>
                        <p className="text-xs text-muted-foreground">{playerAName} vs {playerBName}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        {isPaired && boardStatuses[boardNumber] && (
                          <Badge variant="outline" className="text-xs text-green-600 border-green-300 gap-1">
                            <Wifi className="w-3 h-3" /> Online
                          </Badge>
                        )}
                        {isPaired && !boardStatuses[boardNumber] && (
                          <Badge variant="outline" className="text-xs text-amber-600 border-amber-300 gap-1">
                            <WifiOff className="w-3 h-3" /> Paired
                          </Badge>
                        )}
                        <Badge variant="outline" className="text-xs">
                          <Target className="w-3 h-3 mr-1" />
                          Board {boardNumber}
                        </Badge>
                      </div>
                    </div>

                    {session && pairUrl ? (
                      <div className="space-y-3">
                        <div className="flex justify-center bg-white rounded-lg p-4">
                          <QRCodeSVG value={pairUrl} size={160} level="M" />
                        </div>
                        <p className="text-xs text-center text-muted-foreground">
                          {isPaired ? "Tablet is paired. Scan again to re-pair a new device." : "Scan this QR code on the scorer tablet to pair it."}
                        </p>
                        <div className="flex gap-2">
                          <Input readOnly value={pairUrl} className="text-xs h-8" data-testid={`input-pair-url-${boardNumber}`} />
                          <Button size="icon" variant="outline" className="h-8 w-8 shrink-0"
                            onClick={() => { navigator.clipboard.writeText(pairUrl); toast({ title: `Pairing link copied!` }); }}
                            data-testid={`button-copy-pair-${boardNumber}`}
                          >
                            <Copy className="w-3 h-3" />
                          </Button>
                          <Button size="icon" variant="outline" className="h-8 w-8 shrink-0 text-destructive"
                            onClick={() => deleteSession.mutate(session.id)}
                            data-testid={`button-delete-session-${boardNumber}`}
                          >
                            <Trash2 className="w-3 h-3" />
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <Button className="w-full" variant="outline"
                        onClick={() => createSession.mutate(boardNumber)}
                        disabled={createSession.isPending}
                        data-testid={`button-create-scorer-${boardNumber}`}
                      >
                        {createSession.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <QrCode className="w-4 h-4 mr-2" />}
                        Create Scorer Tablet for Board {boardNumber}
                      </Button>
                    )}

                    {overlayUrl && (
                      <div className="pt-2 border-t">
                        <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1">
                          <Radio className="w-3 h-3" /> OBS Overlay
                        </p>
                        <div className="flex gap-2">
                          <Input readOnly value={overlayUrl} className="text-xs h-8" data-testid={`input-overlay-url-${boardNumber}`} />
                          <Button size="icon" variant="outline" className="h-8 w-8 shrink-0"
                            onClick={() => { navigator.clipboard.writeText(overlayUrl); toast({ title: "OBS URL copied!", description: "Paste this into OBS as a Browser Source." }); }}
                            data-testid={`button-copy-overlay-${boardNumber}`}
                          >
                            <Copy className="w-3 h-3" />
                          </Button>
                        </div>
                      </div>
                    )}
                    <div className="pt-2 border-t">
                      <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1">
                        <Monitor className="w-3 h-3" /> Post Match Card
                      </p>
                      <div className="flex gap-2">
                        <Input readOnly value={`${window.location.origin}/post-match-overlay/${tournament.id}/${boardNumber}`} className="text-xs h-8" data-testid={`input-post-match-url-${boardNumber}`} />
                        <Button size="icon" variant="outline" className="h-8 w-8 shrink-0"
                          onClick={() => { navigator.clipboard.writeText(`${window.location.origin}/post-match-overlay/${tournament.id}/${boardNumber}`); toast({ title: "Post Match URL copied!", description: "Paste into OBS as a Browser Source." }); }}
                          data-testid={`button-copy-post-match-${boardNumber}`}
                        >
                          <Copy className="w-3 h-3" />
                        </Button>
                        <Button size="icon" variant="outline" className="h-8 w-8 shrink-0"
                          onClick={() => setOverlaySettingsBoard(boardNumber)}
                          data-testid={`button-post-match-settings-${boardNumber}`}
                        >
                          <Settings className="w-3 h-3" />
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })() : (() => {
          const tSettings = (tournament.settings as any) || {};
          const isBoardRotation = tSettings.groupScheduleMode === 'board_rotation';
          const numBoardsForRotation: number = tSettings.numberOfBoards || Math.floor(sortedGroups.length / 2);
          const boardCount = isBoardRotation ? numBoardsForRotation : sortedGroups.length;
          const boardNumbers = Array.from({ length: boardCount }, (_, i) => i + 1);
          return (
          <div className="space-y-4">
            {boardNumbers.map((boardNumber: number) => {
              const session = boardSessions.find((s: any) => s.boardNumber === boardNumber);
              const isPaired = session?.pairedAt != null;
              const pairUrl = session ? `${window.location.origin}/pair?token=${session.pairingToken}` : null;
              const spectatorUrl = tournament.shareEnabled && tournament.shareToken
                ? `${window.location.origin}/public/t/${tournament.shareToken}/board/${boardNumber}`
                : null;

              let boardSubtitle: string;
              let overlayMatch: any;
              if (isBoardRotation) {
                const groupA = sortedGroups[(boardNumber - 1) * 2];
                const groupB = sortedGroups[(boardNumber - 1) * 2 + 1];
                boardSubtitle = [groupA?.name, groupB?.name].filter(Boolean).join(' & ');
                const boardGroupMatches = matches.filter((m: any) => m.boardNumber === boardNumber && m.groupId);
                const knockoutMatchesOnBoard = matches.filter((m: any) => !m.groupId && m.boardNumber === boardNumber);
                overlayMatch =
                  boardGroupMatches.find((m: any) => m.status === 'IN_PROGRESS') ||
                  boardGroupMatches.find((m: any) => m.status === 'PENDING' && m.playerAId && m.playerBId) ||
                  knockoutMatchesOnBoard.find((m: any) => m.status === 'IN_PROGRESS') ||
                  knockoutMatchesOnBoard.find((m: any) => m.status === 'PENDING' && m.playerAId && m.playerBId) ||
                  null;
              } else {
                const group = sortedGroups[boardNumber - 1];
                boardSubtitle = group?.name || '';
                const groupMatches = matches.filter((m: any) => m.groupId === group?.id);
                const knockoutMatchesOnBoard = matches.filter((m: any) => !m.groupId && m.boardNumber === boardNumber);
                overlayMatch =
                  groupMatches.find((m: any) => m.status === 'IN_PROGRESS') ||
                  groupMatches.find((m: any) => m.status === 'PENDING' && m.playerAId && m.playerBId) ||
                  knockoutMatchesOnBoard.find((m: any) => m.status === 'IN_PROGRESS') ||
                  knockoutMatchesOnBoard.find((m: any) => m.status === 'PENDING' && m.playerAId && m.playerBId) ||
                  null;
              }
              const overlayUrl = overlayMatch ? `${window.location.origin}/overlay/${overlayMatch.id}` : null;

              return (
                <div key={boardNumber} className="border rounded-xl p-4 space-y-3" data-testid={`device-board-${boardNumber}`}>
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="font-bold text-sm">Board {boardNumber}</h3>
                      <p className="text-xs text-muted-foreground">{boardSubtitle}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      {isPaired && boardStatuses[boardNumber] && (
                        <Badge variant="outline" className="text-xs text-green-600 border-green-300 gap-1">
                          <Wifi className="w-3 h-3" /> Online
                        </Badge>
                      )}
                      {isPaired && !boardStatuses[boardNumber] && (
                        <Badge variant="outline" className="text-xs text-amber-600 border-amber-300 gap-1">
                          <WifiOff className="w-3 h-3" /> Paired
                        </Badge>
                      )}
                      <Badge variant="outline" className="text-xs">
                        <Target className="w-3 h-3 mr-1" />
                        Board {boardNumber}
                      </Badge>
                    </div>
                  </div>

                  {session && pairUrl ? (
                    <div className="space-y-3">
                      <div className="flex justify-center bg-white rounded-lg p-4">
                        <QRCodeSVG value={pairUrl} size={160} level="M" />
                      </div>
                      <p className="text-xs text-center text-muted-foreground">
                        {isPaired ? "Tablet is paired. Scan again to re-pair a new device." : "Scan this QR code on the scorer tablet to pair it."}
                      </p>
                      <div className="flex gap-2">
                        <Input readOnly value={pairUrl} className="text-xs h-8" data-testid={`input-pair-url-${boardNumber}`} />
                        <Button
                          size="icon"
                          variant="outline"
                          className="h-8 w-8 shrink-0"
                          onClick={() => {
                            navigator.clipboard.writeText(pairUrl);
                            toast({ title: `Pairing link copied!` });
                          }}
                          data-testid={`button-copy-pair-${boardNumber}`}
                        >
                          <Copy className="w-3 h-3" />
                        </Button>
                        <Button
                          size="icon"
                          variant="outline"
                          className="h-8 w-8 shrink-0 text-destructive"
                          onClick={() => deleteSession.mutate(session.id)}
                          data-testid={`button-delete-session-${boardNumber}`}
                        >
                          <Trash2 className="w-3 h-3" />
                        </Button>
                      </div>

                      {spectatorUrl && (
                        <div className="pt-2 border-t">
                          <p className="text-xs text-muted-foreground mb-1">Spectator view (read-only):</p>
                          <div className="flex gap-2">
                            <Input readOnly value={spectatorUrl} className="text-xs h-8" data-testid={`input-spectator-url-${boardNumber}`} />
                            <Button
                              size="icon"
                              variant="outline"
                              className="h-8 w-8 shrink-0"
                              onClick={() => {
                                navigator.clipboard.writeText(spectatorUrl);
                                toast({ title: `Spectator link copied!` });
                              }}
                              data-testid={`button-copy-spectator-${boardNumber}`}
                            >
                              <Copy className="w-3 h-3" />
                            </Button>
                          </div>
                        </div>
                      )}

                    </div>
                  ) : (
                    <Button
                      className="w-full"
                      variant="outline"
                      onClick={() => createSession.mutate(boardNumber)}
                      disabled={createSession.isPending}
                      data-testid={`button-create-scorer-${boardNumber}`}
                    >
                      {createSession.isPending ? (
                        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                      ) : (
                        <QrCode className="w-4 h-4 mr-2" />
                      )}
                      Create Scorer Tablet for Board {boardNumber}
                    </Button>
                  )}

                  <div className="pt-2 border-t">
                    <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1">
                      <Radio className="w-3 h-3" /> OBS Overlay
                    </p>
                    {overlayUrl ? (
                      <div className="flex gap-2">
                        <Input readOnly value={overlayUrl} className="text-xs h-8" data-testid={`input-overlay-url-${boardNumber}`} />
                        <Button
                          size="icon"
                          variant="outline"
                          className="h-8 w-8 shrink-0"
                          onClick={() => {
                            navigator.clipboard.writeText(overlayUrl);
                            toast({ title: "OBS URL copied!", description: "Paste this into OBS as a Browser Source." });
                          }}
                          data-testid={`button-copy-overlay-${boardNumber}`}
                        >
                          <Copy className="w-3 h-3" />
                        </Button>
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground/60 italic">No active match on this board yet</p>
                    )}
                  </div>
                  <div className="pt-2 border-t">
                    <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1">
                      <Monitor className="w-3 h-3" /> Post Match Card
                    </p>
                    <div className="flex gap-2">
                      <Input readOnly value={`${window.location.origin}/post-match-overlay/${tournament.id}/${boardNumber}`} className="text-xs h-8" data-testid={`input-post-match-url-${boardNumber}`} />
                      <Button size="icon" variant="outline" className="h-8 w-8 shrink-0"
                        onClick={() => { navigator.clipboard.writeText(`${window.location.origin}/post-match-overlay/${tournament.id}/${boardNumber}`); toast({ title: "Post Match URL copied!", description: "Paste into OBS as a Browser Source." }); }}
                        data-testid={`button-copy-post-match-${boardNumber}`}
                      >
                        <Copy className="w-3 h-3" />
                      </Button>
                      <Button size="icon" variant="outline" className="h-8 w-8 shrink-0"
                        onClick={() => setOverlaySettingsBoard(boardNumber)}
                        data-testid={`button-post-match-settings-${boardNumber}`}
                      >
                        <Settings className="w-3 h-3" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        );
        })()
        }
      </DialogContent>
    </Dialog>
    <PostMatchOverlaySettings
      open={overlaySettingsBoard !== null}
      onOpenChange={(o) => { if (!o) setOverlaySettingsBoard(null); }}
      tournamentId={tournament.id}
      boardNumber={overlaySettingsBoard ?? 1}
    />
    </>
  );
}
