"use client";

import Script from "next/script";
import { useActionState, useCallback, useEffect, useRef, useState } from "react";
import { requestLink, signIn } from "./actions";

const field =
  "h-12 w-full rounded-xl border border-white/10 bg-white/[0.06] px-4 text-[15px] text-white placeholder:text-white/30 outline-none transition focus:border-white/40 focus:bg-white/10 focus:ring-4 focus:ring-white/10";
const label = "mb-1.5 block font-mono text-[10px] font-medium uppercase tracking-[0.18em] text-white/50";

type Turnstile = { render: (el: HTMLElement, options: Record<string, unknown>) => string; reset: (id?: string) => void };

/** When a site key is set, a Cloudflare check must pass before the form can be sent. */
export function LoginForm({ siteKey }: { siteKey: string | null }) {
  const [mode, setMode] = useState<"link" | "password">("link");
  return (
    <div>
      {mode === "link" ? <LinkForm /> : <PasswordForm siteKey={siteKey} />}
      <button type="button" onClick={() => setMode(mode === "link" ? "password" : "link")} className="mt-4 w-full text-center text-sm text-white/55 underline-offset-4 hover:text-white hover:underline">
        {mode === "link" ? "Sign in with a password instead" : "Email me a sign-in link instead"}
      </button>
    </div>
  );
}

/** No password: type your email and a one-time link is sent to it. */
function LinkForm() {
  const [state, action, pending] = useActionState(requestLink, undefined);
  if (state?.sent) {
    return (
      <p role="status" className="rounded-xl border border-white/10 bg-white/[0.06] px-4 py-3 text-[15px] leading-relaxed text-white/80">
        If that address has an account, a sign-in link is on its way. Check your inbox and click the link. It can take a minute to arrive.
      </p>
    );
  }
  return (
    <form action={action} className="space-y-4">
      <label className="block">
        <span className={label}>Email</span>
        <input name="email" type="email" autoComplete="email" required className={field} />
      </label>
      {state?.error && <p role="alert" className="rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">{state.error}</p>}
      <button type="submit" disabled={pending} className="h-12 w-full rounded-full bg-white text-[15px] font-semibold text-night transition hover:bg-white/90 active:scale-[0.99] disabled:opacity-60">
        {pending ? "Sending..." : "Email me a sign-in link"}
      </button>
    </form>
  );
}

function PasswordForm({ siteKey }: { siteKey: string | null }) {
  const [state, action, pending] = useActionState(signIn, undefined);
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const [token, setToken] = useState("");

  const draw = useCallback(() => {
    const turnstile = (window as unknown as { turnstile?: Turnstile }).turnstile;
    if (!siteKey || !turnstile || !box.current || widget.current) return;
    widget.current = turnstile.render(box.current, {
      sitekey: siteKey,
      theme: "dark",
      callback: (t: string) => setToken(t),
      "expired-callback": () => setToken(""),
      "error-callback": () => setToken(""),
    });
  }, [siteKey]);
  useEffect(draw, [draw]);
  // Each check can be used once, so a failed attempt needs a fresh one.
  useEffect(() => {
    if (!state?.error || !widget.current) return;
    (window as unknown as { turnstile?: Turnstile }).turnstile?.reset(widget.current);
    setToken("");
  }, [state]);

  return (
    <form action={action} className="space-y-4">
      {siteKey && <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" strategy="afterInteractive" onReady={draw} />}
      <label className="block">
        <span className={label}>Email</span>
        <input name="email" type="email" autoComplete="email" required className={field} />
      </label>
      <label className="block">
        <span className={label}>Password</span>
        <input name="password" type="password" autoComplete="current-password" required className={field} />
      </label>
      {siteKey && (
        <>
          <div ref={box} className="min-h-[65px]" />
          <input type="hidden" name="captcha_token" value={token} />
        </>
      )}
      {state?.error && (
        <p role="alert" className="rounded-xl border border-red-400/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">
          {state.error}
        </p>
      )}
      <button
        type="submit"
        disabled={pending || Boolean(siteKey && !token)}
        className="h-12 w-full rounded-full bg-white text-[15px] font-semibold text-night transition hover:bg-white/90 active:scale-[0.99] disabled:opacity-60"
      >
        {pending ? "Signing in..." : "Continue"}
      </button>
    </form>
  );
}
