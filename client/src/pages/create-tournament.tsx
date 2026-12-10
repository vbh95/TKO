import { useEffect, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { LayoutShell } from "@/components/layout-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useCreateTournament } from "@/hooks/use-tournaments";
import { Loader2, Plus, Trophy, History, UserPlus, X, Copy, Users } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { getMainKnockoutQualifierCount } from "@shared/main-knockout-eligibility";
import { isThirdFourthPlaceEligible } from "@shared/third-fourth-place-bracket";
import {
  MAX_TOURNAMENT_CAPACITY,
  MIN_TOURNAMENT_CAPACITY,
  formatGroupSizeSummary,
  getBalancedGroupSizes,
} from "@shared/bye-utils";
import type { ReusableTournamentConfig } from "@shared/tournament-config";

export default function CreateTournament() {
  const [, setLocation] = useLocation();
  const searchString = useSearch();
  const fromParam = new URLSearchParams(searchString).get("from");
  const sourceTournamentId = fromParam && /^\d+$/.test(fromParam) ? parseInt(fromParam, 10) : null;
  const { mutate: create, isPending } = useCreateTournament();
  const { toast } = useToast();

  const { data: leaguesList = [] } = useQuery<Array<{ id: number; name: string }>>({
    queryKey: ['/api/leagues'],
  });
  const { data: templateConfig, isLoading: templateLoading, isError: templateError } = useQuery<ReusableTournamentConfig>({
    queryKey: ['/api/tournaments/:id/template', sourceTournamentId],
    queryFn: async () => {
      const res = await fetch(`/api/tournaments/${sourceTournamentId}/template`);
      if (!res.ok) {
        throw new Error("Could not load settings from that tournament.");
      }
      return res.json();
    },
    enabled: sourceTournamentId !== null,
    retry: false,
  });

  const appliedTemplateIdRef = useRef<number | null>(null);
  const [copiedFromName, setCopiedFromName] = useState<string | null>(null);

  const [isLegacy, setIsLegacy] = useState(false);
  const [name, setName] = useState("");
  const [eventDate, setEventDate] = useState("");
  const [leagueId, setLeagueId] = useState<number | null>(null);
  const [type, setType] = useState("ROUND_ROBIN");
  const [numBoards, setNumBoards] = useState(1);
  const [groupNumBoards, setGroupNumBoards] = useState(2);
  const [groupScheduleMode, setGroupScheduleMode] = useState<'standard' | 'board_rotation'>('standard');
  const [playerCapacity, setPlayerCapacity] = useState(8);
  const [randomize, setRandomize] = useState(true);
  const [groupCount, setGroupCount] = useState(1);
  const [groupBestOf, setGroupBestOf] = useState(3);
  const [knockoutBestOf, setKnockoutBestOf] = useState(5);
  const [r16BestOf, setR16BestOf] = useState(5);
  const [qfBestOf, setQfBestOf] = useState(5);
  const [sfBestOf, setSfBestOf] = useState(7);
  const [fBestOf, setFBestOf] = useState(9);
  const [seeded, setSeeded] = useState(true);
  const [useSets, setUseSets] = useState(false);
  const [enableBronzeMedalMatch, setEnableBronzeMedalMatch] = useState(false);
  const [bronzeMedalBestOf, setBronzeMedalBestOf] = useState(7);
  const [enableThirdPlaceBracket, setEnableThirdPlaceBracket] = useState(false);
  const [tpQfBestOf, setTpQfBestOf] = useState(3);
  const [tpSfBestOf, setTpSfBestOf] = useState(5);
  const [tpFBestOf, setTpFBestOf] = useState(7);
  const [enableThirdAndFourthPlaceBracket, setEnableThirdAndFourthPlaceBracket] = useState(false);
  const [t34R16BestOf, setT34R16BestOf] = useState(5);
  const [t34QfBestOf, setT34QfBestOf] = useState(5);
  const [t34SfBestOf, setT34SfBestOf] = useState(5);
  const [t34FBestOf, setT34FBestOf] = useState(7);
  const [pointsForWin, setPointsForWin] = useState(2);
  const [pointsForLoss, setPointsForLoss] = useState(0);
  const [collabEmails, setCollabEmails] = useState<string[]>([]);
  const [collabInput, setCollabInput] = useState("");

  const hasGroups = type === "ROUND_ROBIN" || type === "MULTI_STAGE";
  const supportsBoardRotation = hasGroups && groupCount >= (type === "MULTI_STAGE" ? 2 : 4);

  const koPlayerCount = type === "MULTI_STAGE" ? groupCount * 2 : playerCapacity;
  const koNextPow2 = (n: number) => {
    let p = 1;
    while (p < n) p *= 2;
    return p;
  };
  const koTotalSlots = koNextPow2(Math.max(koPlayerCount, 2));
  const showR16 = (type === "KNOCKOUT" || type === "MULTI_STAGE") && koTotalSlots >= 16;
  const showQF = type === "DOUBLE_ELIMINATION" || ((type === "KNOCKOUT" || type === "MULTI_STAGE") && koTotalSlots >= 8);
  const showSF = type === "DOUBLE_ELIMINATION" || ((type === "KNOCKOUT" || type === "MULTI_STAGE") && koTotalSlots >= 4);

  const mainKnockoutQualifierCount = getMainKnockoutQualifierCount(
    type,
    playerCapacity,
    groupCount,
  );
  const bronzeMedalEligible =
    (type === "KNOCKOUT" || type === "MULTI_STAGE") &&
    mainKnockoutQualifierCount >= 4 &&
    showSF;

  const thirdPlaceEligible =
    type === "MULTI_STAGE" &&
    groupCount >= 2 &&
    getBalancedGroupSizes(playerCapacity, groupCount).every(size => size >= 3);
  const showTpQF = groupCount >= 5;
  const showTpSF = groupCount >= 3;

  const thirdFourthEligible = isThirdFourthPlaceEligible(
    type,
    playerCapacity,
    groupCount,
    2,
  );
  const showT34R16 = groupCount >= 5;
  const showT34QF = groupCount >= 3;
  const showT34SF = groupCount >= 2;

  const groupSizeSummary = hasGroups ? formatGroupSizeSummary(playerCapacity, groupCount) : "";

  useEffect(() => {
    if (!templateConfig || appliedTemplateIdRef.current === templateConfig.sourceTournamentId) return;
    appliedTemplateIdRef.current = templateConfig.sourceTournamentId;
    const s = templateConfig.settings || {};
    setCopiedFromName(templateConfig.sourceTournamentName);
    setType(templateConfig.type);
    setLeagueId(templateConfig.leagueId ?? null);
    if (s.targetCapacity !== undefined) setPlayerCapacity(s.targetCapacity);
    if (s.randomizeSeeds !== undefined) setRandomize(Boolean(s.randomizeSeeds));
    if (s.groupCount !== undefined) setGroupCount(s.groupCount);
    if (s.groupBestOf !== undefined) setGroupBestOf(s.groupBestOf);
    if (s.knockoutBestOf !== undefined) setKnockoutBestOf(s.knockoutBestOf);
    if (s.knockoutBestOfByRound?.lastSixteen !== undefined) setR16BestOf(s.knockoutBestOfByRound.lastSixteen);
    if (s.knockoutBestOfByRound?.quarterFinal !== undefined) setQfBestOf(s.knockoutBestOfByRound.quarterFinal);
    if (s.knockoutBestOfByRound?.semiFinal !== undefined) setSfBestOf(s.knockoutBestOfByRound.semiFinal);
    if (s.knockoutBestOfByRound?.final !== undefined) setFBestOf(s.knockoutBestOfByRound.final);
    if (s.seeded !== undefined) setSeeded(Boolean(s.seeded));
    if (s.pointsForWin !== undefined) setPointsForWin(s.pointsForWin);
    if (s.pointsForLoss !== undefined) setPointsForLoss(s.pointsForLoss);
    if (s.numBoards !== undefined) setNumBoards(s.numBoards);
    if (s.useSets !== undefined) setUseSets(Boolean(s.useSets));
    setGroupScheduleMode(s.groupScheduleMode === "board_rotation" ? "board_rotation" : "standard");
    if (s.numberOfBoards !== undefined) setGroupNumBoards(s.numberOfBoards);
    setEnableThirdPlaceBracket(Boolean(s.enableThirdPlaceBracket));
    if (s.thirdPlaceBestOfByRound?.quarterFinal !== undefined) setTpQfBestOf(s.thirdPlaceBestOfByRound.quarterFinal);
    if (s.thirdPlaceBestOfByRound?.semiFinal !== undefined) setTpSfBestOf(s.thirdPlaceBestOfByRound.semiFinal);
    if (s.thirdPlaceBestOfByRound?.final !== undefined) setTpFBestOf(s.thirdPlaceBestOfByRound.final);
    setEnableThirdAndFourthPlaceBracket(Boolean(s.enableThirdAndFourthPlaceBracket));
    if (s.thirdAndFourthPlaceBestOfByRound?.lastSixteen !== undefined) setT34R16BestOf(s.thirdAndFourthPlaceBestOfByRound.lastSixteen);
    if (s.thirdAndFourthPlaceBestOfByRound?.quarterFinal !== undefined) setT34QfBestOf(s.thirdAndFourthPlaceBestOfByRound.quarterFinal);
    if (s.thirdAndFourthPlaceBestOfByRound?.semiFinal !== undefined) setT34SfBestOf(s.thirdAndFourthPlaceBestOfByRound.semiFinal);
    if (s.thirdAndFourthPlaceBestOfByRound?.final !== undefined) setT34FBestOf(s.thirdAndFourthPlaceBestOfByRound.final);
    setEnableBronzeMedalMatch(Boolean(s.enableBronzeMedalMatch));
    if (s.bronzeMedalBestOf !== undefined) setBronzeMedalBestOf(s.bronzeMedalBestOf);
  }, [templateConfig]);

  useEffect(() => {
    if (templateError) {
      toast({
        title: "Could not load source settings",
        description: "Starting with default tournament settings instead.",
        variant: "destructive",
      });
    }
  }, [templateError, toast]);

  const handleClearCopiedTemplate = () => {
    appliedTemplateIdRef.current = null;
    setCopiedFromName(null);
    setLeagueId(null);
    setType("ROUND_ROBIN");
    setPlayerCapacity(8);
    setRandomize(true);
    setGroupCount(1);
    setGroupBestOf(3);
    setKnockoutBestOf(5);
    setR16BestOf(5);
    setQfBestOf(5);
    setSfBestOf(7);
    setFBestOf(9);
    setSeeded(true);
    setPointsForWin(2);
    setPointsForLoss(0);
    setNumBoards(1);
    setUseSets(false);
    setGroupScheduleMode("standard");
    setGroupNumBoards(2);
    setEnableThirdPlaceBracket(false);
    setTpQfBestOf(3);
    setTpSfBestOf(5);
    setTpFBestOf(7);
    setEnableThirdAndFourthPlaceBracket(false);
    setT34R16BestOf(5);
    setT34QfBestOf(5);
    setT34SfBestOf(5);
    setT34FBestOf(7);
    setEnableBronzeMedalMatch(false);
    setBronzeMedalBestOf(7);
    setLocation("/create");
  };

  useEffect(() => {
    if (!bronzeMedalEligible) setEnableBronzeMedalMatch(false);
  }, [bronzeMedalEligible]);

  useEffect(() => {
    if (!thirdFourthEligible) setEnableThirdAndFourthPlaceBracket(false);
  }, [thirdFourthEligible]);

  useEffect(() => {
    if (!thirdPlaceEligible) setEnableThirdPlaceBracket(false);
  }, [thirdPlaceEligible]);

  const handleDateInput = (value: string) => {
    const digits = value.replace(/\D/g, '');
    let formatted = '';
    for (let i = 0; i < digits.length && i < 8; i++) {
      if (i === 2 || i === 4) formatted += '/';
      formatted += digits[i];
    }
    setEventDate(formatted);
  };

  const parseEventDate = (ddmmyyyy: string): string | null => {
    const parts = ddmmyyyy.split('/');
    if (parts.length !== 3) return null;
    const [dd, mm, yyyy] = parts;
    if (dd.length !== 2 || mm.length !== 2 || yyyy.length !== 4) return null;
    const day = parseInt(dd), month = parseInt(mm), year = parseInt(yyyy);
    if (isNaN(day) || isNaN(month) || isNaN(year)) return null;
    if (month < 1 || month > 12 || day < 1 || year < 1900) return null;
    const daysInMonth = new Date(year, month, 0).getDate();
    if (day > daysInMonth) return null;
    return `${yyyy}-${mm}-${dd}`;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (!eventDate || !parseEventDate(eventDate)) {
      toast({
        title: "Date required",
        description: "Please enter a valid tournament date in DD/MM/YYYY format.",
        variant: "destructive",
      });
      return;
    }

    if (playerCapacity < MIN_TOURNAMENT_CAPACITY || playerCapacity > MAX_TOURNAMENT_CAPACITY) {
      toast({
        title: "Invalid player capacity",
        description: `Number of players must be between ${MIN_TOURNAMENT_CAPACITY} and ${MAX_TOURNAMENT_CAPACITY}.`,
        variant: "destructive",
      });
      return;
    }

    if (hasGroups && playerCapacity < groupCount) {
      toast({
        title: "Not enough players for groups",
        description: `At least ${groupCount} player positions are required for ${groupCount} groups.`,
        variant: "destructive",
      });
      return;
    }

    if (type === "MULTI_STAGE" && enableThirdPlaceBracket && !thirdPlaceEligible) {
      toast({
        title: "Not enough players per group",
        description: "Each group needs at least three players for the 3rd-place consolation bracket.",
        variant: "destructive",
      });
      return;
    }

    if (enableThirdAndFourthPlaceBracket && !thirdFourthEligible) {
      toast({
        title: "Configuration not eligible",
        description: "The 3rd & 4th place bracket requires 2–8 groups, at least four players in every group, and the top two qualifying for the main knockout.",
        variant: "destructive",
      });
      return;
    }

    // Legacy tournaments retain their placeholder player creation workflow;
    // Live tournaments start with zero registered players in a pre-start state.
    const initialPlayerNames = isLegacy
      ? Array.from({ length: playerCapacity }, (_, i) => `Player ${i + 1}`)
      : [];

    create({
      name,
      type,
      leagueId,
      playerNames: initialPlayerNames,
      randomize,
      isLegacy,
      eventDate: parseEventDate(eventDate),
      settings: {
        targetCapacity: playerCapacity,
        randomizeSeeds: randomize,
        groupCount: hasGroups ? groupCount : undefined,
        groupBestOf: hasGroups ? groupBestOf : undefined,
        knockoutBestOf: (type === "KNOCKOUT" || type === "DOUBLE_ELIMINATION") ? knockoutBestOf : undefined,
        knockoutBestOfByRound: (type === "KNOCKOUT" || type === "MULTI_STAGE" || type === "DOUBLE_ELIMINATION") ? {
          ...(showR16 ? { lastSixteen: r16BestOf } : {}),
          ...(showQF ? { quarterFinal: qfBestOf } : {}),
          ...(showSF ? { semiFinal: sfBestOf } : {}),
          final: fBestOf,
        } : undefined,
        seeded: (type === "KNOCKOUT" || type === "MULTI_STAGE") ? seeded : undefined,
        numBoards: type === "KNOCKOUT" ? numBoards : undefined,
        useSets: type === "KNOCKOUT" ? useSets : undefined,
        pointsForWin: hasGroups ? pointsForWin : undefined,
        pointsForLoss: hasGroups ? pointsForLoss : undefined,
        groupScheduleMode: supportsBoardRotation ? groupScheduleMode : undefined,
        numberOfBoards: supportsBoardRotation && groupScheduleMode === 'board_rotation' ? groupNumBoards : undefined,
        enableThirdPlaceBracket: type === "MULTI_STAGE" && thirdPlaceEligible && enableThirdPlaceBracket ? true : undefined,
        thirdPlaceBestOfByRound: type === "MULTI_STAGE" && thirdPlaceEligible && enableThirdPlaceBracket ? {
          ...(showTpQF ? { quarterFinal: tpQfBestOf } : {}),
          ...(showTpSF ? { semiFinal: tpSfBestOf } : {}),
          final: tpFBestOf,
        } : undefined,
        enableThirdAndFourthPlaceBracket:
          type === "MULTI_STAGE" && thirdFourthEligible && enableThirdAndFourthPlaceBracket
            ? true
            : undefined,
        thirdAndFourthPlaceBestOfByRound:
          type === "MULTI_STAGE" && thirdFourthEligible && enableThirdAndFourthPlaceBracket
            ? {
                ...(showT34R16 ? { lastSixteen: t34R16BestOf } : {}),
                ...(showT34QF ? { quarterFinal: t34QfBestOf } : {}),
                ...(showT34SF ? { semiFinal: t34SfBestOf } : {}),
                final: t34FBestOf,
              }
            : undefined,
        enableBronzeMedalMatch: bronzeMedalEligible && enableBronzeMedalMatch ? true : undefined,
        bronzeMedalBestOf: bronzeMedalEligible && enableBronzeMedalMatch
          ? bronzeMedalBestOf
          : undefined,
      },
    }, {
      onSuccess: async (newTournament) => {
        if (collabEmails.length > 0) {
          for (const email of collabEmails) {
            try {
              await fetch(`/api/tournaments/${newTournament.id}/collaborators`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email }),
              });
            } catch {}
          }
        }
        toast({
          title: "Tournament Created",
          description: isLegacy
            ? "Legacy tournament ready for result entry."
            : "Tournament saved. Add players in the Players tab whenever you are ready.",
        });
        setLocation(`/tournaments/${newTournament.id}`);
      },
    });
  };

  return (
    <LayoutShell>
      <div className="max-w-3xl mx-auto space-y-8">
        <div>
          <h1 className="text-3xl font-display font-bold tracking-tight">Create New Tournament</h1>
          <p className="text-muted-foreground mt-1">
            Configure your tournament format and capacity. You can register players in the Players tab before starting.
          </p>
          {templateLoading && (
            <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Loading tournament settings...
            </div>
          )}
          {copiedFromName && (
            <div
              className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/20 bg-primary/5 px-3.5 py-2.5 text-xs"
              data-testid="banner-copied-from"
            >
              <div className="flex items-center gap-2 text-foreground">
                <Copy className="w-3.5 h-3.5 text-primary shrink-0" />
                <span>
                  Settings copied from <span className="font-semibold">{copiedFromName}</span>. Name, date, and player registrations start blank.
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={handleClearCopiedTemplate}
                data-testid="button-clear-copied-template"
              >
                Reset to defaults
              </Button>
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          <Card>
            <CardContent className="pt-6 space-y-6">
              <div className="flex items-center gap-2 mb-2">
                <div className="p-2 bg-primary/10 rounded-lg text-primary">
                  <Trophy className="w-5 h-5" />
                </div>
                <h2 className="text-xl font-bold">Tournament Configuration</h2>
              </div>

              <div className="space-y-6">
                {/* 1. Legacy toggle section */}
                <div className="flex items-center justify-between border rounded-xl p-4" data-testid="toggle-legacy">
                  <div className="space-y-0.5">
                    <Label className="text-base flex items-center gap-2">
                      <History className="w-4 h-4" />
                      Legacy Tournament
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      For entering past tournament results manually. No live features.
                    </p>
                  </div>
                  <Switch checked={isLegacy} onCheckedChange={setIsLegacy} />
                </div>

                {/* 2. Tournament Name */}
                <div className="space-y-2">
                  <Label htmlFor="name">Tournament Name</Label>
                  <Input
                    id="name"
                    placeholder="e.g. Friday Night Darts"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    className="h-12 text-lg"
                    data-testid="input-tournament-name"
                  />
                </div>

                {/* 3. Tournament Date */}
                <div className="space-y-2" data-testid="input-event-date-wrapper">
                  <Label htmlFor="eventDate">
                    Tournament Date <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    id="eventDate"
                    type="text"
                    inputMode="numeric"
                    placeholder="DD/MM/YYYY"
                    value={eventDate}
                    onChange={(e) => handleDateInput(e.target.value)}
                    maxLength={10}
                    className="h-12 text-lg"
                    data-testid="input-event-date"
                    required
                  />
                </div>

                {/* 4. League dropdown */}
                {leaguesList.length > 0 && (
                  <div className="space-y-2">
                    <Label>League (optional)</Label>
                    <Select
                      value={leagueId?.toString() ?? "none"}
                      onValueChange={(val) => setLeagueId(val === "none" ? null : parseInt(val))}
                    >
                      <SelectTrigger className="h-12" data-testid="select-league">
                        <SelectValue placeholder="No league" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">No league</SelectItem>
                        {leaguesList.map(l => (
                          <SelectItem key={l.id} value={l.id.toString()}>{l.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {/* 5. Tournament Format */}
                <div className="space-y-2">
                  <Label htmlFor="type">Tournament Format</Label>
                  <Select value={type} onValueChange={setType}>
                    <SelectTrigger id="type" className="h-12" data-testid="select-tournament-format">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ROUND_ROBIN">Round Robin</SelectItem>
                      <SelectItem value="KNOCKOUT">Knockout</SelectItem>
                      <SelectItem value="DOUBLE_ELIMINATION">Double Elimination</SelectItem>
                      <SelectItem value="MULTI_STAGE">Multi-Stage (Groups &amp; Knockout)</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    {type === "ROUND_ROBIN" && "Every player plays every other player. Best for leagues."}
                    {type === "KNOCKOUT" && "Standard bracket. Loser goes home."}
                    {type === "DOUBLE_ELIMINATION" && "Two losses to be eliminated. Winners & Losers brackets."}
                    {type === "MULTI_STAGE" && "Players start in groups and advance to a knockout bracket."}
                  </p>
                </div>

                {/* 6. Number of Boards */}
                {type === "KNOCKOUT" && (
                  <div className="space-y-2">
                    <Label htmlFor="numBoards">Number of Boards</Label>
                    <Select value={numBoards.toString()} onValueChange={(v) => setNumBoards(parseInt(v))}>
                      <SelectTrigger id="numBoards" className="h-12" data-testid="select-num-boards">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {[1, 2, 4, 8].map(n => (
                          <SelectItem key={n} value={n.toString()}>{n} {n === 1 ? 'Board' : 'Boards'}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">How many scorer tablets will be used simultaneously</p>
                  </div>
                )}

                {supportsBoardRotation && groupScheduleMode === 'board_rotation' && (
                  <div className="space-y-2">
                    <Label htmlFor="groupNumBoards">Number of Boards</Label>
                    <Select
                      value={groupNumBoards.toString()}
                      onValueChange={(val) => setGroupNumBoards(parseInt(val))}
                    >
                      <SelectTrigger id="groupNumBoards" className="h-12" data-testid="select-group-num-boards">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(type === "MULTI_STAGE" ? [1, 2, 3, 4, 6, 8] : [2, 4, 6, 8]).map(n => (
                          <SelectItem key={n} value={n.toString()}>{n} Board{n > 1 ? 's' : ''}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {groupCount / groupNumBoards !== 2 && (
                      <p className="text-xs text-muted-foreground">
                        For board rotation, the number of groups should be twice the number of boards (currently {groupCount} groups ÷ {groupNumBoards} boards = {(groupCount / groupNumBoards).toFixed(1)}). Scheduling will fall back to standard if invalid.
                      </p>
                    )}
                  </div>
                )}

                {/* 7. Board Rotation toggle */}
                {supportsBoardRotation && (
                  <div className="flex items-center justify-between border rounded-xl p-4">
                    <div className="space-y-0.5">
                      <Label htmlFor="boardRotationToggle" className="text-base cursor-pointer">Board Rotation</Label>
                      <p className="text-xs text-muted-foreground">
                        Share each board between two alternating groups during the group stage.
                      </p>
                    </div>
                    <Switch
                      id="boardRotationToggle"
                      checked={groupScheduleMode === 'board_rotation'}
                      onCheckedChange={(checked) => setGroupScheduleMode(checked ? 'board_rotation' : 'standard')}
                      data-testid="toggle-board-rotation"
                    />
                  </div>
                )}

                {/* 8. Number of Players (Configured Capacity) */}
                <div className="space-y-2">
                  <Label htmlFor="playerCapacity" className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-primary" />
                    Number of Players
                  </Label>
                  <Input
                    id="playerCapacity"
                    type="number"
                    min={MIN_TOURNAMENT_CAPACITY}
                    max={MAX_TOURNAMENT_CAPACITY}
                    value={playerCapacity}
                    onChange={(e) => {
                      const parsed = parseInt(e.target.value, 10);
                      if (!isNaN(parsed)) {
                        setPlayerCapacity(Math.max(MIN_TOURNAMENT_CAPACITY, Math.min(MAX_TOURNAMENT_CAPACITY, parsed)));
                      }
                    }}
                    className="h-12 text-lg"
                    data-testid="input-player-capacity"
                    required
                  />
                  <p className="text-xs text-muted-foreground" data-testid="text-capacity-summary">
                    {isLegacy
                      ? `Creates ${playerCapacity} placeholder players (Player 1 – Player ${playerCapacity}) that you can rename after creation.`
                      : hasGroups && groupSizeSummary
                        ? `Configured capacity: ${groupSizeSummary}. Missing attendance on the day will automatically become evenly distributed BYEs when you start.`
                        : `Configured tournament capacity (${MIN_TOURNAMENT_CAPACITY}–${MAX_TOURNAMENT_CAPACITY}). Register real players in the Players tab before starting.`}
                  </p>
                </div>

                {/* 9. Randomise Seeds toggle */}
                <div className="flex items-center justify-between border rounded-xl p-4">
                  <div className="space-y-0.5">
                    <Label htmlFor="randomizeSeeds" className="text-base cursor-pointer">Randomise Seeds</Label>
                    <p className="text-xs text-muted-foreground">Shuffle player order when generating groups and matches</p>
                  </div>
                  <Switch
                    id="randomizeSeeds"
                    checked={randomize}
                    onCheckedChange={setRandomize}
                    data-testid="toggle-randomize-seeds"
                  />
                </div>

                {/* 10. Number of Groups */}
                {hasGroups && (
                  <div className="space-y-2">
                    <Label htmlFor="groupCount">Number of Groups</Label>
                    <Select
                      value={groupCount.toString()}
                      onValueChange={(val) => {
                        const nextGroups = parseInt(val, 10);
                        setGroupCount(nextGroups);
                        if (nextGroups < (type === "MULTI_STAGE" ? 2 : 4)) {
                          setGroupScheduleMode('standard');
                        }
                      }}
                    >
                      <SelectTrigger id="groupCount" className="h-12" data-testid="select-group-count">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(type === "MULTI_STAGE" ? [1, 2, 3, 4, 5, 6, 7, 8] : [1, 2, 4, 8]).map(n => (
                          <SelectItem key={n} value={n.toString()}>{n} Group{n > 1 ? 's' : ''}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {groupSizeSummary && (
                      <p className="text-xs text-muted-foreground" data-testid="text-group-size-summary">
                        Structure: {groupSizeSummary}
                      </p>
                    )}
                  </div>
                )}

                {/* 11. Group Stage Format section */}
                {hasGroups && (
                  <div className="space-y-3 border rounded-xl p-4 bg-muted/30">
                    <Label className="text-base font-bold">Group Stage Format</Label>
                    <div className="space-y-2">
                      <Label htmlFor="groupBestOf" className="text-xs text-muted-foreground">Match Format</Label>
                      <Select
                        value={groupBestOf.toString()}
                        onValueChange={(val) => setGroupBestOf(parseInt(val))}
                      >
                        <SelectTrigger id="groupBestOf" className="h-11" data-testid="select-group-best-of">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {[1, 3, 5, 7, 9, 11].map(n => (
                            <SelectItem key={n} value={n.toString()}>Best of {n} legs</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                )}

                {/* 12. Existing knockout and round-specific match format settings */}
                {(type === "KNOCKOUT" || type === "DOUBLE_ELIMINATION" || type === "MULTI_STAGE") && (
                  <div className="space-y-4 border rounded-xl p-4 bg-muted/30">
                    <Label className="text-base font-bold">Knockout Stage Formats</Label>

                    <div className={`grid gap-4 ${showR16 ? "md:grid-cols-4" : showQF ? "md:grid-cols-3" : showSF ? "grid-cols-2" : "grid-cols-1"}`}>
                      {showR16 && (
                        <div className="space-y-2">
                          <Label htmlFor="r16BestOf">Last 16</Label>
                          <Select value={r16BestOf.toString()} onValueChange={(v) => setR16BestOf(parseInt(v))}>
                            <SelectTrigger id="r16BestOf" className="h-10">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {[1, 3, 5, 7, 9, 11, 21].map(n => (
                                <SelectItem key={n} value={n.toString()}>Best of {n}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      )}

                      {showQF && (
                        <div className="space-y-2">
                          <Label htmlFor="qfBestOf">Quarter Finals</Label>
                          <Select value={qfBestOf.toString()} onValueChange={(v) => setQfBestOf(parseInt(v))}>
                            <SelectTrigger id="qfBestOf" className="h-10">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {[1, 3, 5, 7, 9, 11, 21].map(n => (
                                <SelectItem key={n} value={n.toString()}>Best of {n}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      )}

                      {showSF && (
                        <div className="space-y-2">
                          <Label htmlFor="sfBestOf">Semi Finals</Label>
                          <Select value={sfBestOf.toString()} onValueChange={(v) => setSfBestOf(parseInt(v))}>
                            <SelectTrigger id="sfBestOf" className="h-10">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {[1, 3, 5, 7, 9, 11, 21].map(n => (
                                <SelectItem key={n} value={n.toString()}>Best of {n}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      )}

                      <div className="space-y-2">
                        <Label htmlFor="fBestOf">Grand Final</Label>
                        <Select value={fBestOf.toString()} onValueChange={(v) => setFBestOf(parseInt(v))}>
                          <SelectTrigger id="fBestOf" className="h-10">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {[1, 3, 5, 7, 9, 11, 21].map(n => (
                              <SelectItem key={n} value={n.toString()}>Best of {n}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    {type === "DOUBLE_ELIMINATION" && (
                      <div className="space-y-2">
                        <Label htmlFor="knockoutBestOf">All Other Bracket Matches</Label>
                        <Select
                          value={knockoutBestOf.toString()}
                          onValueChange={(val) => setKnockoutBestOf(parseInt(val))}
                        >
                          <SelectTrigger id="knockoutBestOf" className="h-10">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {[1, 3, 5, 7, 9, 11, 21].map(n => (
                              <SelectItem key={n} value={n.toString()}>Best of {n}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}

                    {(type === "KNOCKOUT" || type === "MULTI_STAGE") && (
                      <div className="flex items-center justify-between border rounded-xl p-3 bg-background">
                        <div className="space-y-0.5">
                          <Label className="text-sm font-medium">Seeded Bracket</Label>
                          <p className="text-xs text-muted-foreground">
                            {type === "MULTI_STAGE"
                              ? "Keep same-group qualifiers apart until final"
                              : "Highest seeds play lowest seeds in first round"}
                          </p>
                        </div>
                        <Switch checked={seeded} onCheckedChange={setSeeded} />
                      </div>
                    )}

                    {type === "KNOCKOUT" && (
                      <div className="flex items-center justify-between border rounded-xl p-3 bg-background">
                        <div className="space-y-0.5">
                          <Label className="text-sm font-medium">Use Sets</Label>
                          <p className="text-xs text-muted-foreground">Play matches in sets (each set won by winning legs)</p>
                        </div>
                        <Switch checked={useSets} onCheckedChange={setUseSets} data-testid="toggle-use-sets" />
                      </div>
                    )}
                  </div>
                )}

                {/* 13. Bronze Medal Match toggle */}
                {(type === "KNOCKOUT" || type === "MULTI_STAGE") && (
                  <div className="space-y-3 border rounded-xl p-4 bg-orange-50/50 dark:bg-orange-950/20 border-orange-200/60 dark:border-orange-800/40">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-4">
                        <Label
                          htmlFor="enableBronzeMedalMatch"
                          className={bronzeMedalEligible
                            ? "cursor-pointer text-base"
                            : "cursor-not-allowed text-base text-muted-foreground"}
                        >
                          Bronze Medal Match
                        </Label>
                        <Switch
                          id="enableBronzeMedalMatch"
                          checked={enableBronzeMedalMatch}
                          onCheckedChange={setEnableBronzeMedalMatch}
                          disabled={!bronzeMedalEligible}
                          data-testid="toggle-bronze-medal-match"
                        />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        The two losing semifinalists from the main knockout play to determine 3rd and 4th place overall.
                      </p>
                      {!bronzeMedalEligible && (
                        <p className="text-xs text-muted-foreground" data-testid="text-bronze-requirement">
                          Requires at least 4 players in the main knockout.
                        </p>
                      )}
                    </div>
                    {bronzeMedalEligible && enableBronzeMedalMatch && (
                      <div className="space-y-1.5">
                        <Label htmlFor="bronzeMedalBestOf" className="text-xs text-muted-foreground">
                          Best of
                        </Label>
                        <Select
                          value={bronzeMedalBestOf.toString()}
                          onValueChange={value => setBronzeMedalBestOf(parseInt(value, 10))}
                        >
                          <SelectTrigger id="bronzeMedalBestOf" className="h-9" data-testid="select-bronze-best-of">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {[1, 3, 5, 7, 9, 11, 21].map(value => (
                              <SelectItem key={value} value={value.toString()}>
                                Best of {value}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </div>
                )}

                {/* 14. 3rd Place Consolation Bracket toggle */}
                {type === "MULTI_STAGE" && groupCount >= 2 && (
                  <div className="space-y-3 border rounded-xl p-4">
                    <div className="flex items-center justify-between gap-4">
                      <Label
                        htmlFor="enableThirdPlaceBracket"
                        className={thirdPlaceEligible
                          ? "cursor-pointer text-base"
                          : "cursor-not-allowed text-base text-muted-foreground"}
                      >
                        3rd Place Consolation Bracket
                      </Label>
                      <Switch
                        id="enableThirdPlaceBracket"
                        checked={enableThirdPlaceBracket}
                        onCheckedChange={(checked) => {
                          setEnableThirdPlaceBracket(checked);
                          if (checked) setEnableThirdAndFourthPlaceBracket(false);
                        }}
                        disabled={!thirdPlaceEligible}
                        data-testid="toggle-third-place-bracket"
                      />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Runs a separate knockout competition for all players who finish 3rd in their group during the group stage.
                    </p>
                    {!thirdPlaceEligible && (
                      <p className="text-xs text-muted-foreground">
                        Requires at least 3 players in every group.
                      </p>
                    )}

                    {thirdPlaceEligible && enableThirdPlaceBracket && (
                      <div className="space-y-3 border rounded-xl p-3 bg-amber-50/50 dark:bg-amber-950/20 border-amber-200/60 dark:border-amber-800/40">
                        <Label className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                          3rd Place Bracket Formats
                        </Label>
                        <div className={`grid gap-3 ${showTpQF ? "md:grid-cols-3" : "grid-cols-2"}`}>
                          {showTpQF && (
                            <div className="space-y-1.5">
                              <Label htmlFor="tpQfBestOf" className="text-xs text-muted-foreground">Quarter Finals</Label>
                              <Select value={tpQfBestOf.toString()} onValueChange={(v) => setTpQfBestOf(parseInt(v))}>
                                <SelectTrigger id="tpQfBestOf" className="h-9" data-testid="select-tp-qf-best-of">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {[1, 3, 5, 7, 9, 11].map(n => (
                                    <SelectItem key={n} value={n.toString()}>Best of {n}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                          )}
                          {showTpSF && (
                            <div className="space-y-1.5">
                              <Label htmlFor="tpSfBestOf" className="text-xs text-muted-foreground">Semi Finals</Label>
                              <Select value={tpSfBestOf.toString()} onValueChange={(v) => setTpSfBestOf(parseInt(v))}>
                                <SelectTrigger id="tpSfBestOf" className="h-9" data-testid="select-tp-sf-best-of">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {[1, 3, 5, 7, 9, 11].map(n => (
                                    <SelectItem key={n} value={n.toString()}>Best of {n}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                          )}
                          <div className="space-y-1.5">
                            <Label htmlFor="tpFBestOf" className="text-xs text-muted-foreground">Final</Label>
                            <Select value={tpFBestOf.toString()} onValueChange={(v) => setTpFBestOf(parseInt(v))}>
                              <SelectTrigger id="tpFBestOf" className="h-9" data-testid="select-tp-f-best-of">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {[1, 3, 5, 7, 9, 11].map(n => (
                                  <SelectItem key={n} value={n.toString()}>Best of {n}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 15. 3rd/4th Place Consolation Bracket toggle */}
                {type === "MULTI_STAGE" && (
                  <div className="space-y-3 border rounded-xl p-4">
                    <div className="flex items-center justify-between gap-4">
                      <Label
                        htmlFor="enableThirdAndFourthPlaceBracket"
                        className={thirdFourthEligible
                          ? "cursor-pointer text-base"
                          : "cursor-not-allowed text-base text-muted-foreground"}
                      >
                        3rd &amp; 4th Place Consolation Bracket
                      </Label>
                      <Switch
                        id="enableThirdAndFourthPlaceBracket"
                        checked={enableThirdAndFourthPlaceBracket}
                        onCheckedChange={(checked) => {
                          setEnableThirdAndFourthPlaceBracket(checked);
                          if (checked) setEnableThirdPlaceBracket(false);
                        }}
                        disabled={!thirdFourthEligible}
                        data-testid="toggle-third-fourth-place-bracket"
                      />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Players finishing 3rd and 4th in each group qualify for a separate knockout bracket. Players finishing 1st and 2nd qualify for the main knockout bracket, while players finishing 5th or lower are eliminated.
                    </p>
                    {!thirdFourthEligible && (
                      <p className="text-xs text-muted-foreground" data-testid="text-third-fourth-requirement">
                        Requires 2–8 groups with at least four players in every group and the top two players qualifying for the main knockout.
                      </p>
                    )}

                    {thirdFourthEligible && enableThirdAndFourthPlaceBracket && (
                      <div className="space-y-3 border rounded-xl p-3 bg-amber-50/50 dark:bg-amber-950/20 border-amber-200/60 dark:border-amber-800/40">
                        <Label className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                          3rd &amp; 4th Place Match Formats
                        </Label>
                        <div className={`grid gap-3 ${showT34R16 ? "md:grid-cols-4" : showT34QF ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
                          {showT34R16 && (
                            <div className="space-y-1.5">
                              <Label htmlFor="t34R16BestOf" className="text-xs text-muted-foreground">Round of 16</Label>
                              <Select value={t34R16BestOf.toString()} onValueChange={value => setT34R16BestOf(parseInt(value, 10))}>
                                <SelectTrigger id="t34R16BestOf" className="h-9"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  {[1, 3, 5, 7, 9, 11].map(value => <SelectItem key={value} value={value.toString()}>Best of {value}</SelectItem>)}
                                </SelectContent>
                              </Select>
                            </div>
                          )}
                          {showT34QF && (
                            <div className="space-y-1.5">
                              <Label htmlFor="t34QfBestOf" className="text-xs text-muted-foreground">Quarter-finals</Label>
                              <Select value={t34QfBestOf.toString()} onValueChange={value => setT34QfBestOf(parseInt(value, 10))}>
                                <SelectTrigger id="t34QfBestOf" className="h-9"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  {[1, 3, 5, 7, 9, 11].map(value => <SelectItem key={value} value={value.toString()}>Best of {value}</SelectItem>)}
                                </SelectContent>
                              </Select>
                            </div>
                          )}
                          {showT34SF && (
                            <div className="space-y-1.5">
                              <Label htmlFor="t34SfBestOf" className="text-xs text-muted-foreground">Semi-finals</Label>
                              <Select value={t34SfBestOf.toString()} onValueChange={value => setT34SfBestOf(parseInt(value, 10))}>
                                <SelectTrigger id="t34SfBestOf" className="h-9"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  {[1, 3, 5, 7, 9, 11].map(value => <SelectItem key={value} value={value.toString()}>Best of {value}</SelectItem>)}
                                </SelectContent>
                              </Select>
                            </div>
                          )}
                          <div className="space-y-1.5">
                            <Label htmlFor="t34FBestOf" className="text-xs text-muted-foreground">Final</Label>
                            <Select value={t34FBestOf.toString()} onValueChange={value => setT34FBestOf(parseInt(value, 10))}>
                              <SelectTrigger id="t34FBestOf" className="h-9"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                {[1, 3, 5, 7, 9, 11].map(value => <SelectItem key={value} value={value.toString()}>Best of {value}</SelectItem>)}
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 16. Points section */}
                {hasGroups && (
                  <div className="space-y-4 border rounded-xl p-4 bg-muted/30">
                    <Label className="text-base font-bold">Points System</Label>
                    <div className="grid gap-4 md:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="pointsWin">Points for Win</Label>
                        <Input
                          id="pointsWin"
                          type="number"
                          min={0}
                          max={10}
                          value={pointsForWin}
                          onChange={(e) => setPointsForWin(parseInt(e.target.value) || 0)}
                          className="h-10"
                          data-testid="input-points-win"
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="pointsLoss">Points for Loss</Label>
                        <Input
                          id="pointsLoss"
                          type="number"
                          min={0}
                          max={10}
                          value={pointsForLoss}
                          onChange={(e) => setPointsForLoss(parseInt(e.target.value) || 0)}
                          className="h-10"
                          data-testid="input-points-loss"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {/* 17. Collaborators section */}
          <Card>
            <CardContent className="pt-6 space-y-4">
              <div className="flex items-center gap-2 mb-2">
                <div className="p-2 bg-primary/10 rounded-lg text-primary">
                  <UserPlus className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-xl font-bold">Collaborators</h2>
                  <p className="text-sm text-muted-foreground">Optional — invite others to help run this tournament.</p>
                </div>
              </div>
              <p className="text-sm text-muted-foreground">
                They need a TKO account. Collaborators can manage players, score matches, and use tablets.
              </p>
              {collabEmails.length > 0 && (
                <div className="space-y-2">
                  {collabEmails.map((email, idx) => (
                    <div key={idx} className="flex items-center justify-between p-2 rounded-lg bg-muted/50 border border-border/40">
                      <span className="text-sm">{email}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                        onClick={() => setCollabEmails(collabEmails.filter((_, i) => i !== idx))}
                      >
                        <X className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex gap-2">
                <Input
                  type="email"
                  placeholder="Enter TKO email address..."
                  value={collabInput}
                  onChange={(e) => setCollabInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const trimmed = collabInput.trim();
                      if (trimmed && !collabEmails.includes(trimmed)) {
                        setCollabEmails([...collabEmails, trimmed]);
                        setCollabInput("");
                      }
                    }
                  }}
                  className="flex-1"
                  data-testid="input-collab-email"
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    const trimmed = collabInput.trim();
                    if (trimmed && !collabEmails.includes(trimmed)) {
                      setCollabEmails([...collabEmails, trimmed]);
                      setCollabInput("");
                    }
                  }}
                  disabled={!collabInput.trim()}
                  data-testid="button-add-collab-email"
                >
                  <Plus className="w-4 h-4 mr-1" /> Add
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* 18. Create Tournament button */}
          <div className="flex justify-end gap-4">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setLocation("/tournaments")}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="lg"
              disabled={isPending}
              className="min-w-[200px]"
              data-testid="button-create-tournament"
            >
              {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Create Tournament
            </Button>
          </div>
        </form>
      </div>
    </LayoutShell>
  );
}
