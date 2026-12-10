import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Rpc } from "./contracts";

let client: SupabaseClient | undefined;

export function getGameClient() {
  if (!client) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) throw new Error("Configure the Supabase URL and publishable key.");
    client = createClient(url, key);
  }
  return client;
}

export class GameRpcError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "GameRpcError";
  }
}

export async function runRpc<Name extends keyof Rpc>(
  name: Name,
  args: Rpc[Name]["args"],
): Promise<Rpc[Name]["result"]> {
  const { data, error } = await getGameClient().rpc(name, args);
  if (error) throw new GameRpcError(error.message, error.code);
  return data as Rpc[Name]["result"];
}

let sessionRequest: ReturnType<typeof getSession> | undefined;

async function getSession() {
  const auth = getGameClient().auth;
  const existing = await auth.getSession();
  if (existing.error) throw existing.error;
  if (existing.data.session) return existing.data.session;
  const { data, error } = await auth.signInAnonymously();
  if (error) throw error;
  if (!data.session) throw new Error("Supabase returned no session.");
  return data.session;
}

export function ensureGameSession() {
  sessionRequest ??= getSession().finally(() => {
    sessionRequest = undefined;
  });
  return sessionRequest;
}
