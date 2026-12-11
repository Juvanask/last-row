"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Frame, Point, PlayerState, Result, Snapshot, Viewer } from "@/game/contracts";
import { roundClock } from "@/game/round-clock";
import { rowStyle } from "@/game/row-style";
import { pickTarget } from "./aim";
import { errorMessage, sendCommand } from "./commands";
import { PilotPortrait } from "./pilot-portrait";
import { ChargeControl, Joystick } from "./touch-controls";

type ConsoleProps = {
  snapshot: Snapshot;
  frame: Frame | null;
  error: string | null;
  refresh: () => Promise<void>;
  onLeave: () => void;
};

type ActiveViewer = Extract<Viewer, { role: "player" }>;
type GhostViewer = Extract<Viewer, { role: "ghost" }>;

function useServerTime(timestamp: string, running: boolean) {
  const [now, setNow] = useState(() => Date.parse(timestamp));
  useEffect(() => {
    const serverAtReceipt = Date.parse(timestamp);
    const receivedAt = performance.now();
    setNow(serverAtReceipt);
    if (!running) return;
    const timer = window.setInterval(() => setNow(serverAtReceipt + performance.now() - receivedAt), 100);
    return () => window.clearInterval(timer);
  }, [timestamp, running]);
  return now;
}

function remaining(timestamp: string | null, now: number) {
  return timestamp ? Math.max(0, Date.parse(timestamp) - now) : 0;
}

export function PlayerConsole({ snapshot, frame, error, refresh, onLeave }: ConsoleProps) {
  const { match, players, viewer, matchId } = snapshot;
  const running = match.status === "running";
  const now = useServerTime(snapshot.serverTime, running);
  const time = roundClock(match.startedAt, now);
  const player = viewer.role === "player" ? players.find((entry) => entry.id === viewer.playerId) : undefined;
  const stageWinner = players.find((entry) => entry.id === match.winnerId);
  const [feedback, setFeedback] = useState("");
  const [aim, setAim] = useState<Point | null>(null);
  const [lockedId, setLockedId] = useState<string | null>(null);
  const shot = frame?.effects.find((effect) => effect.kind === "shot" && effect.playerId === player?.id);
  const [shotFeedback, setShotFeedback] = useState<{ label: string; at: string } | null>(null);
  useEffect(() => {
    if (shot?.kind !== "shot") return;
    setShotFeedback({ label: shot.blocked ? "BLOCKED" : shot.damage ? `HIT · ${shot.damage} HP` : "MISS", at: shot.at });
  }, [shot]);
  useEffect(() => {
    if (!shotFeedback) return;
    const timer = window.setTimeout(() => setShotFeedback(null), 1_050);
    return () => window.clearTimeout(timer);
  }, [shotFeedback]);
  const [busy, setBusy] = useState(false);
  const actionLock = useRef(false);
  const previousHealth = useRef<number | null>(null);
  const [damage, setDamage] = useState<{ amount: number; hit: number } | null>(null);
  const hp = player?.hp ?? null;

  useEffect(() => {
    const previous = previousHealth.current;
    previousHealth.current = hp;
    if (!running || hp === null || previous === null || hp >= previous) return;
    setDamage((last) => ({ amount: previous - hp, hit: (last?.hit ?? 0) + 1 }));
    navigator.vibrate?.(40);
  }, [hp, running]);
  useEffect(() => {
    if (!damage) return;
    const timer = window.setTimeout(() => setDamage(null), 800);
    return () => window.clearTimeout(timer);
  }, [damage]);

  useEffect(() => {
    if (match.status === "finished") return;
    function refreshWhenVisible() {
      if (document.visibilityState === "visible") void refresh();
    }
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [match.status, refresh]);

  const viewerId = viewer.role === "host" ? null : viewer.playerId;

  async function act(operation: () => Promise<Result<null>>, success: string) {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(true);
    setFeedback("");
    try {
      const result = await operation();
      setFeedback(result.ok ? success : errorMessage[result.code]);
      void refresh();
    } catch {
      setFeedback("Connection interrupted. Try again.");
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  }

  const shell = (label: string, body: ReactNode) => (
    <main data-controller-mode={label === "LIVE" ? "live" : undefined} className="controller-console mx-auto flex min-h-[calc(100dvh-3rem)] w-full max-w-lg flex-col px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 sm:px-6">
      <header className="controller-header mb-4 flex items-center justify-between border-b border-white/10 pb-3">
        <span className="font-sql text-[10px] font-bold tracking-[0.18em] text-white/65 uppercase">Last Row Standing</span>
        {running && <span role="timer" aria-label="Round time remaining"
          className={`font-sql text-lg font-bold tabular-nums ${time.secondsLeft <= 15 ? "text-signal" : "text-supabase"}`}>{time.display}</span>}
        <span className="controller-mode font-sql text-[10px] tracking-widest text-supabase uppercase">{label}</span>
      </header>
      {error && <p className="mb-3 rounded-md border border-amber/30 px-3 py-2 text-sm text-amber" role="status">Connection interrupted. Reconnecting…</p>}
      {body}
    </main>
  );

  if (match.status === "finished") {
    return shell("MATCH COMPLETE", (
      <section className="my-auto py-10 text-center">
        <p className="mb-4 font-sql text-xs tracking-[0.24em] text-supabase">LAST ROW STANDING</p>
        <h1 className="break-words font-display text-[clamp(3rem,15vw,5.5rem)] leading-none uppercase">
          {viewerId === match.winnerId ? "You win" : stageWinner?.name ?? "Winner decided"}
        </h1>
        <button className={actionButton + " mt-10 border-white/20"} onClick={onLeave}>{match.solo ? "Play again" : "Join another room"}</button>
      </section>
    ));
  }

  if (match.status === "lobby") {
    return shell("LOBBY", (
      <section className="my-auto py-10 text-center">
        {player && <div className="mx-auto mb-5"><PilotPortrait style={rowStyle(player.id, player.character)} /></div>}
        <h1 className="break-words font-display text-6xl uppercase">{player?.name ?? "In the lobby"}</h1>
        <p className="mt-5 text-white/65">Waiting for the host.</p>
        <p className="mt-2 text-sm text-white/65 landscape:hidden">Turn your phone sideways for controller mode.</p>
        <p className="mt-3 font-sql text-xs tracking-wide text-supabase">{players.length} {players.length === 1 ? "row" : "rows"} ready</p>
      </section>
    ));
  }

  if (viewer.role === "ghost") {
    return shell("GHOST", (
      <GhostConsole viewer={viewer} players={players} startedAt={match.startedAt} now={now}
        bountyTargetId={match.bountyTargetId} feedback={feedback} busy={busy}
        onVote={(target) => void act(() => sendCommand("vote_bounty", matchId, { p_target_id: target }), "Vote cast.")} />
    ));
  }

  if (!player || viewer.role !== "player") {
    return shell("SYNCING", <p className="m-auto">Checking your row…</p>);
  }

  const shieldWait = remaining(viewer.shieldReadyAt, now);
  const shieldActive = remaining(player.shieldUntil, now) > 0;
  const beyondStorm = Math.hypot(player.position.x, player.position.y) > match.stormRadius;
  const hasBounty = match.bountyTargetId === player.id;
  const signature = rowStyle(player.id, player.character);
  const isEligible = (row: PlayerState) => row.id !== player.id && row.id !== player.allyId
    && Math.hypot(row.position.x - player.position.x, row.position.y - player.position.y) <= 15;
  const locked = players.find((row) => row.id === lockedId);
  const target = aim
    ? pickTarget(player, players, aim)
    : locked ? (isEligible(locked) ? locked : null) : pickTarget(player, players, null);
  return shell("LIVE", (
    <div className="controller-combat">
      <section className={`controller-hud rounded-2xl border p-3 ${beyondStorm ? "border-signal/55 bg-signal/10" : "border-white/15 bg-white/5"}`}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <PilotPortrait style={signature} compact />
            <div className="min-w-0">
              <h1 className="truncate font-display text-2xl uppercase">{player.name}</h1>
              <p className="font-sql text-[10px] tracking-wider text-white/65 uppercase">{signature.name} row</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <span className={`font-sql text-sm font-bold ${player.hp <= 30 ? "text-signal" : "text-supabase"}`}>{player.hp} HP</span>
            <StormMap expanded={Boolean(match.solo)} player={player} players={players} target={target ?? undefined} radius={match.stormRadius} danger={beyondStorm} />
          </div>
        </div>
        <meter min={0} max={100} value={player.hp} aria-label="Health" className="sr-only" />
        <div aria-hidden key={damage?.hit ?? "health"} className={`mt-3 h-2 overflow-hidden rounded-full bg-white/10 ${damage ? "controller-damage" : ""}`}>
          <div className={`h-full rounded-full transition-[width] ${player.hp <= 30 ? "bg-signal" : "bg-supabase"}`} style={{ width: `${player.hp}%` }} />
        </div>
        <div className="mt-3 flex items-center justify-between gap-2 font-sql text-[10px] tracking-wide uppercase">
          <span className="text-white/65">{players.length} rows alive</span>
          {beyondStorm && <span className="font-bold text-signal">Outside safe zone</span>}
          {time.stormIn > 0 && <span className="text-white/65">Storm in {time.stormIn}s</span>}
          {damage && <span className="font-bold text-signal">−{damage.amount} HP</span>}
          {hasBounty && <span className="font-bold text-amber">Bounty on you</span>}
        </div>
      </section>

      <div className="controller-aim controller-reticle" data-locked={Boolean(target)}>
        <span aria-hidden className="controller-crosshair">⊕</span>
        <div className="min-w-0">
          <p>{aim ? "Direction aim" : locked ? "Target lock" : "Auto-aim"}</p>
          <strong>{target?.name ?? (locked && !aim ? "Target out of range" : "No target in range")}</strong>
        </div>
        {shotFeedback && <output key={shotFeedback.at} className="controller-shot-result">{shotFeedback.label}</output>}
      </div>
      <div className="controller-move">
        <Joystick matchId={matchId} />
      </div>
      <div className="controller-fire">
        <ChargeControl matchId={matchId} ready={!remaining(viewer.fireReadyAt, now)}
          chargingSince={player.chargingSince} now={now} refresh={refresh} onProblem={setFeedback}
          onAim={setAim} lockedTargetId={locked?.id ?? null} resolveTarget={(direction) => pickTarget(player, players, direction)?.id ?? null} />
      </div>

      <button type="button" data-shield-active={shieldActive} className={actionButton + " controller-shield flex min-h-14 items-center justify-between border-sky/50 bg-sky/10 text-sky active:scale-[.98]"}
        disabled={busy || shieldWait > 0 || shieldActive}
        onClick={() => void act(() => sendCommand("activate_shield", matchId, {}), "Shield raised.")}>
        <span>Shield</span>
        <span className="font-sql text-xs uppercase">
          {shieldActive ? "Active" : shieldWait ? `${(shieldWait / 1_000).toFixed(1)}s` : busy ? "Sending…" : "Tap"}
        </span>
      </button>
      <p role="status" className="controller-feedback min-h-8 py-2 text-sm text-white/75">{feedback}</p>
      <div className="controller-tools">
        <section className="controller-roster rounded-xl border border-white/20">
          <h2 className="px-3 py-2 text-xs font-bold">{players.length} rows alive</h2>
          <ol className="controller-row-list">
            {players.map((row) => (
              <li key={row.id}>
                <button type="button" className="controller-row-card"
                  aria-pressed={locked?.id === row.id} disabled={!isEligible(row) && locked?.id !== row.id}
                  onClick={() => setLockedId((current) => current === row.id ? null : row.id)}>
                  <span className="truncate">{rowStyle(row.id, row.character).symbol} {row.name}{row.id === player.id ? " • You" : row.id === player.allyId ? " • Ally" : ""}</span>
                  <span className="shrink-0 font-sql">{row.hp} HP</span>
                  <span className="controller-row-health" aria-hidden><span style={{ width: `${row.hp}%` }} /></span>
                </button>
              </li>
            ))}
          </ol>
        </section>
        <AlliancePanel viewer={viewer} player={player} players={players} now={now} busy={busy} act={act} matchId={matchId} />
      </div>
      <p className="controller-rotate-note">Rotate for gamepad mode · Move left, aim and fire right</p>
    </div>
  ));
}

function StormMap({ expanded, player, players, target, radius, danger }: {
  expanded: boolean;
  player: PlayerState;
  players: PlayerState[];
  target?: PlayerState;
  radius: number;
  danger: boolean;
}) {
  return (
    <div role="img" aria-label={danger ? "You are outside the safe zone" : "You are inside the safe zone"}
      className={`relative grid shrink-0 place-items-center rounded-full border border-white/20 bg-arena ${expanded ? "size-16 shadow-[inset_0_0_16px_#3ecf8e30]" : "size-10"}`}>
      <span aria-hidden className="absolute rounded-full border border-signal/80 bg-signal/15"
        style={{ width: `${Math.min(100, radius / 32 * 100)}%`, aspectRatio: 1 }} />
      <span aria-hidden className="absolute size-1.5 -translate-1/2 rounded-full bg-white transition-[left,top] duration-200 ease-linear motion-reduce:transition-none"
        style={{ left: `${50 + player.position.x / 64 * 100}%`, top: `${50 + player.position.y / 64 * 100}%` }} />
      {players.filter((row) => row.id !== player.id && row.id !== target?.id).map((row) => (
        <span key={row.id} aria-hidden className={`absolute size-1 -translate-1/2 rounded-full transition-[left,top] duration-200 ease-linear ${row.id === player.allyId ? "bg-alliance" : "bg-white/55"}`}
          style={{ left: `${50 + row.position.x / 64 * 100}%`, top: `${50 + row.position.y / 64 * 100}%` }} />
      ))}
      {target && <span aria-hidden className="absolute size-1.5 -translate-1/2 rounded-full border border-signal transition-[left,top] duration-200 ease-linear motion-reduce:transition-none"
        style={{ left: `${50 + target.position.x / 64 * 100}%`, top: `${50 + target.position.y / 64 * 100}%` }} />}
    </div>
  );
}

type AllianceProps = {
  viewer: ActiveViewer;
  player: PlayerState;
  players: PlayerState[];
  now: number;
  busy: boolean;
  matchId: string;
  act: (operation: () => Promise<Result<null>>, success: string) => Promise<void>;
};

function AlliancePanel({ viewer, player, players, now, busy, act, matchId }: AllianceProps) {
  const ally = players.find((entry) => entry.id === player.allyId);
  const pending = viewer.invitations.filter((entry) => remaining(entry.expiresAt, now));
  const outgoing = pending.find((entry) => entry.requesterId === player.id);
  const incoming = pending.filter((entry) => entry.recipientId === player.id);
  const nearby = players.filter((entry) =>
    entry.id !== player.id && !entry.allyId
      && Math.hypot(entry.position.x - player.position.x, entry.position.y - player.position.y) <= 12,
  ).sort((first, second) =>
    Math.hypot(first.position.x - player.position.x, first.position.y - player.position.y)
    - Math.hypot(second.position.x - player.position.x, second.position.y - player.position.y));
  const nearest = nearby[0];
  const allianceWait = remaining(viewer.allyReadyAt, now);

  return (
    <details open={incoming.length > 0 || Boolean(ally)} className="rounded-xl border border-alliance/30 bg-alliance/5">
      <summary className="flex min-h-12 cursor-pointer items-center justify-between px-4 font-bold text-alliance">
        <span>{ally ? `Ally: ${ally.name}` : outgoing ? "Invite sent" : incoming.length ? "Alliance request" : "Alliances"}</span>
        {incoming.length > 0 ? <span className="text-xs">{incoming.length} invitation{incoming.length === 1 ? "" : "s"}</span> : null}
      </summary>
      <div className="grid gap-2 px-4 pb-4">
        {!ally && !outgoing && !incoming.length && !allianceWait && nearest && (
          <button className={actionButton + " border-alliance/55 bg-alliance/10 text-alliance"} disabled={busy}
            onClick={() => void act(() => sendCommand("request_alliance", matchId, { p_target_id: nearest.id }), `Invite sent to ${nearest.name}.`)}>
            Invite nearest · {nearest.name}
          </button>
        )}
        {ally ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 truncate text-sm text-alliance">Linked with {ally.name}</span>
            <button type="button" className={actionButton + " border-signal/55 text-signal"} disabled={busy}
              onClick={() => void act(() => sendCommand("betray_ally", matchId, {}), "Alliance broken.")}>Betray</button>
          </div>
        ) : (
          <>
            {incoming.map((invitation) => (
              <div key={invitation.id} className="rounded-lg border border-alliance/20 p-2">
                <p className="px-2 pb-2 text-sm">{players.find((entry) => entry.id === invitation.requesterId)?.name ?? "A nearby player"} wants to link.</p>
                <div className="grid grid-cols-2 gap-2">
                  <button className={actionButton + " border-alliance/60 text-alliance"} disabled={busy || allianceWait > 0}
                    onClick={() => void act(() => sendCommand("respond_alliance", matchId, { p_request_id: invitation.id, p_accept: true }), "Alliance accepted.")}>Accept</button>
                  <button className={actionButton + " border-white/20"} disabled={busy}
                    onClick={() => void act(() => sendCommand("respond_alliance", matchId, { p_request_id: invitation.id, p_accept: false }), "Invitation declined.")}>Decline</button>
                </div>
              </div>
            ))}
            {outgoing ? (
              <p className="text-sm text-alliance">Invitation pending for {players.find((entry) => entry.id === outgoing.recipientId)?.name ?? "another player"}.</p>
            ) : allianceWait ? (
              <p className="text-sm text-white/65">Alliances available in {Math.ceil(allianceWait / 1_000)}s.</p>
            ) : nearby.length ? (
              <ul className="grid max-h-52 gap-2 overflow-y-auto">
                {nearby.slice(incoming.length ? 0 : 1).map((candidate) => (
                  <li key={candidate.id}>
                    <button className={actionButton + " flex w-full justify-between gap-3 border-alliance/25"} disabled={busy}
                      onClick={() => void act(() => sendCommand("request_alliance", matchId, { p_target_id: candidate.id }), "Invitation sent.")}>
                      <span className="truncate">{candidate.name}</span><span className="text-xs text-alliance">Invite</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-white/65">Move closer to an unlinked player.</p>}
          </>
        )}
      </div>
    </details>
  );
}

type GhostProps = {
  viewer: GhostViewer;
  players: PlayerState[];
  startedAt: string | null;
  now: number;
  bountyTargetId: string | null;
  feedback: string;
  busy: boolean;
  onVote: (target: string) => void;
};

function GhostConsole({ viewer, players, startedAt, now, bountyTargetId, feedback, busy, onVote }: GhostProps) {
  const elapsed = startedAt ? Math.max(0, now - Date.parse(startedAt)) : 0;
  const windowIndex = Math.floor(elapsed / 15_000);
  const voted = viewer.votedWindow === windowIndex;
  return (
    <section className="pt-5">
      <h1 className="font-display text-6xl uppercase text-ghost">Ghost</h1>
      <div className="mt-6 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-xl font-bold">Vote a bounty</h2>
        <p className="font-sql text-xs text-ghost">{Math.ceil((15_000 - elapsed % 15_000) / 1_000)}s to tally</p>
      </div>
      <p className="min-h-9 py-2 text-sm text-white/70" role="status">
        {voted ? "Vote cast. You can vote again next round." : feedback || "Pick a row still standing."}
      </p>
      <ul className="mt-2 grid gap-2">
        {players.map((player) => (
          <li key={player.id}>
            <button className={actionButton + " flex w-full justify-between border-ghost/35 bg-ghost/10"} disabled={busy || voted}
              onClick={() => onVote(player.id)}>
              <span className="min-w-0 truncate">{player.name}</span>
              <span className="shrink-0 font-sql text-xs text-ghost">{bountyTargetId === player.id ? "BOUNTY" : `${player.hp} HP`}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const actionButton = "min-h-11 rounded-lg border px-4 py-2 font-bold disabled:cursor-default disabled:opacity-50";
