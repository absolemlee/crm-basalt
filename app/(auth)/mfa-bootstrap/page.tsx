"use client";
import { useState, useEffect } from "react";
import { signOut } from "next-auth/react";
import { startRegistration } from "@simplewebauthn/browser";

export default function MfaBootstrapPage() {
    const [required, setRequired] = useState(false);
    const [needsPassword, setNeedsPassword] = useState(false);
    const [password, setPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [code, setCode] = useState("");
    const [setup, setSetup] = useState<{ secret: string; qrCode: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState("Checking enrollment requirements...");
    useEffect(() => {
        fetch("/api/user/mfa/bootstrap", {cache:"no-store"}).then(async r => {
            if (!r.ok) throw new Error();
            const data=await r.json();
            setRequired(data.required);setNeedsPassword(data.needsPassword);
            setMessage(data.required ? (data.needsPassword ? "Change your temporary password first." : "Enroll a local MFA factor before privileged access.") : "Sign in to continue.");
        }).catch(()=>setMessage("Sign in again to continue."));
    }, []);
    async function post(path: string, body: object) {
        const r=await fetch(path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
        if (!r.ok) throw new Error("Verification failed");
        return r.json();
    }
    async function enroll(method: string) {
        setBusy(true);
        try {
            if (method === "password") {
                await post("/api/user/set-password",{currentPassword:password,newPassword});
                await signOut({callbackUrl:"/sign-in"});
            } else if (method === "totp") {
                setSetup(await post("/api/user/mfa/setup",{currentPassword:password}));
            } else if (method === "verify" && setup) {
                await post("/api/user/mfa/verify",{secret:setup.secret,code});
                setSetup(null);
                await signOut({callbackUrl:"/sign-in"});
            } else if (method === "passkey") {
                const options=await post("/api/user/mfa/webauthn/register-options",{currentPassword:password});
                const body=await startRegistration({optionsJSON:options});
                await post("/api/user/mfa/webauthn/register-verify",{body,challenge:options.challenge});
                await signOut({callbackUrl:"/sign-in"});
            }
        } catch { setMessage("Enrollment could not be completed. Verify your password or code and try again."); }
        finally { setBusy(false);setPassword("");setNewPassword("");setCode(""); }
    }
    return <main className="mx-auto max-w-md p-8 space-y-4">
      <h1 className="text-xl font-bold">Secure privileged access</h1><p>{message}</p>
      {required && !setup && <div className="space-y-3">
        <label htmlFor="bootstrap-password">Current password</label><input id="bootstrap-password" type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} className="border rounded w-full p-2"/>
        {needsPassword ? <><input aria-label="New password" type="password" autoComplete="new-password" value={newPassword} onChange={e=>setNewPassword(e.target.value)} className="border rounded w-full p-2"/>
        <button disabled={busy || !password || newPassword.length<8} onClick={()=>enroll("password")}>Change password</button></> :
        <><button className="block" disabled={busy || !password} onClick={()=>enroll("totp")}>Enroll authenticator app</button>
        <button className="block" disabled={busy || !password} onClick={()=>enroll("passkey")}>Enroll passkey</button></>}
      </div>}
      {setup && <div className="space-y-3"><p>Scan this QR code with your authenticator app.</p><img alt="Authenticator enrollment QR" src={setup.qrCode}/>
        <input aria-label="Authenticator code" value={code} maxLength={6} inputMode="numeric" autoComplete="one-time-code" onChange={e=>setCode(e.target.value)} className="border rounded w-full p-2"/>
        <button disabled={busy || !/^\d{6}$/.test(code)} onClick={()=>enroll("verify")}>Verify and sign in again</button>
      </div>}
      <button disabled={busy} onClick={()=>signOut({callbackUrl:"/sign-in"})}>Return to sign in</button>
    </main>;
}
