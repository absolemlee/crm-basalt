"use client";
import { useEffect, useState } from "react";
import { signIn } from "next-auth/react";
import { startAuthentication } from "@simplewebauthn/browser";

export default function OAuthStepUpPage() {
    const [methods, setMethods] = useState<string[]>([]);
    const [code, setCode] = useState("");
    const [recoveryCode, setRecoveryCode] = useState("");
    const [message, setMessage] = useState("Checking verification...");
    const [busy, setBusy] = useState(false);
    const endpoint = "/api/auth/oauth-stepup";
    useEffect(() => {
        fetch(endpoint, { cache: "no-store" }).then(async r => {
            if (!r.ok) throw new Error();
            setMethods((await r.json()).methods);
            setMessage("Verify your enrolled local factor to finish signing in.");
        }).catch(() => setMessage("Verification expired. Return to sign in."));
    }, []);
    async function api(body: object) {
        const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        if (!response.ok) throw new Error("Verification failed");
        return response.json();
    }
    async function complete(method: string) {
        setBusy(true);
        try {
            let credentials: { code?: string; receipt?: string; recoveryCode?: string } = {};
            if (method === "TOTP") credentials = { code };
            else if (method === "RECOVERY") credentials = { recoveryCode };
            else {
                const options = await api({ action: "options" });
                const body = await startAuthentication({ optionsJSON: options });
                credentials = { receipt: (await api({ action: "verify", challenge: options.challenge, body })).receipt };
            }
            const result = await signIn("oauth-stepup", { ...credentials, redirect: false, callbackUrl: "/dashboard" });
            if (!result?.ok || result.error) throw new Error();
            window.location.assign(method === "RECOVERY" ? "/profile#security" : "/dashboard");
        } catch { setMessage("Verification failed or expired. Try again or return to sign in."); }
        finally { setCode(""); setRecoveryCode(""); setBusy(false); }
    }
    async function cancel() {
        try { await api({ action: "cancel" }); } finally { window.location.assign("/sign-in"); }
    }
    return <main className="mx-auto max-w-md p-8 space-y-4">
      <h1 className="text-xl font-bold">Verify your identity</h1><p>{message}</p>
      {methods.includes("TOTP") && <form onSubmit={event => { event.preventDefault(); void complete("TOTP"); }} className="space-y-2">
        <label htmlFor="oauth-code">Authenticator code</label>
        <input id="oauth-code" inputMode="numeric" autoComplete="one-time-code" value={code} maxLength={6} pattern="[0-9]{6}" required onChange={e => setCode(e.target.value)} className="border rounded p-2 w-full" />
        <button disabled={busy || !/^\d{6}$/.test(code)} type="submit">Verify code</button>
      </form>}
      {methods.includes("WEBAUTHN") && <button disabled={busy} onClick={() => complete("WEBAUTHN")}>Use passkey</button>}
      {methods.includes("RECOVERY") && <form onSubmit={event => { event.preventDefault(); void complete("RECOVERY"); }} className="space-y-2">
        <label htmlFor="oauth-recovery">One-time recovery code</label>
        <input id="oauth-recovery" autoComplete="off" type="password" value={recoveryCode} maxLength={35} required onChange={e => setRecoveryCode(e.target.value)} className="border rounded p-2 w-full" />
        <button disabled={busy || recoveryCode.length < 32} type="submit">Use recovery code</button>
      </form>}
      <div><button disabled={busy} onClick={cancel}>Cancel and return to sign in</button></div>
    </main>;
}
