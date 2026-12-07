import { redirect } from "next/navigation";
import { Wordmark } from "@/components/ui";
import { confirmLink } from "../actions";

/**
 * Where an emailed sign-in link lands. The link is only used when the person
 * presses the button, so an email scanner that opens links cannot use it up.
 */
export default async function ConfirmPage({ searchParams }: { searchParams: Promise<{ token_hash?: string }> }) {
  const { token_hash: tokenHash } = await searchParams;
  if (!tokenHash) redirect("/login?link=bad");
  return (
    <main className="relative flex min-h-screen flex-1 flex-col items-center justify-center overflow-hidden bg-night px-4 text-center text-white">
      <div className="grid-lines pointer-events-none absolute inset-0" aria-hidden />
      <div className="relative w-full max-w-[400px]">
        <div className="flex justify-center"><Wordmark light /></div>
        <h1 className="mt-8 text-3xl font-semibold tracking-tight">Your Kaizen Waste account</h1>
        <p className="mt-3 text-white/55">Press the button to sign in and see your invoices.</p>
        <form action={confirmLink} className="mt-8">
          <input type="hidden" name="token_hash" value={tokenHash} />
          <button className="h-12 w-full rounded-full bg-white text-[15px] font-semibold text-night transition hover:bg-white/90">Sign in</button>
        </form>
      </div>
    </main>
  );
}
