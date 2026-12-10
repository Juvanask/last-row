"use client";

import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useRef, useState } from "react";
import { runRpc } from "@/game/client";
import type { Effect, Frame, Snapshot } from "@/game/contracts";
import { rowStyle } from "@/game/row-style";
import { useMatch } from "@/game/use-match";
import { createArenaAudio, type SoundCue } from "./sound";
import "./projector.css";

const ArenaScene = dynamic(() => import("./scene").then((module) => module.ArenaScene), {
  ssr: false,
  loading: () => <div className="arena-calibration" aria-hidden="true" />,
});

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
  }, [matchId]);
  useEffect(() => {
    for (const player of snapshot?.players ?? []) names.current.set(player.id, player.name);
    if (!frame || seen.current === frame.sequence) return;
    seen.current = frame.sequence;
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

  async function start() {
    if (!matchId || starting) return;
    setStarting(true);
    setFailure("");
    try {
      const result = await runRpc("start_match", { p_match_id: matchId, p_command_id: commandId() });
      if (!result.ok) setFailure(result.code === "too_few_players" ? "At least two players must join." : "Could not start the match.");
      else await refresh?.();
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : "Could not start the match.");
    } finally {
      setStarting(false);
    }
  }

  const lobby = snapshot?.match.status === "lobby";
  const finished = snapshot?.match.status === "finished";
  const players = snapshot?.players ?? [];
  const winner = players.find((player) => player.id === snapshot?.match.winnerId);
  const serverElapsed = snapshot?.match.startedAt
    ? Math.max(0, (Date.parse(snapshot.serverTime) - Date.parse(snapshot.match.startedAt)) / 1000)
    : 0;
  const time = Math.max(0, Math.ceil(150 - serverElapsed));

  return (
    <main className="projector">
      <div className="projector-grain" aria-hidden="true" />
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
              <button className="arena-start" onClick={() => void start()} disabled={starting || players.length < 2}>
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
            <div><span>Storm closes</span><strong className="arena-storm-clock">{integer.format(Math.floor(time / 60))}:{integer.format(time % 60)}</strong></div>
          </div>
          {activity[0]?.detail === "Final three" && !finished && <div className="arena-final-three" key={activity[0].key}>FINAL THREE</div>}
          {finished && winner && (
            <section className="arena-winner" aria-live="polite">
              <span>{rowStyle(winner.id, winner.character).symbol} SELECT WINNER</span>
              <h1>{winner.name}</h1>
              <p>Last row standing</p>
              <a href="/">New match</a>
            </section>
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
