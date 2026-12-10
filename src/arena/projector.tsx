"use client";

import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useRef, useState } from "react";
import { runRpc } from "@/game/client";
import type { Effect, Frame, Snapshot } from "@/game/contracts";
import { roundClock } from "@/game/round-clock";
import { rowStyle } from "@/game/row-style";
import { useMatch } from "@/game/use-match";
import { createArenaAudio, type SoundCue } from "./sound";
import "./projector.css";

const ArenaScene = dynamic(() => import("./scene").then((module) => module.ArenaScene), {
  ssr: false,
  loading: () => <div className="arena-calibration" aria-hidden="true" />,
});

function ProjectorTimer({ startedAt, serverTime, replay }: {
  startedAt: string | null;
  serverTime: string;
  replay: boolean;
}) {
  const [elapsedSinceFrame, setElapsedSinceFrame] = useState(0);
  useEffect(() => {
    setElapsedSinceFrame(0);
    if (replay) return;
    const receivedAt = performance.now();
    const timer = window.setInterval(() => setElapsedSinceFrame(Math.min(2_000, performance.now() - receivedAt)), 125);
    return () => window.clearInterval(timer);
  }, [serverTime, replay]);

  const time = roundClock(startedAt, Date.parse(serverTime) + elapsedSinceFrame);
  return (
    <div>
      <span>Round clock</span>
      <strong role="timer" aria-label="Round time remaining" className={time.secondsLeft <= 15 ? "arena-storm-clock" : ""}>
        {time.display}
      </strong>
      {time.stormIn > 0 && <span>Storm moves in {time.stormIn}s</span>}
    </div>
  );
}

type Callout = { title: string; detail?: string; tone: "green" | "blue" | "red" | "pink" | "amber"; key: string };

function getCallout(frame: Frame, names: Map<string, string>): Callout | null {
  const key = frame.sequence;
  const effects = frame.effects;
  if (effects.some((event) => event.kind === "started")) return { title: "FIGHT", tone: "green", key };
  if (effects.some((event) => event.kind === "final_three")) return { title: "FINAL THREE", tone: "amber", key };

  const featured = effects.find((event) => event.kind === "betrayed")
    ?? effects.find((event) => event.kind === "eliminated")
    ?? effects.find((event) => event.kind === "shot" && event.blocked);
  if (!featured) return null;

  const detail = describe(featured, names).detail;
  if (featured.kind === "betrayed") return { title: "BETRAYAL", tone: "pink", detail, key };
  if (featured.kind === "eliminated") return {
    title: featured.cause === "cascade" ? "CHAIN REACTION" : "ROW DELETED", tone: "red", detail, key,
  };
  return { title: "SHIELD BLOCK", tone: "blue", detail, key };
}

type Entry = { label: string; detail: string; color: string; cue?: SoundCue };
const integer = new Intl.NumberFormat("en", { minimumIntegerDigits: 2 });

function commandId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function describe(effect: Effect, names: Map<string, string>): Entry {
  const name = (id: string) => names.get(id) ?? id.slice(0, 8);
  switch (effect.kind) {
    case "joined":
      return { label: "INSERT", detail: name(effect.playerId) + " joined", color: "green" };
    case "started":
      return { label: "START_MATCH()", detail: "Lobby sealed", color: "green", cue: "start" };
    case "final_three":
      return { label: "SELECT", detail: "Final three", color: "green" };
    case "charged":
      return { label: "UPDATE", detail: name(effect.playerId) + " charging", color: "amber" };
    case "overheated":
      return { label: "UPDATE", detail: name(effect.playerId) + " overheated", color: "red", cue: "shot" };
    case "shielded":
      return { label: "UPDATE", detail: name(effect.playerId) + " shielded", color: "blue", cue: "shield" };
    case "shot":
      if (effect.blocked) {
        return { label: "RLS BLOCK", detail: effect.targetId ? name(effect.targetId) : "Shield", color: "blue", cue: "shield" };
      }
      return {
        label: effect.damage > 0 ? "HIT" : "MISS",
        detail: effect.targetId ? `${name(effect.playerId)} → ${name(effect.targetId)}  −${effect.damage} HP` : name(effect.playerId) + " fired",
        color: "red",
        cue: "shot",
      };
    case "allied":
      return { label: "FOREIGN KEY", detail: `${name(effect.playerId)} + ${name(effect.partnerId)}`, color: "pink", cue: "alliance" };
    case "betrayed":
      return { label: "BETRAYAL", detail: `${name(effect.playerId)} → ${name(effect.partnerId)}`, color: "pink", cue: "shot" };
    case "eliminated":
      return {
        label: effect.cause === "cascade" ? "CASCADE" : "DELETE",
        detail: `${name(effect.playerId)} · ${effect.cause}`,
        color: effect.cause === "cascade" ? "pink" : "red",
        cue: "elimination",
      };
    case "bounty":
      return { label: "SELECT", detail: effect.targetId ? `Bounty on ${name(effect.targetId)}` : "Bounty cleared", color: "amber" };
    case "winner":
      return { label: "SELECT", detail: `${name(effect.playerId)} survives`, color: "green", cue: "winner" };
  }
}

function useTick(snapshot: Snapshot | null, refresh: () => Promise<void>) {
  const matchId = snapshot?.matchId;
  const drive = snapshot?.match.status === "running" && snapshot.viewer.role === "host";
  const refreshRef = useRef(refresh);
  useEffect(() => { refreshRef.current = refresh; }, [refresh]);
  useEffect(() => {
    if (!matchId || !drive) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let iterations = 0;

    async function tick(id: string) {
      const began = performance.now();
      let retry = 200;
      try {
        const result = await runRpc("tick_match", { p_match_id: id });
        if (result.ok && !result.data.caughtUp) retry = 40;
        if (result.ok && ++iterations % 20 === 0 && !disposed) void refreshRef.current().catch(() => {});
      } catch {
        retry = 650;
      } finally {
        if (!disposed) timer = setTimeout(() => void tick(id), Math.max(30, retry - (performance.now() - began)));
      }
    }

    void tick(matchId);
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
    };
  }, [matchId, drive]);
}

export function Projector() {
  const params = useSearchParams();
  const matchId = params.get("match");
  const room = params.get("room")?.trim().toUpperCase();
  const { snapshot, frame, error, refresh } = useMatch(matchId);
  useTick(snapshot, refresh);
  return <ProjectorView snapshot={snapshot} frame={frame} room={room} error={error} refresh={refresh} requestedMatch={matchId} />;
}

interface ProjectorViewProps {
  snapshot: Snapshot | null;
  frame: Frame | null;
  replay?: boolean;
  room?: string;
  error?: string | null;
  requestedMatch?: string | null;
  refresh?: () => Promise<void>;
}

export function ProjectorView({ snapshot, frame, replay = false, room, error, refresh, requestedMatch }: ProjectorViewProps) {
  const matchId = snapshot?.matchId;
  const [joinUrl, setJoinUrl] = useState("");
  const [sound, setSound] = useState(false);
  const [activity, setActivity] = useState<Array<Entry & { key: string }>>([]);
  const [starting, setStarting] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [callout, setCallout] = useState<Callout | null>(null);
  const countdownTimer = useRef<number | null>(null);
  const [failure, setFailure] = useState("");
  const audio = useRef<ReturnType<typeof createArenaAudio> | null>(null);
  const names = useRef(new Map<string, string>());
  const seen = useRef<string | null>(null);
  useEffect(() => {
    const joinOrigin = process.env.NEXT_PUBLIC_JOIN_ORIGIN || window.location.origin;
    setJoinUrl(room ? new URL("/play?room=" + encodeURIComponent(room), joinOrigin).href : "");
  }, [room]);
  useEffect(() => () => audio.current?.dispose(), []);
  useEffect(() => {
    names.current.clear();
    seen.current = null;
    setActivity([]);
    setCountdown(null);
    setStarting(false);
    setCallout(null);
    return () => {
      if (countdownTimer.current !== null) window.clearInterval(countdownTimer.current);
      countdownTimer.current = null;
    };
  }, [matchId]);
  useEffect(() => {
    for (const player of snapshot?.players ?? []) names.current.set(player.id, player.name);
    if (!frame || seen.current === frame.sequence) return;
    seen.current = frame.sequence;
    const spotlight = getCallout(frame, names.current);
    if (spotlight) setCallout(spotlight);
    const entries = frame.effects.map((effect, index) => ({ ...describe(effect, names.current), key: frame.sequence + "/" + index }));
    if (entries.length === 0) return;
    setActivity((previous) => [...entries.reverse(), ...previous].slice(0, 8));
    if (sound) {
      for (const cue of new Set(entries.flatMap((entry) => entry.cue ? [entry.cue] : []))) audio.current?.play(cue);
    }
  }, [frame, snapshot, sound]);

  function toggleAudio() {
    if (sound) {
      setSound(false);
      audio.current?.dispose();
      audio.current = null;
      return;
    }
    audio.current = createArenaAudio();
    audio.current.play("alliance");
    setSound(true);
  }

  async function commitStart(id: string) {
    try {
      const result = await runRpc("start_match", { p_match_id: id, p_command_id: commandId() });
      if (!result.ok) setFailure(result.code === "too_few_players" ? "At least two players must join." : "Could not start the match.");
      else await refresh?.();
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : "Could not start the match.");
    } finally {
      setStarting(false);
    }
  }

  function start() {
    if (!matchId || starting || countdownTimer.current !== null) return;
    setStarting(true);
    setFailure("");
    setCountdown(3);
    const deadline = performance.now() + 3_000;
    countdownTimer.current = window.setInterval(() => {
      const left = Math.ceil((deadline - performance.now()) / 1_000);
      if (left > 0) {
        setCountdown(left);
        return;
      }
      if (countdownTimer.current !== null) window.clearInterval(countdownTimer.current);
      countdownTimer.current = null;
      setCountdown(null);
      void commitStart(matchId);
    }, 60);
  }

  const lobby = snapshot?.match.status === "lobby";
  const finished = snapshot?.match.status === "finished";
  const players = snapshot?.players ?? [];
  const winner = players.find((player) => player.id === snapshot?.match.winnerId);


  return (
    <main className="projector">
      <div className="projector-grain" aria-hidden="true" />
      {countdown !== null && lobby && (
        <div className="arena-countdown" role="status">
          <span>Match starts in</span>
          <strong key={countdown}>{countdown}</strong>
        </div>
      )}
      {snapshot && !lobby && <div className="arena-scene"><ArenaScene snapshot={snapshot} frame={frame} /></div>}

      <header className="arena-header">
        <a href="/" className="arena-wordmark"><span aria-hidden="true" /> Last Row Standing</a>
        <div className="arena-header-status">
          <span className="arena-signal" data-connected={!!snapshot && !error}>{replay ? "Recorded replay" : error ? "Reconnecting" : snapshot ? "Database live" : "Connecting"}</span>
          <button className="arena-audio" onClick={toggleAudio} aria-pressed={sound}>Sound {sound ? "on" : "off"}</button>
        </div>
      </header>

      {!snapshot ? (
        <section className="arena-empty">
          <h1>{error ? "Connection interrupted" : requestedMatch || replay ? "Opening arena" : "Choose a match"}</h1>
          {error && <p>{error}</p>}
          <a href="/">Back to match setup</a>
        </section>
      ) : lobby ? (
        <section className="arena-lobby">
          <div className="arena-lobby-main">
            <span className="arena-eyebrow"><i /> Lobby open</span>
            <h1>LAST ROW<br /><em>STANDING</em></h1>
            {!replay && <p>Scan to join the battle.</p>}
            {!replay && snapshot.viewer.role === "host" && (
              <button className="arena-start" onClick={start} disabled={starting || players.length < 2}>
                {starting ? "Starting…" : "Start match"} <span aria-hidden="true">↗</span>
              </button>
            )}
            {failure && <p role="status" className="arena-error">{failure}</p>}
          </div>
          <aside className="arena-join">
            {joinUrl && <div className="arena-qr"><QRCodeSVG value={joinUrl} size={244} marginSize={2} title="Scan to join Last Row Standing" /></div>}
            {room && <div className="arena-room">ROOM <strong>{room}</strong></div>}
            <div className="arena-player-count"><strong>{integer.format(players.length)}</strong> players joined</div>
            {players.length > 0 && (
              <ul className="arena-roster" aria-label="Players in lobby">
                {players.slice(-8).map((player) => <li key={player.id}><span aria-hidden style={{ color: rowStyle(player.id, player.character).color }}>{rowStyle(player.id, player.character).symbol}</span> {player.name}</li>)}
              </ul>
            )}
          </aside>
        </section>
      ) : (
        <>
          <div className="arena-round">
            <div><span>Surviving rows</span><strong>{integer.format(players.length)}</strong></div>
            {!finished && <ProjectorTimer startedAt={snapshot.match.startedAt} serverTime={snapshot.serverTime} replay={replay} />}
          </div>
          {callout && !finished && (
            <div className="arena-callout" key={callout.key} data-tone={callout.tone}>
              <strong>{callout.title}</strong>
              {callout.detail && <span>{callout.detail}</span>}
            </div>
          )}
          {finished && winner && (
            <section className="arena-winner" aria-live="polite">
              <span>{rowStyle(winner.id, winner.character).symbol} SELECT WINNER</span>
              <h1>{winner.name}</h1>
              <p>Last row standing</p>
              <a href="/">New match</a>
            </section>
          )}
          {!finished && (
            <aside className="arena-live-rows" aria-label="Rows still alive">
              <h2>{players.length} rows alive</h2>
              <ol>
                {players.map((player) => {
                  const style = rowStyle(player.id, player.character);
                  return <li key={player.id}>
                    <span className="arena-live-name"><span aria-hidden style={{ color: style.color }}>{style.symbol}</span> {player.name}</span>
                    <strong>{player.hp}</strong>
                    <span className="arena-live-hp" aria-hidden><span style={{ width: `${player.hp}%`, background: style.color }} /></span>
                  </li>;
                })}
              </ol>
            </aside>
          )}
          <section className="arena-ledger" aria-label="Live database events">
            <h2>Database events</h2>
            <ol>{activity.slice(0, 4).map((entry) => (
              <li key={entry.key} data-color={entry.color}><b>{entry.label}</b><span>{entry.detail}</span></li>
            ))}</ol>
          </section>
        </>
      )}
      <div className="arena-edge arena-edge-left" aria-hidden="true" />
      <div className="arena-edge arena-edge-right" aria-hidden="true" />
    </main>
  );
}
