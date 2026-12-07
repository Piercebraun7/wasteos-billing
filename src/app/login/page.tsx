import Link from "next/link";
import { redirect } from "next/navigation";
import { Wordmark } from "@/components/ui";
import { createClient, currentUser, isBillingAdmin } from "@/lib/supabase/server";
import { LoginForm } from "./login-form";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ link?: string }> }) {
  const supabase = await createClient();
  const user = await currentUser(supabase);
  if (isBillingAdmin(user)) redirect("/");
  if (user) redirect("/portal");
  const { link } = await searchParams;

  return (
    <main className="relative flex min-h-screen flex-1 flex-col overflow-hidden bg-night text-white">
      <div className="grid-lines pointer-events-none absolute inset-0" aria-hidden />
      <div
        className="pointer-events-none absolute -top-40 left-1/2 size-[720px] -translate-x-1/2 rounded-full opacity-25 blur-3xl"
        style={{ background: "radial-gradient(closest-side, #ff4b37, transparent)" }}
        aria-hidden
      />

      <header className="relative flex items-center justify-between px-6 py-6 sm:px-10">
        <Wordmark light />
        <p className="hidden font-mono text-[10px] uppercase tracking-[0.2em] text-white/40 sm:block">Restricted access</p>
      </header>

      <div className="relative flex flex-1 items-center justify-center px-4 pb-16">
        <div className="rise w-full max-w-[400px]">
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-tomato">Accounts receivable</p>
          <h1 className="mt-3 text-4xl font-extrabold tracking-tight sm:text-5xl">Sign in.</h1>
          <p className="mt-3 text-[15px] leading-relaxed text-white/55">Billing, statements, and balances for Kaizen Waste.</p>
          {link === "bad" && (
            <p role="alert" className="mt-6 rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">
              That sign-in link has expired or was already used. Ask for a fresh one below.
            </p>
          )}
          <div className="mt-8 rounded-3xl border border-white/10 bg-white/[0.04] p-6 shadow-2xl shadow-black/40 backdrop-blur-xl">
            <LoginForm siteKey={process.env.TURNSTILE_SITE_KEY?.trim() || null} />
          </div>
        </div>
      </div>

      <footer className="relative flex items-center justify-between px-6 py-6 font-mono text-[10px] uppercase tracking-[0.2em] text-white/35 sm:px-10">
        <span>Kaizen Waste, LLC</span>
        <span className="flex gap-4">
          <Link href="/legal/terms" className="hover:text-white">License agreement</Link>
          <Link href="/legal/privacy" className="hover:text-white">Privacy policy</Link>
        </span>
      </footer>
    </main>
  );
}
