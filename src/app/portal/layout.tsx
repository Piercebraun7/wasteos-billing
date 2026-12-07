import type { ReactNode } from "react";
import { Wordmark } from "@/components/ui";
import { requireCustomer } from "@/lib/auth";
import { signOut } from "../login/actions";

export const metadata = { title: "Your account · Kaizen Waste" };

export default async function PortalLayout({ children }: { children: ReactNode }) {
  const { user } = await requireCustomer();
  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <Wordmark />
          <form action={signOut} className="flex items-center gap-3">
            <span className="hidden text-sm text-mute sm:block">{user.email}</span>
            <button className="h-10 rounded-full border border-line bg-white px-4 text-sm font-medium text-ink hover:bg-slate-50">Sign out</button>
          </form>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">{children}</main>
    </div>
  );
}
