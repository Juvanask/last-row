"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ensureGameSession, getGameClient, runRpc } from "@/game/client";
import { rowStyles, type Character } from "@/game/row-style";
import { useMatch } from "@/game/use-match";
import { commandId, errorMessage } from "./commands";
import { ControllerTheme } from "./theme";
import { PlayerConsole } from "./player-console";

const roomPattern = /^[A-Z2-9]{6}$/;
const matchPattern = /^[a-f0-9-]{36}$/i;

function roomStorage(room: string, value?: string | null) {
  try {
    const key = `last-row:room:${room}`;
    if (value === null) window.localStorage.removeItem(key);
    else if (value !== undefined) window.localStorage.setItem(key, value);
    else return window.localStorage.getItem(key);
  } catch {
    // The controller still works in memory when storage is unavailable.
  }
  return null;
}

export function PlayClient() {
  const scannedRoom = useSearchParams().get("room")?.trim().toUpperCase() ?? "";
  return <ControllerTheme><Room scannedRoom={scannedRoom} /></ControllerTheme>;
}

function Room({ scannedRoom }: { scannedRoom: string }) {
  const [room, setRoom] = useState(scannedRoom.slice(0, 6));
  const [handle, setHandle] = useState("");
  const [character, setCharacter] = useState<Character>("volt");
  const [matchId, setMatchId] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const [joining, setJoining] = useState(false);
  const [loading, setLoading] = useState(true);
  const joinAttempt = useRef<{ room: string; handle: string; character: Character; id: string } | null>(null);
  const joinInProgress = useRef(false);
  const { snapshot, error, refresh } = useMatch(matchId);

  useEffect(() => {
    let active = true;
    async function restore() {
      try {
        if (!roomPattern.test(scannedRoom)) return;
        const cached = roomStorage(scannedRoom);
        if (!cached || !matchPattern.test(cached)) return;
        const { data } = await getGameClient().auth.getSession();
        if (active && data.session) setMatchId(cached);
      } catch {
        // A reconnect can still go through the normal join form.
      } finally {
        if (active) setLoading(false);
      }
    }
    void restore();
    return () => { active = false; };
  }, [scannedRoom]);

  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = room.trim().toUpperCase();
    const name = handle.trim();
    if (joinInProgress.current) return;
    if (!roomPattern.test(code) || !name) {
      setProblem("Enter a six-character room code and a handle.");
      return;
    }

    joinInProgress.current = true;
    setJoining(true);
    setProblem("");
    try {
      await ensureGameSession();
      if (joinAttempt.current?.room !== code || joinAttempt.current.handle !== name || joinAttempt.current.character !== character) {
        joinAttempt.current = { room: code, handle: name, character, id: commandId() };
      }
      const result = await runRpc("join_match_character", {
        p_room_code: code, p_name: name, p_command_id: joinAttempt.current.id, p_character: character,
      });
      if (result.ok) {
        roomStorage(code, result.data.matchId);
        setMatchId(result.data.matchId);
        const url = new URL(window.location.href);
        url.searchParams.set("room", code);
        if (url.href !== window.location.href) {
          window.history.replaceState(window.history.state, "", url);
        }
      } else {
        joinAttempt.current = null;
        setProblem(result.code === "wrong_phase" ? "This match has already started." : errorMessage[result.code]);
      }
    } catch {
      setProblem("Could not reach the match. Try joining again.");
    } finally {
      joinInProgress.current = false;
      setJoining(false);
    }
  }

  function chooseRoom() {
    roomStorage(room, null);
    setMatchId(null);
    setProblem("");
    joinAttempt.current = null;
  }

  if (matchId && snapshot?.matchId === matchId) {
    return <PlayerConsole snapshot={snapshot} error={error} refresh={refresh} onLeave={chooseRoom} />;
  }

  return (
    <main className="relative flex min-h-[calc(100dvh-3rem)] items-center justify-center overflow-hidden px-5 py-8">
      <div className="relative w-full max-w-sm">
        <p className="mb-4 font-sql text-xs tracking-[0.3em] text-supabase">PLAYER CONNECTION</p>
        <h1 className="font-display text-[clamp(3rem,14vw,5rem)] leading-[0.97] uppercase">
          Last Row<br /><span className="text-supabase">Standing</span>
        </h1>
        {loading || matchId ? (
          <div className="mt-10 space-y-4" aria-live="polite">
            <p>{error ? "Connection interrupted." : "Connecting to the arena…"}</p>
            {error && <button className={primaryButton} onClick={() => void refresh()}>Retry connection</button>}
            {matchId && <button className={secondaryButton} onClick={chooseRoom}>Enter a room code</button>}
          </div>
        ) : (
          <form className="mt-9 grid gap-4" onSubmit={join}>
            <label className="grid gap-2 text-sm font-medium">
              Room code
              <input className={textInput + " font-sql tracking-[0.22em] uppercase"} value={room}
                autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={6} required
                onChange={(event) => setRoom(event.target.value.toUpperCase())} />
            </label>
            <label className="grid gap-2 text-sm font-medium">
              Handle
              <input className={textInput} value={handle} autoComplete="nickname" placeholder="Pick a name"
                maxLength={20} required onChange={(event) => setHandle(event.target.value)} />
            </label>
            <fieldset className="grid grid-cols-3 gap-2">
              <legend className="mb-2 text-sm font-medium">Choose a character</legend>
              {rowStyles.map((style) => (
                <button key={style.key} type="button" aria-pressed={style.key === character}
                  className="grid min-h-12 place-items-center rounded-lg border border-white/15 bg-white/5 p-2 text-xs aria-pressed:border-supabase aria-pressed:bg-supabase/10"
                  onClick={() => setCharacter(style.key)}>
                  <span aria-hidden className="text-xl leading-none">{style.symbol}</span>
                  {style.name}
                </button>
              ))}
            </fieldset>
            {problem && <p className="text-sm text-signal" role="status">{problem}</p>}
            <button className={primaryButton} disabled={joining}>{joining ? "Joining…" : "Join match"}</button>
          </form>
        )}
      </div>
    </main>
  );
}

const textInput = "min-h-12 rounded-lg border border-white/15 bg-white/5 px-4 text-base text-white focus:border-supabase focus:outline-none";
const primaryButton = "controller-primary min-h-12 rounded-lg bg-supabase px-4 font-bold text-arena disabled:opacity-60";
const secondaryButton = "min-h-12 rounded-lg border border-white/20 px-4 text-white";
