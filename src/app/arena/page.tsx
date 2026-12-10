import { Suspense } from "react";
import { Projector } from "@/arena/projector";

export default function ArenaPage() {
  return (
    <Suspense fallback={<main className="grid min-h-dvh place-items-center bg-arena">Opening arena…</main>}>
      <Projector />
    </Suspense>
  );
}
