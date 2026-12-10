import type { CSSProperties } from "react";
import type { rowStyles } from "@/game/row-style";

export function PilotPortrait({ style, compact = false }: {
  style: typeof rowStyles[number];
  compact?: boolean;
}) {
  return (
    <span aria-hidden="true" data-helmet={style.key} data-compact={compact}
      className="pilot-portrait" style={{ "--pilot-color": style.color } as CSSProperties}>
      <span className="pilot-helmet">
        <span className="pilot-visor" />
      </span>
    </span>
  );
}
