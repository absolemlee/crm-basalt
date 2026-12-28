"use client";
import { useEffect, useState } from "react";
import { signOut } from "next-auth/react";
export default function ConfirmOAuthLink() {
    const [provider, setProvider] = useState<string | null>(null);
    const [message, setMessage] = useState("Checking link...");
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        fetch("/api/user/oauth-links", { cache: "no-store" }).then(async r => {
            if (!r.ok) throw new Error();
            const result = await r.json(); setProvider(result.pending);
            setMessage(result.pending ? "Confirm linking this provider to your current account." : "No pending link. Start again in account settings.");
        }).catch(() => setMessage("Sign in with your existing local account to confirm the link."));
    }, []);
    async function submit(action: string) {
        setBusy(true);
        try {
            const response = await fetch("/api/user/oauth-links", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, provider }) });
            if (!response.ok) throw new Error();
            if (action === "confirm") await signOut({ callbackUrl: "/sign-in" });
            else window.location.assign("/dashboard");
        } catch { setMessage("Link could not be completed. Please start again."); }
        finally { setBusy(false); }
    }
    return <main className="mx-auto max-w-md p-8 space-y-4">
        <h1 className="text-xl font-bold">External account link</h1>
        <p>{message}</p>{provider && <p>Provider: {provider}</p>}
        <div className="flex gap-4">
            {provider && <button disabled={busy} onClick={() => submit("confirm")}>Confirm link</button>}
            <button disabled={busy} onClick={() => submit("cancel")}>Cancel</button>
        </div>
    </main>;
}
