import { useEffect, useState } from "react";
import { Loader2, AlertTriangle, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { getMainKnockoutQualifierCount } from "@shared/main-knockout-eligibility";
import { isThirdFourthPlaceEligible } from "@shared/third-fourth-place-bracket";
import {
  MAX_TOURNAMENT_CAPACITY,
  MIN_TOURNAMENT_CAPACITY,
  formatGroupSizeSummary,
  getBalancedGroupSizes,
} from "@shared/bye-utils";
import type { Tournament, TournamentSettings } from "@shared/schema";

interface PreStartConfigEditorProps {
  tournament: Pick<Tournament, "id" | "name" | "type" | "status" | "settings" | "eventDate" | "leagueId">;
  playerCount: number;
  hasBegun: boolean;
  onSaved?: () => void;
}

export function PreStartConfigEditor({
  tournament,
  playerCount,
  hasBegun,
  onSaved,
}: PreStartConfigEditorProps) {
  const { toast } = useToast();
  const initialSettings = (tournament.settings || {}) as TournamentSettings;
  const initialCapacity = Math.max(
    MIN_TOURNAMENT_CAPACITY,
    initialSettings.targetCapacity ?? Math.max(playerCount, 8),
  );

  const [type, setType] = useState(tournament.type);
  const [targetCapacity, setTargetCapacity] = useState(initialCapacity);
  const [randomizeSeeds, setRandomizeSeeds] = useState(initialSettings.randomizeSeeds ?? true);
  const [eventDate, setEventDate] = useState(tournament.eventDate || "");
  const [groupCount, setGroupCount] = useState(initialSettings.groupCount || 1);
  const [groupBestOf, setGroupBestOf] = useState(initialSettings.groupBestOf || 3);
  const [knockoutBestOf, setKnockoutBestOf] = useState(initialSettings.knockoutBestOf || 5);
  const [r16BestOf, setR16BestOf] = useState(initialSettings.knockoutBestOfByRound?.lastSixteen || 5);
  const [qfBestOf, setQfBestOf] = useState(initialSettings.knockoutBestOfByRound?.quarterFinal || 5);
  const [sfBestOf, setSfBestOf] = useState(initialSettings.knockoutBestOfByRound?.semiFinal || 7);
  const [fBestOf, setFBestOf] = useState(initialSettings.knockoutBestOfByRound?.final || 9);
  const [seeded, setSeeded] = useState(initialSettings.seeded ?? true);
  const [pointsForWin, setPointsForWin] = useState(initialSettings.pointsForWin ?? 2);
  const [pointsForLoss, setPointsForLoss] = useState(initialSettings.pointsForLoss ?? 0);
  const [numBoards, setNumBoards] = useState(initialSettings.numBoards || 1);
  const [useSets, setUseSets] = useState(Boolean(initialSettings.useSets));
  const [groupScheduleMode, setGroupScheduleMode] = useState<"standard" | "board_rotation">(
    initialSettings.groupScheduleMode === "board_rotation" ? "board_rotation" : "standard",
  );
  const [groupNumBoards, setGroupNumBoards] = useState(initialSettings.numberOfBoards || 2);
  const [enableThirdPlaceBracket, setEnableThirdPlaceBracket] = useState(
    Boolean(initialSettings.enableThirdPlaceBracket),
  );
  const [tpQfBestOf, setTpQfBestOf] = useState(initialSettings.thirdPlaceBestOfByRound?.quarterFinal || 3);
  const [tpSfBestOf, setTpSfBestOf] = useState(initialSettings.thirdPlaceBestOfByRound?.semiFinal || 5);
  const [tpFBestOf, setTpFBestOf] = useState(initialSettings.thirdPlaceBestOfByRound?.final || 7);
  const [enableThirdAndFourthPlaceBracket, setEnableThirdAndFourthPlaceBracket] = useState(
    Boolean(initialSettings.enableThirdAndFourthPlaceBracket),
  );
  const [t34R16BestOf, setT34R16BestOf] = useState(
    initialSettings.thirdAndFourthPlaceBestOfByRound?.lastSixteen || 5,
  );
  const [t34QfBestOf, setT34QfBestOf] = useState(
    initialSettings.thirdAndFourthPlaceBestOfByRound?.quarterFinal || 5,
  );
  const [t34SfBestOf, setT34SfBestOf] = useState(
    initialSettings.thirdAndFourthPlaceBestOfByRound?.semiFinal || 5,
  );
  const [t34FBestOf, setT34FBestOf] = useState(
    initialSettings.thirdAndFourthPlaceBestOfByRound?.final || 7,
  );
  const [enableBronzeMedalMatch, setEnableBronzeMedalMatch] = useState(
    Boolean(initialSettings.enableBronzeMedalMatch),
  );
  const [bronzeMedalBestOf, setBronzeMedalBestOf] = useState(initialSettings.bronzeMedalBestOf || 7);
  const [showConfirm, setShowConfirm] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const s = (tournament.settings || {}) as TournamentSettings;
    setType(tournament.type);
    setTargetCapacity(Math.max(MIN_TOURNAMENT_CAPACITY, s.targetCapacity ?? Math.max(playerCount, 8)));
    setRandomizeSeeds(s.randomizeSeeds ?? true);
    setEventDate(tournament.eventDate || "");
    setGroupCount(s.groupCount || 1);
    setGroupBestOf(s.groupBestOf || 3);
    setKnockoutBestOf(s.knockoutBestOf || 5);
    setR16BestOf(s.knockoutBestOfByRound?.lastSixteen || 5);
    setQfBestOf(s.knockoutBestOfByRound?.quarterFinal || 5);
    setSfBestOf(s.knockoutBestOfByRound?.semiFinal || 7);
    setFBestOf(s.knockoutBestOfByRound?.final || 9);
    setSeeded(s.seeded ?? true);
    setPointsForWin(s.pointsForWin ?? 2);
    setPointsForLoss(s.pointsForLoss ?? 0);
    setNumBoards(s.numBoards || 1);
    setUseSets(Boolean(s.useSets));
    setGroupScheduleMode(s.groupScheduleMode === "board_rotation" ? "board_rotation" : "standard");
    setGroupNumBoards(s.numberOfBoards || 2);
    setEnableThirdPlaceBracket(Boolean(s.enableThirdPlaceBracket));
    setTpQfBestOf(s.thirdPlaceBestOfByRound?.quarterFinal || 3);
    setTpSfBestOf(s.thirdPlaceBestOfByRound?.semiFinal || 5);
    setTpFBestOf(s.thirdPlaceBestOfByRound?.final || 7);
    setEnableThirdAndFourthPlaceBracket(Boolean(s.enableThirdAndFourthPlaceBracket));
    setT34R16BestOf(s.thirdAndFourthPlaceBestOfByRound?.lastSixteen || 5);
    setT34QfBestOf(s.thirdAndFourthPlaceBestOfByRound?.quarterFinal || 5);
    setT34SfBestOf(s.thirdAndFourthPlaceBestOfByRound?.semiFinal || 5);
    setT34FBestOf(s.thirdAndFourthPlaceBestOfByRound?.final || 7);
    setEnableBronzeMedalMatch(Boolean(s.enableBronzeMedalMatch));
    setBronzeMedalBestOf(s.bronzeMedalBestOf || 7);
    setShowConfirm(false);
  }, [tournament.id, tournament.type, tournament.settings]);

  const hasGroups = type === "ROUND_ROBIN" || type === "MULTI_STAGE";
  const hasKnockout = type === "KNOCKOUT" || type === "DOUBLE_ELIMINATION" || type === "MULTI_STAGE";
  const koPlayerCount = type === "MULTI_STAGE" ? groupCount * 2 : targetCapacity;
  const koNextPow2 = (n: number) => {
    let p = 1;
    while (p < n) p *= 2;
    return p;
  };
  const koTotalSlots = koNextPow2(Math.max(koPlayerCount, 2));
  const showR16 = (type === "KNOCKOUT" || type === "MULTI_STAGE") && koTotalSlots >= 16;
  const showQF = type === "DOUBLE_ELIMINATION" || ((type === "KNOCKOUT" || type === "MULTI_STAGE") && koTotalSlots >= 8);
  const showSF = type === "DOUBLE_ELIMINATION" || ((type === "KNOCKOUT" || type === "MULTI_STAGE") && koTotalSlots >= 4);
  const mainKnockoutQualifierCount = getMainKnockoutQualifierCount(type, targetCapacity, groupCount);
  const bronzeMedalEligible = mainKnockoutQualifierCount >= 4 && showSF;
  const thirdPlaceEligible =
    type === "MULTI_STAGE" &&
    groupCount >= 2 &&
    getBalancedGroupSizes(targetCapacity, groupCount).every(size => size >= 3);
  const thirdFourthEligible = isThirdFourthPlaceEligible(type, targetCapacity, groupCount, 2);
  const capacityTooSmall = targetCapacity < playerCount;
  const groupSizeSummary = hasGroups ? formatGroupSizeSummary(targetCapacity, groupCount) : "";
  const isNotStarted = tournament.status === "NOT_STARTED";
  const showTpQF = groupCount >= 5;
  const showTpSF = groupCount >= 3;
  const showT34R16 = groupCount >= 5;
  const showT34QF = groupCount >= 3;
  const showT34SF = groupCount >= 2;

  useEffect(() => {
    if (!bronzeMedalEligible) setEnableBronzeMedalMatch(false);
  }, [bronzeMedalEligible]);

  useEffect(() => {
    if (!thirdFourthEligible) setEnableThirdAndFourthPlaceBracket(false);
  }, [thirdFourthEligible]);

  if (hasBegun) {
    return (
      <div className="rounded-xl border bg-muted/30 p-3.5 text-xs text-muted-foreground flex items-start gap-2.5" data-testid="banner-config-locked">
        <Lock className="w-4 h-4 shrink-0 mt-0.5 text-muted-foreground" />
        <div>
          <p className="font-semibold text-foreground">Configuration locked</p>
          <p className="mt-0.5">
            Matches have already started, so format and bracket settings cannot be edited without resetting the tournament.
          </p>
        </div>
      </div>
    );
  }

  const buildSettings = (): TournamentSettings => ({
    targetCapacity,
    randomizeSeeds,
    groupCount: hasGroups ? groupCount : undefined,
    groupBestOf: hasGroups ? groupBestOf : undefined,
    knockoutBestOf: type === "KNOCKOUT" || type === "DOUBLE_ELIMINATION" ? knockoutBestOf : undefined,
    knockoutBestOfByRound:
      type === "KNOCKOUT" || type === "MULTI_STAGE"
        ? {
            ...(showR16 ? { lastSixteen: r16BestOf } : {}),
            ...(showQF ? { quarterFinal: qfBestOf } : {}),
            semiFinal: sfBestOf,
            final: fBestOf,
          }
        : type === "DOUBLE_ELIMINATION"
          ? {
              quarterFinal: qfBestOf,
              semiFinal: sfBestOf,
              final: fBestOf,
            }
          : undefined,
    seeded: type === "KNOCKOUT" || type === "MULTI_STAGE" ? seeded : undefined,
    numBoards: type === "KNOCKOUT" ? numBoards : undefined,
    useSets: type === "KNOCKOUT" ? useSets : undefined,
    pointsForWin: hasGroups ? pointsForWin : undefined,
    pointsForLoss: hasGroups ? pointsForLoss : undefined,
    groupScheduleMode:
      hasGroups && groupCount >= (type === "MULTI_STAGE" ? 2 : 4) ? groupScheduleMode : undefined,
    numberOfBoards:
      hasGroups &&
      groupCount >= (type === "MULTI_STAGE" ? 2 : 4) &&
      groupScheduleMode === "board_rotation"
        ? groupNumBoards
        : undefined,
    enableThirdPlaceBracket:
      type === "MULTI_STAGE" && groupCount >= 2 && enableThirdPlaceBracket ? true : undefined,
    thirdPlaceBestOfByRound:
      type === "MULTI_STAGE" && groupCount >= 2 && enableThirdPlaceBracket
        ? {
            ...(showTpQF ? { quarterFinal: tpQfBestOf } : {}),
            ...(showTpSF ? { semiFinal: tpSfBestOf } : {}),
            final: tpFBestOf,
          }
        : undefined,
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
    bronzeMedalBestOf:
      bronzeMedalEligible && enableBronzeMedalMatch ? bronzeMedalBestOf : undefined,
  });

  const handleSave = async () => {
    if (capacityTooSmall) {
      toast({
        title: "Capacity too small",
        description: `Capacity (${targetCapacity}) cannot be less than the ${playerCount} already registered players.`,
        variant: "destructive",
      });
      return;
    }
    setSaving(true);
    try {
      await apiRequest("PUT", `/api/tournaments/${tournament.id}/configuration`, {
        type,
        eventDate: eventDate || null,
        settings: buildSettings(),
      });
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tournaments/:id", tournament.id] });
      toast({
        title: "Configuration updated",
        description: isNotStarted
          ? `Configuration saved. Your ${playerCount} registered player${playerCount === 1 ? "" : "s"} have been kept.`
          : `Groups and fixtures have been regenerated for your ${playerCount} registered players.`,
      });
      setShowConfirm(false);
      onSaved?.();
    } catch (err: any) {
      toast({
        title: "Could not update configuration",
        description: err?.message || "Please check your settings and try again.",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="prestart-config-editor">
      <div className="space-y-1">
        <Label className="text-sm font-semibold">Format &amp; Configuration</Label>
        <p className="text-xs text-muted-foreground">
          No matches have started yet. You can adjust any format or bracket setting below — your {playerCount} registered players will be kept.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="prestart-capacity" className="text-xs">Number of Players (Capacity)</Label>
          <Input
            id="prestart-capacity"
            type="number"
            min={Math.max(MIN_TOURNAMENT_CAPACITY, playerCount)}
            max={MAX_TOURNAMENT_CAPACITY}
            value={targetCapacity}
            onChange={(e) => {
              const val = parseInt(e.target.value, 10);
              if (!isNaN(val)) setTargetCapacity(Math.max(MIN_TOURNAMENT_CAPACITY, Math.min(MAX_TOURNAMENT_CAPACITY, val)));
            }}
            className="h-9"
            data-testid="input-prestart-capacity"
          />
          {capacityTooSmall ? (
            <p className="text-[11px] text-destructive">
              Cannot be lower than {playerCount} registered players.
            </p>
          ) : groupSizeSummary ? (
            <p className="text-[11px] text-muted-foreground">{groupSizeSummary}</p>
          ) : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="prestart-event-date" className="text-xs">Tournament Date</Label>
          <Input
            id="prestart-event-date"
            type="date"
            value={eventDate}
            onChange={(e) => setEventDate(e.target.value)}
            className="h-9"
            data-testid="input-prestart-event-date"
          />
        </div>
      </div>

      <div className="flex items-center justify-between border rounded-xl px-3 py-2.5">
        <div className="space-y-0.5">
          <Label className="text-xs font-medium">Randomise Seeds</Label>
          <p className="text-[11px] text-muted-foreground">Shuffle player order when the tournament starts</p>
        </div>
        <Switch checked={randomizeSeeds} onCheckedChange={setRandomizeSeeds} data-testid="toggle-prestart-randomize" />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="prestart-type" className="text-xs">Tournament Format</Label>
        <Select value={type} onValueChange={setType}>
          <SelectTrigger id="prestart-type" className="h-10" data-testid="select-prestart-type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ROUND_ROBIN">Round Robin</SelectItem>
            <SelectItem value="KNOCKOUT">Knockout</SelectItem>
            <SelectItem value="DOUBLE_ELIMINATION">Double Elimination</SelectItem>
            <SelectItem value="MULTI_STAGE">Multi-Stage (Groups &amp; Knockout)</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {hasGroups && (
        <div className="space-y-3 border rounded-xl p-3.5 bg-muted/20">
          <Label className="text-xs font-bold uppercase tracking-wide">Group Stage</Label>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs">Number of Groups</Label>
              <Select
                value={groupCount.toString()}
                onValueChange={(v) => {
                  setGroupCount(parseInt(v, 10));
                  setGroupScheduleMode("standard");
                }}
              >
                <SelectTrigger className="h-9" data-testid="select-prestart-group-count">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(type === "MULTI_STAGE" ? [1, 2, 3, 4, 5, 6, 7, 8] : [1, 2, 4, 8]).map((n) => (
                    <SelectItem key={n} value={n.toString()}>
                      {n} Group{n > 1 ? "s" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Group Match Format</Label>
              <Select value={groupBestOf.toString()} onValueChange={(v) => setGroupBestOf(parseInt(v, 10))}>
                <SelectTrigger className="h-9" data-testid="select-prestart-group-best-of">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[1, 3, 5, 7, 9, 11].map((n) => (
                    <SelectItem key={n} value={n.toString()}>Best of {n} legs</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {groupCount >= (type === "MULTI_STAGE" ? 2 : 4) && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">Board Schedule Mode</Label>
                <Select
                  value={groupScheduleMode}
                  onValueChange={(v) => setGroupScheduleMode(v as "standard" | "board_rotation")}
                >
                  <SelectTrigger className="h-9" data-testid="select-prestart-schedule-mode">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="standard">Standard</SelectItem>
                    <SelectItem value="board_rotation">Board Rotation</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {groupScheduleMode === "board_rotation" && (
                <div className="space-y-1.5">
                  <Label className="text-xs">Number of Boards</Label>
                  <Select
                    value={groupNumBoards.toString()}
                    onValueChange={(v) => setGroupNumBoards(parseInt(v, 10))}
                  >
                    <SelectTrigger className="h-9" data-testid="select-prestart-group-boards">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(type === "MULTI_STAGE" ? [1, 2, 3, 4, 6, 8] : [2, 4, 6, 8]).map((n) => (
                        <SelectItem key={n} value={n.toString()}>
                          {n} Board{n > 1 ? "s" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs">Points for Win</Label>
              <Input
                type="number"
                min={0}
                max={10}
                value={pointsForWin}
                onChange={(e) => setPointsForWin(parseInt(e.target.value, 10) || 0)}
                className="h-9"
                data-testid="input-prestart-pts-win"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Points for Loss</Label>
              <Input
                type="number"
                min={0}
                max={10}
                value={pointsForLoss}
                onChange={(e) => setPointsForLoss(parseInt(e.target.value, 10) || 0)}
                className="h-9"
                data-testid="input-prestart-pts-loss"
              />
            </div>
          </div>

          {type === "MULTI_STAGE" && groupCount >= 2 && (
            <div className="space-y-3 pt-1">
              <div className="flex items-center justify-between gap-3">
                <Label className="text-xs font-medium">3rd Place Consolation Bracket</Label>
                <Switch
                  checked={enableThirdPlaceBracket}
                  onCheckedChange={(checked) => {
                    setEnableThirdPlaceBracket(checked);
                    if (checked) setEnableThirdAndFourthPlaceBracket(false);
                  }}
                  data-testid="toggle-prestart-tp"
                />
              </div>
              {enableThirdPlaceBracket && (
                <div className={`grid gap-2 ${showTpQF ? "grid-cols-3" : "grid-cols-2"}`}>
                  {showTpQF && (
                    <div className="space-y-1">
                      <Label className="text-[11px] text-muted-foreground">3rd QF</Label>
                      <Select value={tpQfBestOf.toString()} onValueChange={(v) => setTpQfBestOf(parseInt(v, 10))}>
                        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {[1, 3, 5, 7, 9, 11].map((n) => <SelectItem key={n} value={n.toString()}>Bo{n}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  {showTpSF && (
                    <div className="space-y-1">
                      <Label className="text-[11px] text-muted-foreground">3rd SF</Label>
                      <Select value={tpSfBestOf.toString()} onValueChange={(v) => setTpSfBestOf(parseInt(v, 10))}>
                        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {[1, 3, 5, 7, 9, 11].map((n) => <SelectItem key={n} value={n.toString()}>Bo{n}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">3rd Final</Label>
                    <Select value={tpFBestOf.toString()} onValueChange={(v) => setTpFBestOf(parseInt(v, 10))}>
                      <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {[1, 3, 5, 7, 9, 11].map((n) => <SelectItem key={n} value={n.toString()}>Bo{n}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-3">
                <Label className={`text-xs font-medium ${!thirdFourthEligible ? "text-muted-foreground" : ""}`}>
                  3rd &amp; 4th Place Consolation Bracket
                </Label>
                <Switch
                  checked={enableThirdAndFourthPlaceBracket}
                  disabled={!thirdFourthEligible}
                  onCheckedChange={(checked) => {
                    setEnableThirdAndFourthPlaceBracket(checked);
                    if (checked) setEnableThirdPlaceBracket(false);
                  }}
                  data-testid="toggle-prestart-t34"
                />
              </div>
              {thirdFourthEligible && enableThirdAndFourthPlaceBracket && (
                <div className={`grid gap-2 ${showT34R16 ? "grid-cols-4" : showT34QF ? "grid-cols-3" : "grid-cols-2"}`}>
                  {showT34R16 && (
                    <div className="space-y-1">
                      <Label className="text-[11px] text-muted-foreground">R16</Label>
                      <Select value={t34R16BestOf.toString()} onValueChange={(v) => setT34R16BestOf(parseInt(v, 10))}>
                        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {[1, 3, 5, 7, 9, 11].map((n) => <SelectItem key={n} value={n.toString()}>Bo{n}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  {showT34QF && (
                    <div className="space-y-1">
                      <Label className="text-[11px] text-muted-foreground">QF</Label>
                      <Select value={t34QfBestOf.toString()} onValueChange={(v) => setT34QfBestOf(parseInt(v, 10))}>
                        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {[1, 3, 5, 7, 9, 11].map((n) => <SelectItem key={n} value={n.toString()}>Bo{n}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  {showT34SF && (
                    <div className="space-y-1">
                      <Label className="text-[11px] text-muted-foreground">SF</Label>
                      <Select value={t34SfBestOf.toString()} onValueChange={(v) => setT34SfBestOf(parseInt(v, 10))}>
                        <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {[1, 3, 5, 7, 9, 11].map((n) => <SelectItem key={n} value={n.toString()}>Bo{n}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  <div className="space-y-1">
                    <Label className="text-[11px] text-muted-foreground">Final</Label>
                    <Select value={t34FBestOf.toString()} onValueChange={(v) => setT34FBestOf(parseInt(v, 10))}>
                      <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {[1, 3, 5, 7, 9, 11].map((n) => <SelectItem key={n} value={n.toString()}>Bo{n}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {hasKnockout && (
        <div className="space-y-3 border rounded-xl p-3.5 bg-muted/20">
          <Label className="text-xs font-bold uppercase tracking-wide">Knockout Stage</Label>
          <div className={`grid gap-2 ${showR16 ? "grid-cols-4" : showQF ? "grid-cols-3" : showSF ? "grid-cols-2" : "grid-cols-1"}`}>
            {showR16 && (
              <div className="space-y-1">
                <Label className="text-[11px]">Last 16</Label>
                <Select value={r16BestOf.toString()} onValueChange={(v) => setR16BestOf(parseInt(v, 10))}>
                  <SelectTrigger className="h-9 text-xs" data-testid="select-prestart-r16"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {[1, 3, 5, 7, 9, 11, 21].map((n) => <SelectItem key={n} value={n.toString()}>Bo{n}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            {showQF && (
              <div className="space-y-1">
                <Label className="text-[11px]">Quarter Finals</Label>
                <Select value={qfBestOf.toString()} onValueChange={(v) => setQfBestOf(parseInt(v, 10))}>
                  <SelectTrigger className="h-9 text-xs" data-testid="select-prestart-qf"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {[1, 3, 5, 7, 9, 11, 21].map((n) => <SelectItem key={n} value={n.toString()}>Bo{n}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            {showSF && (
              <div className="space-y-1">
                <Label className="text-[11px]">Semi Finals</Label>
                <Select value={sfBestOf.toString()} onValueChange={(v) => setSfBestOf(parseInt(v, 10))}>
                  <SelectTrigger className="h-9 text-xs" data-testid="select-prestart-sf"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {[1, 3, 5, 7, 9, 11, 21].map((n) => <SelectItem key={n} value={n.toString()}>Bo{n}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1">
              <Label className="text-[11px]">Final</Label>
              <Select value={fBestOf.toString()} onValueChange={(v) => setFBestOf(parseInt(v, 10))}>
                <SelectTrigger className="h-9 text-xs" data-testid="select-prestart-final"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {[1, 3, 5, 7, 9, 11, 21].map((n) => <SelectItem key={n} value={n.toString()}>Bo{n}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          {type === "DOUBLE_ELIMINATION" && (
            <div className="space-y-1">
              <Label className="text-xs">All Other Bracket Matches</Label>
              <Select value={knockoutBestOf.toString()} onValueChange={(v) => setKnockoutBestOf(parseInt(v, 10))}>
                <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {[1, 3, 5, 7, 9, 11, 21].map((n) => <SelectItem key={n} value={n.toString()}>Best of {n}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}

          {(type === "KNOCKOUT" || type === "MULTI_STAGE") && (
            <div className="flex items-center justify-between pt-1">
              <Label className="text-xs">Seeded Bracket</Label>
              <Switch checked={seeded} onCheckedChange={setSeeded} data-testid="toggle-prestart-seeded" />
            </div>
          )}

          {(type === "KNOCKOUT" || type === "MULTI_STAGE") && (
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between">
                <Label className={`text-xs ${!bronzeMedalEligible ? "text-muted-foreground" : ""}`}>
                  Bronze Medal Match
                </Label>
                <Switch
                  checked={enableBronzeMedalMatch}
                  disabled={!bronzeMedalEligible}
                  onCheckedChange={setEnableBronzeMedalMatch}
                  data-testid="toggle-prestart-bronze"
                />
              </div>
              {bronzeMedalEligible && enableBronzeMedalMatch && (
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">Bronze Best of</Label>
                  <Select value={bronzeMedalBestOf.toString()} onValueChange={(v) => setBronzeMedalBestOf(parseInt(v, 10))}>
                    <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {[1, 3, 5, 7, 9, 11, 21].map((n) => <SelectItem key={n} value={n.toString()}>Best of {n}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
          )}

          {type === "KNOCKOUT" && (
            <div className="grid grid-cols-2 gap-3 pt-1">
              <div className="space-y-1">
                <Label className="text-xs">Number of Boards</Label>
                <Select value={numBoards.toString()} onValueChange={(v) => setNumBoards(parseInt(v, 10))}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {[1, 2, 4, 8].map((n) => <SelectItem key={n} value={n.toString()}>{n} Board{n > 1 ? "s" : ""}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center justify-between pt-5">
                <Label className="text-xs">Use Sets</Label>
                <Switch checked={useSets} onCheckedChange={setUseSets} />
              </div>
            </div>
          )}
        </div>
      )}

      {showConfirm ? (
        <div className="rounded-xl border border-amber-500/50 bg-amber-50/70 dark:bg-amber-950/30 p-3.5 space-y-3">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="text-xs space-y-1">
              <p className="font-semibold text-foreground">Regenerate groups &amp; fixtures?</p>
              <p className="text-muted-foreground">
                Your {playerCount} registered players will be kept, and groups/brackets will be rebuilt with the updated configuration.
              </p>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setShowConfirm(false)} disabled={saving}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleSave} disabled={saving} data-testid="button-confirm-prestart-config">
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" /> : null}
              Confirm &amp; Update
            </Button>
          </div>
        </div>
      ) : (
        <Button
          size="sm"
          className="w-full"
          onClick={() => setShowConfirm(true)}
          disabled={saving}
          data-testid="button-save-prestart-config"
        >
          Save Configuration Changes
        </Button>
      )}
    </div>
  );
}
