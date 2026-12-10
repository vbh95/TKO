import { useParams } from "wouter";
import { useEffect, useRef, useState } from "react";
import { getCheckoutSuggestion } from "@/lib/checkout";
import tkoLogoWhite from "@assets/TKO_White-04_1771796486840.png";

interface LiveOverlayData {
  matchId: number;
  status: string;
  tournamentName: string;
  roundLabel: string;
  formatLabel: string;
  bestOf: number;
  matchNumber: number;
  useSets: boolean;
  winnerId: number | null;
  nextMatchId: number | null;
  playerA: { id: number; name: string } | null;
  playerB: { id: number; name: string } | null;
  scoreA: number;
  scoreB: number;
  live: {
    remainingA: number;
    remainingB: number;
    currentThrower: "A" | "B";
    legStartingThrower: "A" | "B" | null;
    legsWonA: number;
    legsWonB: number;
    avgA: string;
    avgB: string;
    lastScoreA: number | null;
    lastScoreB: number | null;
    dartsA: number;
    dartsB: number;
  } | null;
}

type OverlayMode = "live" | "winner" | "idle";

const MAROON       = "#7B1818";
const GREEN        = "#4B9B3E";
const CHECKOUT_RED = "#8B1A1A";

const COL        = { sets: 70, legs: 70, rem: 110 };
const ARROW_W    = 44;
const ROW_H      = 76;
const TOP_H      = 46;
const BOTTOM_H   = 42;
const CARD_H     = TOP_H + ROW_H * 2 + BOTTOM_H;
const CHECKOUT_W = 240;

const NAME_SZ    = 34;
const STAT_SZ    = 24;
const SCORE_SZ   = 32;
const DART_SZ    = 26;

function PlayerCheckoutRow({ darts, visible }: { darts: string[] | null; visible: boolean }) {
  return (
    <div style={{ overflow: "hidden", width: CHECKOUT_W, flexShrink: 0 }}>
      <div
        style={{
          width: CHECKOUT_W,
          height: ROW_H,
          background: CHECKOUT_RED,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-evenly",
          transform: visible ? "translateX(0)" : "translateX(100%)",
          transition: "transform 300ms ease",
          willChange: "transform",
        }}
      >
        {(darts ?? []).map((dart, i) => (
          <span
            key={i}
            style={{
              color: "#fff",
              fontWeight: 800,
              fontSize: DART_SZ,
              letterSpacing: "0.02em",
              whiteSpace: "nowrap",
              flex: 1,
              textAlign: "center",
            }}
          >
            {dart}
          </span>
        ))}
      </div>
    </div>
  );
}

function WinnerPanel({
  visible,
  winnerName,
  topLabel,
  tournamentName,
}: {
  visible: boolean;
  winnerName: string;
  topLabel: string;
  tournamentName: string;
}) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: 500,
        height: CARD_H,
        opacity: visible ? 1 : 0,
        transform: visible ? "scale(1)" : "scale(0.96)",
        transition: "opacity 450ms ease, transform 450ms ease",
        pointerEvents: visible ? "auto" : "none",
        shadow: "0 4px 32px rgba(0,0,0,0.5)",
      }}
    >
      {/* Top bar — matches live overlay top bar */}
      <div
        style={{
          height: TOP_H,
          background: "#000",
          display: "flex",
          alignItems: "center",
          paddingLeft: 20,
          paddingRight: 20,
        }}
      >
        <span style={{ color: "#aaa", fontWeight: 700, fontSize: STAT_SZ }}>
          {topLabel}
        </span>
      </div>

      {/* Body */}
      <div
        style={{
          flex: 1,
          background: "#111",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
          borderLeft: "4px solid #4B9B3E",
          borderRight: "4px solid #4B9B3E",
        }}
      >
        <span
          style={{
            color: "#4B9B3E",
            fontWeight: 800,
            fontSize: 26,
            letterSpacing: "0.25em",
            textTransform: "uppercase",
            lineHeight: 1,
          }}
        >
          Winner
        </span>
        <span
          style={{
            color: "#fff",
            fontWeight: 800,
            fontSize: 52,
            lineHeight: 1.15,
            textAlign: "center",
            paddingLeft: 24,
            paddingRight: 24,
          }}
        >
          {winnerName}
        </span>
      </div>

      {/* Bottom bar — matches live overlay bottom bar */}
      <div
        style={{
          height: BOTTOM_H,
          background: "#000",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          paddingLeft: 20,
          paddingRight: 20,
        }}
      >
        <span style={{ color: "#aaa", fontWeight: 700, fontSize: STAT_SZ }}>
          {tournamentName}
        </span>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ color: "#666", fontSize: 11, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase" }}>Powered by</span>
          <img src={tkoLogoWhite} alt="TKO" style={{ height: 16, opacity: 0.7 }} />
        </div>
      </div>
    </div>
  );
}

export default function OverlayPage() {
  const { matchId, tournamentId, boardNumber } = useParams<{
    matchId?: string;
    tournamentId?: string;
    boardNumber?: string;
  }>();
  const isBoardMode = Boolean(tournamentId && boardNumber);
  const [data, setData] = useState<LiveOverlayData | null>(null);
  const [nextData, setNextData] = useState<LiveOverlayData | null>(null);
  const [error, setError] = useState(false);
  // committedToNext — true once bull is selected for the current "next" match.
  const [committedToNext, setCommittedToNext] = useState(false);
  // frozenDisplayData — snapshot of the last match we were committed to.
  // Persists across nextMatchId changes so we never revert to the primary
  // match's winner panel once we have moved beyond it.
  const [frozenDisplayData, setFrozenDisplayData] = useState<LiveOverlayData | null>(null);
  // pollMatchId drives the secondary poll. Unlike nextMatchId it does NOT
  // go null when a match completes — it keeps the previous ID so we can
  // reliably fetch the COMPLETED state (with winnerId) before the poll stops.
  const [pollMatchId, setPollMatchId] = useState<number | null>(null);
  const prevPollMatchIdRef = useRef<number | null>(null);

  // Primary poll — either board-stable endpoint (works pre-start & across all matches on that board)
  // or legacy matchId endpoint.
  useEffect(() => {
    const endpoint = isBoardMode
      ? `/api/tournaments/${tournamentId}/boards/${boardNumber}/live`
      : matchId
        ? `/api/matches/${matchId}/live`
        : null;
    if (!endpoint) return;
    const fetchData = async () => {
      try {
        const res = await fetch(endpoint);
        if (!res.ok) { setError(true); return; }
        setData(await res.json());
        setError(false);
      } catch { setError(true); }
    };
    fetchData();
    const interval = setInterval(fetchData, 1000);
    return () => clearInterval(interval);
  }, [isBoardMode, tournamentId, boardNumber, matchId]);

  const nextMatchId = data?.nextMatchId ?? null;

  // Advance pollMatchId whenever nextMatchId changes to a new non-null value
  // (a fresh match has become the active "next"). Reset commitment so we
  // wait for that match's bull selection before switching the display.
  // When nextMatchId goes null (the polled match just finished, nothing new
  // yet) we intentionally leave pollMatchId unchanged — the secondary poll
  // keeps running on the same match so we capture its COMPLETED state.
  useEffect(() => {
    if (nextMatchId !== null && nextMatchId !== prevPollMatchIdRef.current) {
      prevPollMatchIdRef.current = nextMatchId;
      setCommittedToNext(false);
      setNextData(null);
      setPollMatchId(nextMatchId);
    }
  }, [nextMatchId]);

  // Secondary poll — driven by pollMatchId, NOT nextMatchId.
  // Continues even while nextMatchId is null so we always get the COMPLETED
  // response (and thus the correct winnerId) for the just-finished match.
  // Stops naturally when pollMatchId advances to a new match (old interval
  // is cleaned up by the effect's return).
  useEffect(() => {
    if (!pollMatchId) return;
    const fetchNext = async () => {
      try {
        const res = await fetch(`/api/matches/${pollMatchId}/live`);
        if (!res.ok) return;
        setNextData(await res.json());
      } catch { /* ignore */ }
    };
    fetchNext();
    const interval = setInterval(fetchNext, 1000);
    return () => clearInterval(interval);
  }, [pollMatchId]);

  // Commit to showing the next match the moment its bull thrower is selected.
  const bullSelected = nextData?.live?.legStartingThrower != null;
  useEffect(() => {
    if (bullSelected) setCommittedToNext(true);
  }, [bullSelected]);

  // While committed, keep frozenDisplayData current so it captures the final
  // COMPLETED state (with winnerId) after the match ends and cache clears.
  useEffect(() => {
    if (committedToNext && nextData) {
      setFrozenDisplayData(nextData);
    }
  }, [committedToNext, nextData]);

  // Resolution order:
  //   1. Actively committed to a next match → show live nextData
  //   2. Previously committed (frozen) → show last known match (winner panel)
  //   3. Fallback → primary match data
  const displayData = (committedToNext && nextData) ? nextData : (frozenDisplayData ?? data);

  if (error) {
    return (
      <div style={{ background: "transparent" }} className="w-screen h-screen flex items-center justify-center">
        <div className="bg-black/80 text-white px-8 py-4 text-lg font-bold">Match not found</div>
      </div>
    );
  }

  if (!displayData) return <div style={{ background: "transparent" }} className="w-screen h-screen" />;

  const { tournamentName, roundLabel, bestOf, matchNumber, useSets, winnerId, playerA, playerB, scoreA, scoreB, live } = displayData;

  const overlayMode: OverlayMode =
    displayData.status === "IN_PROGRESS" ? "live" :
    displayData.status === "COMPLETED"   ? "winner" :
    "idle";

  const remainingA         = live?.remainingA         ?? 501;
  const remainingB         = live?.remainingB         ?? 501;
  const currentThrower     = live?.currentThrower     ?? null;
  const legStartingThrower = live?.legStartingThrower ?? null;
  const legsWonA           = live?.legsWonA           ?? 0;
  const legsWonB           = live?.legsWonB           ?? 0;
  const playerAName        = playerA?.name            ?? "Player A";
  const playerBName        = playerB?.name            ?? "Player B";

  const topLabel = `${roundLabel} ${matchNumber} – Best of ${bestOf}`;

  const winnerName =
    winnerId === playerA?.id ? playerAName :
    winnerId === playerB?.id ? playerBName :
    scoreA > scoreB          ? playerAName :
    playerBName;

  const isLive   = overlayMode === "live";
  const isWinner = overlayMode === "winner";

  const checkoutA    = getCheckoutSuggestion(remainingA);
  const checkoutB    = getCheckoutSuggestion(remainingB);
  const showCheckoutA = isLive && currentThrower === "A" && checkoutA !== null;
  const showCheckoutB = isLive && currentThrower === "B" && checkoutB !== null;

  return (
    <>
      <title>{`Overlay – ${playerAName} vs ${playerBName}`}</title>

      {/*
        Outer fixed wrapper.
        Both panels share the same grid cell so they cross-fade cleanly
        without any layout jump.
      */}
      <div
        style={{
          background: "transparent",
          position: "fixed",
          bottom: 60,
          right: 60,
          display: "grid",
        }}
      >

        {/* ── LIVE SCOREBOARD ── fades out when match is complete */}
        <div
          style={{
            gridColumn: 1,
            gridRow: 1,
            display: "flex",
            alignItems: "stretch",
            opacity: isLive ? 1 : 0,
            transition: "opacity 450ms ease",
            pointerEvents: isLive ? "auto" : "none",
          }}
        >
          {/* Checkout column */}
          <div className="flex flex-col">
            <div style={{ height: TOP_H }} />
            <PlayerCheckoutRow darts={checkoutA} visible={showCheckoutA} />
            <PlayerCheckoutRow darts={checkoutB} visible={showCheckoutB} />
            <div style={{ height: BOTTOM_H }} />
          </div>

          {/* Main card */}
          <div className="flex flex-col shadow-2xl">

            {/* Top bar */}
            <div className="flex items-center bg-black" style={{ height: TOP_H }}>
              <div className="flex-1 px-4">
                <span style={{ color: "#fff", fontWeight: 700, fontSize: STAT_SZ }}>
                  {topLabel}
                </span>
              </div>
              {useSets && (
                <div style={{ width: COL.sets, textAlign: "center" }}>
                  <span style={{ color: "#fff", fontWeight: 700, fontSize: STAT_SZ }}>Sets</span>
                </div>
              )}
              <div style={{ width: COL.legs, textAlign: "center" }}>
                <span style={{ color: "#fff", fontWeight: 700, fontSize: STAT_SZ }}>Legs</span>
              </div>
              <div style={{ width: COL.rem }} />
            </div>

            {/* Middle row */}
            <div className="flex items-stretch">

              {/* Player names */}
              <div className="flex-1 flex flex-col" style={{ background: "#fff", minWidth: 260 }}>
                <div className="flex items-center" style={{ height: ROW_H, paddingLeft: 16, paddingRight: 180 }}>
                  <span style={{ fontWeight: 700, fontSize: NAME_SZ, color: "#111", lineHeight: 1.4 }} className="truncate">
                    {playerAName}
                  </span>
                  {legStartingThrower === "A" && (
                    <span style={{ flexShrink: 0, width: 14, height: 14, borderRadius: "50%", background: "#C41E3A", marginLeft: 14, display: "inline-block" }} />
                  )}
                </div>
                <div className="flex items-center" style={{ height: ROW_H, paddingLeft: 16, paddingRight: 180 }}>
                  <span style={{ fontWeight: 700, fontSize: NAME_SZ, color: "#111", lineHeight: 1.4 }} className="truncate">
                    {playerBName}
                  </span>
                  {legStartingThrower === "B" && (
                    <span style={{ flexShrink: 0, width: 14, height: 14, borderRadius: "50%", background: "#C41E3A", marginLeft: 14, display: "inline-block" }} />
                  )}
                </div>
              </div>

              {/* Green stats */}
              <div className="flex" style={{ background: GREEN }}>

                {useSets && (
                  <div className="flex flex-col" style={{ width: COL.sets }}>
                    <div className="flex items-center justify-center" style={{ height: ROW_H }}>
                      <span style={{ color: "#fff", fontWeight: 700, fontSize: SCORE_SZ }}>{scoreA}</span>
                    </div>
                    <div className="flex items-center justify-center" style={{ height: ROW_H }}>
                      <span style={{ color: "#fff", fontWeight: 700, fontSize: SCORE_SZ }}>{scoreB}</span>
                    </div>
                  </div>
                )}

                <div className="flex flex-col" style={{ width: COL.legs }}>
                  <div className="flex items-center justify-center" style={{ height: ROW_H }}>
                    <span style={{ color: "#fff", fontWeight: 700, fontSize: SCORE_SZ }}>{legsWonA}</span>
                  </div>
                  <div className="flex items-center justify-center" style={{ height: ROW_H }}>
                    <span style={{ color: "#fff", fontWeight: 700, fontSize: SCORE_SZ }}>{legsWonB}</span>
                  </div>
                </div>

                <div className="flex flex-col" style={{ width: COL.rem }}>
                  <div className="flex items-center justify-center" style={{ height: ROW_H }}>
                    <span style={{ color: "#fff", fontWeight: 700, fontSize: SCORE_SZ }}>{remainingA}</span>
                  </div>
                  <div className="flex items-center justify-center" style={{ height: ROW_H }}>
                    <span style={{ color: "#fff", fontWeight: 700, fontSize: SCORE_SZ }}>{remainingB}</span>
                  </div>
                </div>

              </div>

            </div>

            {/* Bottom bar */}
            <div className="flex items-center justify-between bg-black px-4" style={{ height: BOTTOM_H }}>
              <span style={{ color: "#fff", fontWeight: 700, fontSize: STAT_SZ }}>
                {tournamentName}
              </span>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ color: "#666", fontSize: 11, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase" }}>Powered by</span>
                <img src={tkoLogoWhite} alt="TKO" style={{ height: 16, opacity: 0.7 }} />
              </div>
            </div>

          </div>

          {/* Arrow column */}
          <div className="flex flex-col" style={{ width: ARROW_W }}>
            <div style={{ height: TOP_H }} />
            <div
              className="flex items-center justify-center"
              style={{ height: ROW_H, background: currentThrower === "A" ? MAROON : "transparent" }}
            >
              {currentThrower === "A" && (
                <span style={{ color: "#fff", fontWeight: 700, fontSize: 20 }}>◀</span>
              )}
            </div>
            <div
              className="flex items-center justify-center"
              style={{ height: ROW_H, background: currentThrower === "B" ? MAROON : "transparent" }}
            >
              {currentThrower === "B" && (
                <span style={{ color: "#fff", fontWeight: 700, fontSize: 20 }}>◀</span>
              )}
            </div>
            <div style={{ height: BOTTOM_H }} />
          </div>

        </div>

        {/* ── WINNER PANEL ── fades in when match is complete, same grid cell */}
        <div
          style={{
            gridColumn: 1,
            gridRow: 1,
            alignSelf: "end",
            justifySelf: "end",
          }}
        >
          <WinnerPanel
            visible={isWinner}
            winnerName={winnerName}
            topLabel={topLabel}
            tournamentName={tournamentName}
          />
        </div>

      </div>
    </>
  );
}
