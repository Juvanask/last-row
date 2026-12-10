"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { applyFrame } from "./apply-frame";
import { getGameClient, runRpc } from "./client";
import { FRAME_EVENT, matchTopic, type Frame, type Snapshot } from "./contracts";

type Feed = { snapshot: Snapshot | null; frame: Frame | null; error: string | null };
const EMPTY: Feed = { snapshot: null, frame: null, error: null };

export function useMatch(matchId: string | null) {
  const [feed, setFeed] = useState<Feed>(EMPTY);
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const refresh = useCallback(() => refreshRef.current(), []);

  useEffect(() => {
    setFeed(EMPTY);
    if (!matchId) return;

    let active = true;
    let state: Snapshot | null = null;
    let outstanding: Promise<void> | undefined;
    let pending = new Map<bigint, Frame>();
    let synced = false;
    let lastFrameAt = 0;
    let lastEffectSequence = -1n;

    function drain() {
      if (!state || !active) return;
      let last: Frame | null = null;
      const effects: Frame["effects"] = [];
      for (const [sequence, frame] of [...pending].sort(([a], [b]) => a < b ? -1 : 1)) {
        const watermark = BigInt(state.sequence);
        if (sequence > watermark + 1n) break;
        pending.delete(sequence);
        if (sequence >= watermark && sequence > lastEffectSequence) {
          last = frame;
          effects.push(...frame.effects);
          lastEffectSequence = sequence;
        }
        if (sequence <= watermark) continue;

        state = applyFrame(state, frame);
      }
      const snapshot = state;
      const nextFrame = last ? { ...last, effects } : null;
      setFeed((previous) => ({ snapshot, frame: nextFrame ?? previous.frame, error: null }));
    }

    function pull() {
      if (!active) return Promise.resolve();
      outstanding ??= (async () => {
        try {
          const result = await runRpc("game_snapshot", { p_match_id: matchId! });
          if (!active) return;
          if (!result.ok) throw new Error(result.code.replaceAll("_", " "));
          const next = result.data;
          const roomIsQuiet = Date.now() - lastFrameAt > 1_000;
          if (!state || BigInt(next.sequence) === BigInt(state.sequence)
            || (BigInt(next.sequence) > BigInt(state.sequence) && (!synced || roomIsQuiet || pending.size > 0))) {
            state = next;
          } else {
            // Private data may arrive while realtime is applying a newer frame.
            const viewer = state.viewer.role === "ghost" && next.viewer.role === "player"
              ? state.viewer : next.viewer;
            state = { ...state, viewer };
          }
          drain();
        } catch (error) {
          if (active) setFeed((previous) => ({
            ...previous,
            error: error instanceof Error ? error.message : "Match connection unavailable.",
          }));
        }
      })().finally(() => { outstanding = undefined; });
      return outstanding;
    }

    refreshRef.current = pull;
    let disconnect: (() => void) | undefined;
    try {
      const client = getGameClient();
      const channel = client.channel(matchTopic(matchId), { config: { private: true } });
      channel.on("broadcast", { event: FRAME_EVENT }, ({ payload }) => {
        const frame = payload as Frame;
        if (!active || frame?.version !== 1 || frame.matchId !== matchId || !/^\d+$/.test(frame.sequence)) return;
        lastFrameAt = Date.now();
        pending.set(BigInt(frame.sequence), frame);
        if (pending.size > 64) pending = new Map([[BigInt(frame.sequence), frame]]);
        drain();
        if (pending.size) void pull();
      });
      channel.subscribe((status) => {
        synced = status === "SUBSCRIBED";
        void pull();
      });
      disconnect = () => { void client.removeChannel(channel); };
    } catch (error) {
      setFeed({ ...EMPTY, error: error instanceof Error ? error.message : "Match connection unavailable." });
    }

    const initialFallback = setTimeout(() => void pull(), 800);
    const poll = setInterval(() => void pull(), 2_000);
    return () => {
      active = false;
      refreshRef.current = async () => {};
      clearTimeout(initialFallback);
      clearInterval(poll);
      disconnect?.();
    };
  }, [matchId]);

  return { ...feed, refresh };
}
