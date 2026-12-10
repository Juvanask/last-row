import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { PlayClient } from "@/controller/play-client";

export const metadata: Metadata = { title: "Play | Last Row Standing" };
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#04060a",
};

export default function PlayPage() {
  return (
    <Suspense fallback={<main className="grid min-h-dvh place-items-center">Opening controller…</main>}>
      <PlayClient />
    </Suspense>
  );
}
