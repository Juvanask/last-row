import { randomInt, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import { createClient } from "@supabase/supabase-js";
import pg from "pg";
import WebSocket from "ws";

const { NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key } = process.env;
const count = Number(process.env.BOTS ?? 12);
const joinCode = process.env.ROOM_CODE?.trim().toUpperCase();
const recording = process.env.REPLAY_PATH;
if (!url || !key || !Number.isInteger(count) || count < 2 || count > 100) {
  throw new Error("Set both Supabase variables and BOTS between 2 and 100.");
}
if ((!joinCode || recording) && !process.env.LOCAL_DATABASE_URL) {
  throw new Error("Set LOCAL_DATABASE_URL to provision or record a local match.");
}

const api = () => createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false },
  realtime: { transport: WebSocket },
});

async function signIn(client) {
  const { data, error } = await client.auth.signInAnonymously();
  if (error) throw error;
  return data.user.id;
}

async function call(client, operation, args) {
  const { data, error } = await client.rpc(operation, args);
  if (error) throw new Error(`${operation}: ${error.message}`);
  return data;
}

function requireSuccess(result) {
  if (!result.ok) throw new Error(result.code);
  return result.data;
}

async function createRoom(db, hostId) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (let attempt = 0; attempt < 8; attempt++) {
    const room = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("");
    const { rows } = await db.query(
      "insert into game_private.matches (room_code, host_user_id) values ($1, $2) on conflict (room_code) do nothing returning id",
      [room, hostId],
    );
    if (rows.length) return { id: rows[0].id, room };
  }
  throw new Error("Unable to reserve a room code.");
}

async function connectFrames(client, matchId, onFrame) {
  await client.realtime.setAuth();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Private Realtime subscription timed out.")), 12_000);
    client.channel(`match:${matchId}`, { config: { private: true } })
      .on("broadcast", { event: "frame" }, ({ payload }) => onFrame(payload))
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          clearTimeout(timer);
          resolve();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          clearTimeout(timer);
          reject(new Error(`Private Realtime subscription failed: ${status}`));
        }
      });
  });
}

const clients = [];
const db = process.env.LOCAL_DATABASE_URL ? new pg.Pool({
  connectionString: process.env.LOCAL_DATABASE_URL, connectionTimeoutMillis: 5_000,
}) : null;
const abort = new AbortController();
process.once("SIGINT", () => abort.abort());

try {
  const host = joinCode ? null : api();
  if (host) clients.push(host);
  const created = host ? await createRoom(db, await signIn(host)) : null;
  const room = joinCode ?? created.room;
  const bots = [];

  for (let index = 0; index < count; index += 8) {
    const group = await Promise.all(Array.from({ length: Math.min(8, count - index) }, async (_, slot) => {
      const client = api();
      clients.push(client);
      await signIn(client);
      const args = {
        p_room_code: room,
        p_name: `BOT ${String(index + slot + 1).padStart(2, "0")}`,
        p_command_id: randomUUID(),
      };
      const joined = requireSuccess(await call(client, "join_match", args));
      if (!index && !slot) {
        const duplicate = requireSuccess(await call(client, "join_match", args));
        if (joined.playerId !== duplicate.playerId) throw new Error("Join retry changed identity.");
      }
      return { client, ...joined, phase: (index + slot) * 2.39996, turn: 0, chargeAt: 0 };
    }));
    bots.push(...group);
  }

  const matchId = created?.id ?? bots[0].matchId;
  const matchArgs = { p_match_id: matchId };
  const command = (bot, name, args = {}) => call(bot.client, name, {
    ...matchArgs, p_command_id: randomUUID(), ...args,
  });
  if (bots.some((bot) => bot.matchId !== matchId)) throw new Error("Unexpected match ID.");

  const arrival = [];
  const actionTimes = [];
  const delivered = new Array(count).fill(0);
  let latest = requireSuccess(await call(host ?? bots[0].client, "game_snapshot", matchArgs));
  const roster = new Map(latest.players.map((player) => [player.id, player]));
  for (let offset = 0; offset < count; offset += 8) {
    await Promise.all(bots.slice(offset, offset + 8).map((bot, index) =>
      connectFrames(bot.client, matchId, (frame) => {
        delivered[offset + index]++;
        if (!index && !offset) {
          arrival.push(Math.max(0, Date.now() - Date.parse(frame.serverTime)));
          if (BigInt(frame.sequence) <= BigInt(latest.sequence)) return;
          latest = { ...latest, match: frame.match, sequence: frame.sequence };
          for (const player of frame.upsert) roster.set(player.id, player);
          for (const id of frame.remove) roster.delete(id);
        }
      }),
    ));
  }

  if (host) {
    const forbidden = await command(bots[0], "start_match");
    if (forbidden.ok || forbidden.code !== "unauthorized") throw new Error("Non-host start was not rejected.");
    requireSuccess(await command({ client: host }, "start_match"));
    const badMovement = await command(bots[0], "move_intent", { p_x: 10, p_y: 0 });
    if (badMovement.ok) throw new Error("Invalid movement was accepted.");
  }

  console.log(`Room ${room} · ${matchId} · ${bots.length} connected bots`);
  let failed;
  async function driveClock() {
    while (host && !abort.signal.aborted) {
      const tick = requireSuccess(await call(host, "tick_match", matchArgs));
      await wait(tick.caughtUp ? 180 : 20);
    }
  }

  async function driveBot(bot) {
    await wait(randomInt(200));
    while (!abort.signal.aborted) {
      if (latest.match.status === "running" && roster.has(bot.playerId)) {
        const mark = performance.now();
        const { position } = roster.get(bot.playerId);
        const distance = Math.hypot(position.x, position.y);
        const phase = bot.phase + bot.turn * 0.065;
        const steerHome = distance > Math.max(2, latest.match.stormRadius - 5);
        const x = steerHome ? -position.x / distance : Math.cos(phase) * 0.85;
        const y = steerHome ? -position.y / distance : Math.sin(phase) * 0.85;

        if (bot.chargeAt && mark - bot.chargeAt > 1_120) {
          await command(bot, "release_charge");
          bot.chargeAt = 0;
        } else if (!bot.chargeAt && bot.turn % 12 === 1) {
          const result = await command(bot, "begin_charge");
          if (result.ok) bot.chargeAt = mark;
        } else if (bot.turn % 25 === 0) {
          await command(bot, "activate_shield");
        } else {
          await command(bot, "move_intent", { p_x: x, p_y: y });
        }
        bot.turn++;
        actionTimes.push(performance.now() - mark);
      }
      await wait(250);
    }
  }

  function guard(promise) {
    return promise.catch((error) => {
      failed ??= error;
      abort.abort();
    });
  }

  const workers = [guard(driveClock()), ...bots.map((bot) => guard(driveBot(bot)))];
  try {
    const deadline = Date.now() + 240_000;
    while (!abort.signal.aborted && latest.match.status !== "finished" && Date.now() < deadline) {
      await wait(850);
      const snapshot = requireSuccess(await call(host ?? bots[0].client, "game_snapshot", matchArgs));
      if (BigInt(snapshot.sequence) >= BigInt(latest.sequence)) {
        latest = snapshot;
        roster.clear();
        for (const player of snapshot.players) roster.set(player.id, player);
      }
    }
    if (failed) throw failed;
    if (abort.signal.aborted) throw new Error("Simulation interrupted.");
    if (latest.match.status !== "finished") throw new Error("The match did not finish in time.");
    latest = requireSuccess(await call(host ?? bots[0].client, "game_snapshot", matchArgs));
    if (latest.players.length !== 1 || latest.players[0].id !== latest.match.winnerId) {
      throw new Error("The winner did not match the last active row.");
    }
    if (delivered.some((frames) => !frames)) throw new Error("A bot received no private frames.");
  } finally {
    abort.abort();
    await Promise.all(workers);
  }

  const p95 = (samples) => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]?.toFixed(0);
  console.log(`Winner ${latest.players[0].name} · p95 RPC ${p95(actionTimes)} ms · p95 frame ${p95(arrival)} ms`);
  if (recording) {
    const { writeFile } = await import("node:fs/promises");
    const { rows } = await db.query(
      "select payload from game_private.events where match_id = $1 order by sequence",
      [matchId],
    );
    const frames = rows.map(({ payload }) => payload);
    if (!frames.length || frames.at(-1).match.winnerId !== latest.match.winnerId) {
      throw new Error("The event journal did not contain the recorded winner.");
    }
    await writeFile(recording, JSON.stringify({ version: 1, matchId, frames }), { flag: "wx" });
    console.log(`Saved committed match replay to ${recording}`);
  }
} finally {
  await Promise.all(clients.map((client) => client.removeAllChannels()));
  await db?.end();
}
