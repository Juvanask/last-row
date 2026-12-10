const roundDuration = 150;
const stormDelay = 20;

export function roundClock(startedAt: string | null, now: number) {
  const elapsed = startedAt ? Math.max(0, (now - Date.parse(startedAt)) / 1000) : 0;
  const secondsLeft = Math.max(0, Math.ceil(roundDuration - elapsed));
  const stormIn = Math.max(0, Math.ceil(stormDelay - elapsed));
  const display = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`;
  return { elapsed, secondsLeft, stormIn, display };
}
