const rowStyles = [
  { name: "Volt", symbol: "✦", color: "#46e6a3" },
  { name: "Nova", symbol: "◆", color: "#aa9aff" },
  { name: "Flux", symbol: "≋", color: "#6adfff" },
  { name: "Ember", symbol: "▲", color: "#ffad70" },
  { name: "Pulse", symbol: "◉", color: "#ff87ba" },
  { name: "Orbit", symbol: "✶", color: "#e6dc65" },
] as const;

export function rowStyle(id: string) {
  const hash = [...id].reduce((value, character) => Math.imul(value ^ character.charCodeAt(0), 16777619), 2166136261);
  return rowStyles[(hash >>> 0) % rowStyles.length];
}
