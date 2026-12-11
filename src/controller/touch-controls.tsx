"use client";

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { GameRpcError } from "@/game/client";
import type { Point } from "@/game/contracts";
import { errorMessage, sendCommand } from "./commands";

const neutral = { x: 0, y: 0 };
const moveInterval = 215;

function stickVector(dx: number, dy: number): Point {
  const length = Math.hypot(dx, dy);
  if (length < 6) return neutral;
  const divisor = Math.max(42, length * (1 + Number.EPSILON));
  return { x: dx / divisor, y: dy / divisor };
}

const directions: Record<string, Point> = {
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
};

export function Joystick({ matchId }: { matchId: string }) {
  const [thumb, setThumb] = useState<Point>(neutral);
  const intent = useRef<Point>(neutral);
  const pointer = useRef<number | null>(null);
  const key = useRef<string | null>(null);
  const active = useRef(false);
  const inFlight = useRef(false);
  const nextSend = useRef(0);
  const pending = useRef(false);
  const timer = useRef<number | null>(null);

  function pump() {
    if (inFlight.current || timer.current !== null || (!active.current && !pending.current)) return;
    const delay = nextSend.current - performance.now();
    if (delay > 0) {
      timer.current = window.setTimeout(() => {
        timer.current = null;
        pump();
      }, delay);
      return;
    }
    pending.current = false;
    inFlight.current = true;
    nextSend.current = performance.now() + moveInterval;
    const { x, y } = intent.current;
    void sendCommand("move_intent", matchId, { p_x: x, p_y: y })
      .then((result) => {
        if (!result.ok && result.code === "rate_limited") {
          // Packet timing can put a command inside the database's 200ms interval.
          pending.current = true;
          nextSend.current = Math.max(nextSend.current, performance.now() + 45);
        }
      })
      .catch(() => {
        // Expiry in PostgreSQL stops movement if the connection drops.
      })
      .finally(() => {
        inFlight.current = false;
        pump();
      });
  }

  function update(vector: Point) {
    intent.current = vector;
    setThumb(vector);
    pending.current = true;
    pump();
  }

  function stop() {
    if (!active.current) return;
    active.current = false;
    pointer.current = null;
    key.current = null;
    update(neutral);
  }

  useEffect(() => {
    function stopWhenHidden() {
      if (document.visibilityState === "hidden") stop();
    }
    window.addEventListener("blur", stop);
    document.addEventListener("visibilitychange", stopWhenHidden);
    return () => {
      window.removeEventListener("blur", stop);
      document.removeEventListener("visibilitychange", stopWhenHidden);
      const shouldStop = active.current;
      active.current = false;
      pointer.current = null;
      key.current = null;
      intent.current = neutral;
      pending.current ||= shouldStop;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
      pump();
    };
    // This joystick mounts once for a single match.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchId]);

  function move(event: PointerEvent<HTMLDivElement>) {
    if (pointer.current !== event.pointerId) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    update(stickVector(event.clientX - bounds.left - bounds.width / 2, event.clientY - bounds.top - bounds.height / 2));
  }

  function pressKey(event: KeyboardEvent<HTMLDivElement>) {
    const direction = directions[event.key];
    if (!direction || pointer.current !== null) return;
    event.preventDefault();
    if (event.repeat && key.current === event.key) return;
    key.current = event.key;
    active.current = true;
    update(direction);
  }

  return (
    <div className="grid justify-items-center gap-3">
      <div role="group" aria-label="Move with joystick or arrow keys" tabIndex={0}
        onPointerDown={(event) => {
          if (active.current || event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          pointer.current = event.pointerId;
          active.current = true;
          move(event);
        }}
        onPointerMove={move}
        onPointerUp={(event) => { if (pointer.current === event.pointerId) stop(); }}
        onPointerCancel={(event) => { if (pointer.current === event.pointerId) stop(); }}
        onLostPointerCapture={(event) => { if (pointer.current === event.pointerId) stop(); }}
        onKeyDown={pressKey} onKeyUp={(event) => { if (key.current === event.key) stop(); }} onBlur={() => { if (key.current) stop(); }}
        data-active={thumb.x !== 0 || thumb.y !== 0}
        className="controller-pad controller-stick-pad relative grid touch-none select-none place-items-center rounded-full border border-sky/40 bg-sky/5 outline-none focus-visible:ring-2 focus-visible:ring-sky">
        <span aria-hidden className="absolute inset-[17%] rounded-full border border-sky/20" />
        <span aria-hidden className="absolute inset-x-3 h-px bg-sky/20" />
        <span aria-hidden className="absolute inset-y-3 w-px bg-sky/20" />
        <span aria-hidden className="size-[38%] rounded-full border border-sky/70 bg-arena shadow-[0_0_20px_#7cc4ff55]"
          style={{ transform: `translate(${thumb.x * 38}px, ${thumb.y * 38}px)` }} />
      </div>
      <span className="font-sql text-xs tracking-[0.22em] text-sky">MOVE</span>
    </div>
  );
}

type ChargeProps = {
  matchId: string;
  ready: boolean;
  chargingSince: string | null;
  now: number;
  refresh: () => Promise<void>;
  onProblem: (message: string) => void;
  lockedTargetId: string | null;
  onAim: (direction: Point | null) => void;
  resolveTarget: (direction: Point) => string | null;
};

export function ChargeControl({ matchId, ready, chargingSince, now, refresh, onProblem, onAim, resolveTarget, lockedTargetId }: ChargeProps) {
  const pointer = useRef<number | "keyboard" | null>(null);
  const begin = useRef<Promise<boolean> | null>(null);
  const releasing = useRef(false);
  const autoFire = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [heldSince, setHeldSince] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [firing, setFiring] = useState(0);
  const [aim, setAim] = useState<Point | null>(null);
  const aimRef = useRef<Point | null>(null);
  const aimOrigin = useRef<Point | null>(null);
  const [firedAt, setFiredAt] = useState<number | null>(null);
  const canStart = ready && (firedAt === null || now - firedAt >= 1_250);
  const elapsed = now - (chargingSince ? Date.parse(chargingSince) : heldSince ?? now);
  const percentage = Math.min(100, Math.max(0, elapsed / 16));
  const callbacks = useRef({ onProblem, refresh, now, chargingSince, onAim, resolveTarget, lockedTargetId });
  const localHold = useRef<number | null>(null);
  useEffect(() => {
    callbacks.current = { onProblem, refresh, now, chargingSince, onAim, resolveTarget, lockedTargetId };
  }, [onProblem, refresh, now, chargingSince, onAim, resolveTarget, lockedTargetId]);

  function start(id: number | "keyboard") {
    if (pointer.current !== null || releasing.current || (!canStart && !chargingSince)) return;
    pointer.current = id;
    localHold.current = performance.now();
    setHeldSince(now);
    onProblem("");
    begin.current = chargingSince
      ? Promise.resolve(true)
      : sendCommand("begin_charge", matchId, {}).then((result) => {
          if (!result.ok) onProblem(errorMessage[result.code]);
          return result.ok;
        }).catch(() => {
          onProblem("Charge interrupted. Try again.");
          return false;
        });
    autoFire.current = setTimeout(release, 1_600);
  }

  function aimAt(event: PointerEvent<HTMLButtonElement>) {
    if (pointer.current !== event.pointerId || !aimOrigin.current) return;
    const direction = stickVector(event.clientX - aimOrigin.current.x, event.clientY - aimOrigin.current.y);
    const next = direction === neutral ? null : direction;
    aimRef.current = next;
    setAim(next);
    callbacks.current.onAim(next);
  }

  function release() {
    if (pointer.current === null) return;
    if (autoFire.current !== null) clearTimeout(autoFire.current);
    autoFire.current = null;
    pointer.current = null;
    const direction = aimRef.current;
    const lockedTarget = callbacks.current.lockedTargetId;
    const targetId = direction ? callbacks.current.resolveTarget(direction) : lockedTarget;
    aimRef.current = null;
    aimOrigin.current = null;
    setAim(null);
    callbacks.current.onAim(null);
    const started = begin.current;
    begin.current = null;
    setHeldSince(null);
    releasing.current = true;
    setSubmitting(true);
    const heldMs = localHold.current === null ? 0 : performance.now() - localHold.current;
    localHold.current = null;
    setFiring((pulse) => pulse + 1);
    void (async () => {
      try {
        if (!await started) return;
        // A tap still fires. Let the server's charge reach its minimum first.
        if (heldMs < 230) await new Promise<void>((resolve) => setTimeout(resolve, 230));
        const result = direction || lockedTarget
          ? await sendCommand("release_charge_aimed", matchId, { p_target_id: targetId }).catch((error: unknown) => {
              if (error instanceof GameRpcError && error.code === "PGRST202") {
                callbacks.current.onProblem("Directional aim isn't active in this room. Using auto-aim.");
                return sendCommand("release_charge", matchId, {});
              }
              throw error;
            })
          : await sendCommand("release_charge", matchId, {});
        if (!result.ok) callbacks.current.onProblem(errorMessage[result.code]);
        else setFiredAt(callbacks.current.now);
        void callbacks.current.refresh();
      } catch {
        callbacks.current.onProblem("Fire request interrupted.");
      } finally {
        releasing.current = false;
        setSubmitting(false);
      }
    })();
  }

  useEffect(() => {
    function releaseWhenHidden() {
      if (document.visibilityState === "hidden") release();
    }
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", releaseWhenHidden);
    return () => {
      if (autoFire.current !== null) clearTimeout(autoFire.current);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", releaseWhenHidden);
    };
    // Release reads the current press and callbacks from refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchId]);

  const holding = heldSince !== null;
  return (
    <div className="grid justify-items-center gap-3">
      <button type="button" aria-label="Hold to charge, release to fire" aria-pressed={holding}
        aria-disabled={submitting || (!canStart && !chargingSince)}
        onPointerDown={(event) => {
          if (event.button !== 0 || pointer.current !== null) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          start(event.pointerId);
          if (pointer.current === event.pointerId) aimOrigin.current = { x: event.clientX, y: event.clientY };
        }}
        onPointerMove={aimAt}
        onPointerUp={(event) => { if (pointer.current === event.pointerId) release(); }}
        onPointerCancel={(event) => { if (pointer.current === event.pointerId) release(); }}
        onLostPointerCapture={(event) => { if (pointer.current === event.pointerId) release(); }}
        onKeyDown={(event) => {
          if (event.key !== " " && event.key !== "Enter") return;
          event.preventDefault();
          if (!event.repeat) start("keyboard");
        }}
        onKeyUp={(event) => {
          if (event.key !== " " && event.key !== "Enter") return;
          event.preventDefault();
          if (pointer.current === "keyboard") release();
        }}
        onBlur={() => { if (pointer.current === "keyboard") release(); }}
        className="controller-pad controller-trigger-pad relative grid touch-none select-none place-items-center rounded-full border border-supabase/50 bg-supabase/10 focus-visible:outline-2 focus-visible:outline-supabase aria-disabled:opacity-45"
        data-active={holding}
        style={{
          "--charge-progress": `${percentage}%`,
          backgroundImage: "conic-gradient(var(--color-supabase) var(--charge-progress), transparent 0%)",
        } as CSSProperties}>
        <span className="absolute inset-2 rounded-full border border-supabase/30 bg-arena" />
        {firing > 0 && <span key={firing} aria-hidden className="controller-shot-wave"><span /><b>FIRE</b></span>}
        <span className="relative px-4 text-center font-display text-[clamp(1.2rem,5.8vw,2rem)] uppercase leading-tight text-supabase"
          style={aim ? { transform: `translate(${aim.x * 18}px, ${aim.y * 18}px)` } : undefined}>
          {submitting ? "Firing" : aim ? "Aiming" : holding || chargingSince ? "Release" : canStart ? "Hold to fire" : "Cooling"}
        </span>
      </button>
      <span className="font-sql text-xs tracking-[0.14em] text-supabase">AIM / FIRE</span>
    </div>
  );
}
