export const rowStyles = [
  { key: "volt", name: "Volt", symbol: "✦", color: "#46e6a3" },
  { key: "nova", name: "Nova", symbol: "◆", color: "#aa9aff" },
  { key: "flux", name: "Flux", symbol: "≋", color: "#6adfff" },
  { key: "ember", name: "Ember", symbol: "▲", color: "#ffad70" },
  { key: "pulse", name: "Pulse", symbol: "◉", color: "#ff87ba" },
  { key: "orbit", name: "Orbit", symbol: "✶", color: "#e6dc65" },
] as const;

export type Character = typeof rowStyles[number]["key"];

export function rowStyle(id: string, character?: Character | null) {
  const selected = rowStyles.find((style) => style.key === character);
  if (selected) return selected;
  const hash = [...id].reduce((value, character) => Math.imul(value ^ character.charCodeAt(0), 16777619), 2166136261);
  return rowStyles[(hash >>> 0) % rowStyles.length];
}
