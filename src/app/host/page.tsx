"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ensureGameSession, runRpc } from "@/game/client";

const UUID_PATTERN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export default function HostPage() {
  const router = useRouter();
  const [userId, setUserId] = useState("");
  const [matchId, setMatchId] = useState("");
  const [room, setRoom] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function connect(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const session = await ensureGameSession();
      setUserId(session.user.id);
      if (!userId) return;

      const match = matchId.trim().toLowerCase();
      const code = room.trim().toUpperCase();
      if (!UUID_PATTERN.test(match) || !/^[A-Z2-9]{6}$/.test(code)) {
        setMessage("Enter the match UUID and six-character room code.");
        return;
      }
      const result = await runRpc("game_snapshot", { p_match_id: match });
      if (!result.ok || result.data.viewer.role !== "host") {
        setMessage("This session does not have host access to that match.");
        return;
      }
      router.push(`/arena?match=${match}&room=${code}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to connect.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-7 px-7 py-12">
      <a href="/" className="font-sql text-xs tracking-widest text-supabase">LAST ROW STANDING</a>
      <h1 className="font-display text-6xl uppercase">Host console</h1>
      <form className="grid gap-5" onSubmit={connect}>
        {userId && (
          <>
            <label className="grid gap-2 text-sm">
              Host user ID
              <input className="border border-white/20 bg-white/5 px-3 py-3 font-sql text-xs" readOnly value={userId} onFocus={(event) => event.currentTarget.select()} />
              <span className="text-white/65">Use this ID when provisioning the match in Supabase.</span>
            </label>
            <label className="grid gap-2 text-sm">
              Match UUID
              <input className="border border-white/20 bg-white/5 px-3 py-3 font-sql" required value={matchId} onChange={(event) => setMatchId(event.target.value)} />
            </label>
            <label className="grid gap-2 text-sm">
              Room code
              <input className="border border-white/20 bg-white/5 px-3 py-3 font-sql uppercase" autoCapitalize="characters" required maxLength={6} value={room} onChange={(event) => setRoom(event.target.value)} />
            </label>
          </>
        )}
        <button className="min-h-12 bg-supabase px-5 font-semibold text-arena disabled:opacity-60" disabled={busy}>
          {busy ? "Connecting…" : userId ? "Open projector" : "Get host user ID"}
        </button>
        {message && <p role="status" className="text-amber">{message}</p>}
      </form>
    </main>
  );
}
