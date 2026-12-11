import Link from "next/link";

export default function Home() {
  return (
    <main className="relative isolate flex min-h-dvh overflow-hidden px-6 py-16">
      <div aria-hidden="true" className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_50%_56%,#102a25_0%,#04060a_58%)]" />
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-[-48%] -z-10 h-full origin-top [transform:perspective(380px)_rotateX(49deg)] bg-[linear-gradient(#3ecf8e28_1px,transparent_1px),linear-gradient(90deg,#3ecf8e28_1px,transparent_1px)] bg-size-[64px_64px] [mask-image:linear-gradient(transparent,black_35%,transparent_85%)]" />
      <div className="m-auto flex max-w-5xl flex-col items-center text-center">
        <h1 className="font-display text-[clamp(4.25rem,13vw,11rem)] leading-[.89] uppercase">
          Last Row<br /><span className="text-supabase drop-shadow-[0_0_35px_#3ecf8e55]">Standing</span>
        </h1>
        <div className="mt-10 flex flex-wrap justify-center gap-3">
          <Link href="/play" className="border border-supabase bg-supabase px-7 py-3 font-bold text-arena hover:bg-white">Join a match</Link>
          <Link href="/play?solo=1" className="border border-supabase/50 px-7 py-3 font-bold text-supabase hover:border-supabase">Solo vs Bots</Link>
          <Link href="/host" className="border border-white/25 px-7 py-3 font-bold hover:border-supabase">Host a match</Link>
        </div>
        <Link href="/replay" className="mt-6 text-sm text-white/65 hover:text-ghost">Play a recording</Link>
      </div>
    </main>
  );
}
