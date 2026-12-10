"use client";

import { useEffect, useState, type ChangeEvent } from "react";
import { applyFrame } from "@/game/apply-frame";
import type { Frame, Snapshot } from "@/game/contracts";
import { ProjectorView } from "@/arena/projector";

interface Recording {
  version: 1;
  matchId: string;
  frames: Frame[];
}

function parseRecording(value: unknown): Recording {
  if (!value || typeof value !== "object") throw new Error("Choose a Last Row recording.");
  const recording = value as Recording;
  if (recording.version !== 1 || typeof recording.matchId !== "string"
    || !Array.isArray(recording.frames) || recording.frames.length === 0
    || recording.frames.length > 10_000) throw new Error("Invalid recording header.");

  for (const [index, frame] of recording.frames.entries()) {
    if (!frame || frame.version !== 1 || frame.matchId !== recording.matchId
      || frame.sequence !== String(index + 1) || !Number.isFinite(Date.parse(frame.serverTime))
      || !frame.match || !Array.isArray(frame.effects) || !Array.isArray(frame.upsert)
      || !Array.isArray(frame.remove)) throw new Error("The recording has a missing or invalid frame.");
  }
  const finalFrame = recording.frames.at(-1)!;
  if (finalFrame.match.status !== "finished" || !finalFrame.match.winnerId) {
    throw new Error("The recording does not contain a finished match.");
  }
  return recording;
}

function Playback({ recording, speed }: { recording: Recording; speed: number }) {
  const [view, setView] = useState<{ snapshot: Snapshot | null; frame: Frame | null }>({
    snapshot: null,
    frame: null,
  });

  useEffect(() => {
    let index = 0;
    const first = recording.frames[0];
    let snapshot: Snapshot = {
      version: 1,
      matchId: recording.matchId,
      sequence: "0",
      serverTime: first.serverTime,
      players: [],
      match: first.match,
      viewer: { role: "host" },
    };
    let timer: ReturnType<typeof setTimeout> | undefined;

    function advance() {
      const frame = recording.frames[index++];
      snapshot = applyFrame(snapshot, frame);
      setView({ snapshot, frame });
      const next = recording.frames[index];
      if (next) {
        const gap = Date.parse(next.serverTime) - Date.parse(frame.serverTime);
        timer = setTimeout(advance, Math.max(35, Math.min(850, gap)) / speed);
      }
    }

    advance();
    return () => clearTimeout(timer);
  }, [recording, speed]);

  return <ProjectorView {...view} replay />;
}

export default function ReplayPage() {
  const [ready, setReady] = useState(false);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [run, setRun] = useState(0);
  const [speed, setSpeed] = useState(2);
  const [error, setError] = useState("");

  useEffect(() => setReady(true), []);

  async function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    try {
      if (file.size > 50 * 1024 * 1024) throw new Error("The recording exceeds 50 MB.");
      setRecording(parseRecording(JSON.parse(await file.text())));
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to read the recording.");
    }
  }

  if (recording) return (
    <>
      <Playback key={run} recording={recording} speed={speed} />
      <div className="fixed bottom-4 right-4 z-50 flex gap-3 bg-arena/90 p-2 font-sql text-xs">
        <button onClick={() => setRun((value) => value + 1)}>Restart replay</button>
        <button onClick={() => setRecording(null)}>Open recording</button>
      </div>
    </>
  );

  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center gap-6 px-6">
      <h1 className="font-display text-6xl uppercase text-ghost">Match replay</h1>
      <label className="grid gap-2">
        Playback speed
        <select className="border border-white/20 bg-arena p-3" value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>
          <option value={1}>1×</option><option value={2}>2×</option><option value={3}>3×</option>
        </select>
      </label>
      <label className="grid gap-2">
        Open recording
        <input className="rounded border border-white/20 p-3" type="file" accept=".json,application/json" disabled={!ready} onChange={selectFile} />
      </label>
      {error && <p role="alert" className="text-amber">{error}</p>}
    </main>
  );
}
