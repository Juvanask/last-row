export const rowStyles = [
  { key: "volt", name: "Interceptor", symbol: "✦", color: "#46e6a3" },
  { key: "nova", name: "Wraith", symbol: "◆", color: "#aa9aff" },
  { key: "flux", name: "Scout", symbol: "≋", color: "#6adfff" },
  { key: "ember", name: "Ronin", symbol: "▲", color: "#ffad70" },
  { key: "pulse", name: "Sentinel", symbol: "◉", color: "#ff87ba" },
  { key: "orbit", name: "Vanguard", symbol: "✶", color: "#e6dc65" },
] as const;

export type Character = typeof rowStyles[number]["key"];

export function rowStyle(id: string, character?: Character | null) {
  const selected = rowStyles.find((style) => style.key === character);
  if (selected) return selected;
  const hash = [...id].reduce((value, character) => Math.imul(value ^ character.charCodeAt(0), 16777619), 2166136261);
  return rowStyles[(hash >>> 0) % rowStyles.length];
}
