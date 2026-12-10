"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ensureGameSession, runRpc } from "@/game/client";

export default function HostPage() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function createMatch() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      await ensureGameSession();
      const result = await runRpc("create_match", {});
      if (!result.ok) throw new Error("Could not open a match. Please try again.");

      const { matchId, roomCode } = result.data;
      router.push(`/arena?${new URLSearchParams({ match: matchId, room: roomCode })}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to connect.");
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-7 px-7 py-12">
      <a href="/" className="font-sql text-xs tracking-widest text-supabase">LAST ROW STANDING</a>
      <h1 className="font-display text-6xl uppercase">Host console</h1>
      <button type="button" onClick={() => void createMatch()} disabled={busy}
        className="min-h-12 bg-supabase px-5 font-semibold text-arena disabled:opacity-60">
        {busy ? "Opening projector…" : "Create Match"}
      </button>
      {message && <p role="status" className="text-amber">{message}</p>}
    </main>
  );
}
