"use client";

import { useState, useEffect } from "react";
import { signIn, signOut } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Shield, Smartphone, Fingerprint, Loader2, CheckCircle2, AlertCircle } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";
import axios from "axios";
import { Input } from "@/components/ui/input";
import { startRegistration, startAuthentication } from "@simplewebauthn/browser";

interface MfaSettingsProps {
    user: any;
}

export function MfaSettings({ user }: MfaSettingsProps) {
    const { toast } = useToast();
    const router = useRouter();
    const [loading, setLoading] = useState(false);
    const [mfaData, setMfaData] = useState<any>(null);
    const [setupStep, setSetupStep] = useState<"idle" | "totp">("idle");
    const [totpCode, setTotpCode] = useState("");
    const [currentPassword, setCurrentPassword] = useState("");
    const [existingCode, setExistingCode] = useState("");
    const [remainingCodes, setRemainingCodes] = useState(0);
    const [shownCodes, setShownCodes] = useState<string[]>([]);
    const [recoveryEnrollment, setRecoveryEnrollment] = useState(false);
    const [isTotpActive, setIsTotpActive] = useState(false);
    const [isWebauthnActive, setIsWebauthnActive] = useState(false);

    const isMfaEnabled = isTotpActive || isWebauthnActive;

    // Fetch fresh MFA status on mount
    useEffect(() => {
        const fetchStatus = async () => {
            try {
                const res = await axios.get("/api/user/mfa/status");
                setIsTotpActive(res.data.totpConfigured ?? false);
                setIsWebauthnActive(res.data.webauthnConfigured ?? false);
                setRemainingCodes(res.data.recoveryCodeCount ?? 0);
                setRecoveryEnrollment(res.data.recoveryEnrollmentAvailable === true);
            } catch {
                setIsTotpActive(user.mfaMethod === "TOTP" && user.mfaEnabled);
                setIsWebauthnActive(user.mfaMethod === "WEBAUTHN" && user.mfaEnabled);
            }
        };
        fetchStatus();
    }, []);

    const reauthentication = async () => {
        if (!currentPassword) throw new Error("Enter your current password first.");
        if (isTotpActive && existingCode.length === 6) return { currentPassword, existingCode };
        if (isWebauthnActive) {
            const { data: options } = await axios.post("/api/auth/mfa/webauthn/auth-options", { email: user.email, password: currentPassword });
            const body = await startAuthentication({ optionsJSON: options });
            const { data: proof } = await axios.post("/api/auth/mfa/webauthn/auth-verify", { email: user.email, challenge: options.challenge, body });
            return { currentPassword, mfaToken: proof.mfaToken };
        }
        if (isTotpActive) throw new Error("Enter a fresh six-digit authenticator code.");
        return { currentPassword };
    };

    const [oauthLinks, setOAuthLinks] = useState<{ provider: string }[]>([]);
    const [oauthProviders, setOAuthProviders] = useState<string[]>([]);
    const [oauthReady, setOAuthReady] = useState(false);
    useEffect(() => {
        axios.get("/api/user/oauth-links").then(({ data }) => {
            setOAuthLinks(data.links); setOAuthProviders(data.available); setOAuthReady(true);
        }).catch(() => {});
    }, []);
    const changeOAuth = async (action: "start" | "unlink", provider: string) => {
        setLoading(true);
        try {
            await axios.post("/api/user/oauth-links", { action, provider, ...await reauthentication() });
            if (action === "start") await signIn(provider, { callbackUrl: "/oauth-link/confirm" });
            else await signOut({ callbackUrl: "/sign-in" });
        } catch (error: any) {
            toast({ title: "External account link", description: error?.response?.data?.error || error?.message || "Unable to change link.", variant: "destructive" });
        } finally { setCurrentPassword(""); setExistingCode(""); setLoading(false); }
    };
    const fetchMfaSetup = async (type: string, useRecoveryGrant = false) => {
        setLoading(true);
        try {
            if (useRecoveryGrant && !currentPassword) throw new Error("Enter your current password.");
            const proof = useRecoveryGrant ? { currentPassword, useRecoveryGrant: true } : await reauthentication();
            if (useRecoveryGrant) setRecoveryEnrollment(false);
            if (type === "totp") {
                const res = await axios.post("/api/user/mfa/setup", proof);
                setMfaData(res.data);
                setSetupStep("totp");
            } else if (type === "webauthn") {
                const res = await axios.post("/api/user/mfa/webauthn/register-options", proof);
                const options = res.data;
                const attResp = await startRegistration({ optionsJSON: options });
                await axios.post("/api/user/mfa/webauthn/register-verify", {
                    body: attResp,
                    challenge: options.challenge
                });
                toast({ title: "Success", description: "Passkey registered successfully." });
                setIsWebauthnActive(true);
                router.refresh();
            }
        } catch (error: any) {
            console.error("[MFA Setup Error]");
            toast({
                variant: "destructive",
                title: "Error",
                description: error?.response?.data?.error || error?.message || "Failed to initiate MFA setup."
            });
        } finally {
            setCurrentPassword("");
            setExistingCode("");
            setLoading(false);
        }
    };

    const changeRecoveryCodes = async (action: "generate" | "revoke") => {
        setLoading(true);
        try {
            const { data } = await axios.post("/api/user/mfa/recovery", { action, ...await reauthentication() });
            setRemainingCodes(data.codes.length);
            if (action === "generate") setShownCodes(data.codes);
            else await signOut({ callbackUrl: "/sign-in" });
        } catch (error: any) {
            toast({ title: "Recovery codes", description: error?.response?.data?.error || error?.message || "Unable to change recovery codes.", variant: "destructive" });
        } finally { setLoading(false); setCurrentPassword(""); setExistingCode(""); }
    };

    const verifyTotp = async () => {
        if (totpCode.length !== 6) return;
        setLoading(true);
        try {
            await axios.post("/api/user/mfa/verify", {
                code: totpCode,
                secret: mfaData?.secret,
            });
            toast({ title: "Verified!", description: "Authenticator app configured successfully." });
            setIsTotpActive(true);
            setSetupStep("idle");
            setTotpCode("");
            setMfaData(null);
            router.refresh();
        } catch {
            toast({
                variant: "destructive",
                title: "Invalid Code",
                description: "The verification code is incorrect. Please try again."
            });
        } finally {
            setCurrentPassword("");
            setExistingCode("");
            setLoading(false);
        }
    };

    const resetMethod = async (method: "totp" | "webauthn") => {
        setLoading(true);
        try {
            await axios.post("/api/user/mfa/disable", { method, ...await reauthentication() });
            if (method === "totp") {
                setIsTotpActive(false);
                toast({ title: "Authenticator Reset", description: "You can set it up again anytime." });
            } else {
                setIsWebauthnActive(false);
                toast({ title: "Passkey Reset", description: "You can register a new passkey anytime." });
            }
            router.refresh();
        } catch {
            toast({ variant: "destructive", title: "Error", description: "Failed to reset method." });
        } finally {
            setCurrentPassword("");
            setExistingCode("");
            setLoading(false);
        }
    };

    const disableAll = async () => {
        setLoading(true);
        try {
            await axios.post("/api/user/mfa/disable", { method: "all", ...await reauthentication() });
            toast({ title: "MFA Disabled", description: "All authentication methods have been removed." });
            setIsTotpActive(false);
            setIsWebauthnActive(false);
            router.refresh();
        } catch {
            toast({ variant: "destructive", title: "Error", description: "Failed to disable MFA." });
        } finally {
            setCurrentPassword("");
            setExistingCode("");
            setLoading(false);
        }
    };

    return (
        <Card className="border-primary/10 bg-zinc-900/40 backdrop-blur-sm overflow-hidden">
            <CardHeader className="border-b border-primary/5 bg-primary/5">
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-primary/10 rounded-lg">
                            <Shield className="h-5 w-5 text-primary" />
                        </div>
                        <div>
                            <CardTitle className="text-xl md:text-2xl font-black bg-gradient-to-r from-primary to-primary/50 bg-clip-text text-transparent italic tracking-tight uppercase leading-relaxed py-2 px-2">Multi-Factor Authentication</CardTitle>
                            <CardDescription>Secure your account with authenticator apps and passkeys.</CardDescription>
                        </div>
                    </div>
                    {isMfaEnabled ? (
                        <div className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-3 py-1 rounded-full text-xs font-semibold flex items-center gap-1">
                            <CheckCircle2 className="h-3 w-3" /> Protected
                        </div>
                    ) : (
                        <Badge variant="destructive" className="bg-red-500/10 text-red-400 border-red-500/20 px-3 py-1">
                            <AlertCircle className="h-3 w-3 mr-1" /> Unprotected
                        </Badge>
                    )}
                </div>
            </CardHeader>

            <CardContent className="pt-6 space-y-6">
                {setupStep === "idle" && <div className="space-y-2">
                    <p className="text-sm text-muted-foreground">Confirm your password and, when configured, a fresh authenticator code or passkey before changing MFA. You may be asked to sign in again after a change.</p>
                    <Input type="password" autoComplete="current-password" placeholder="Current password" value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} disabled={loading} />
                    {isTotpActive && <Input type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder={isWebauthnActive ? "Authenticator code (or leave blank for passkey)" : "Fresh authenticator code"} value={existingCode} onChange={e => setExistingCode(e.target.value.replace(/\D/g, ""))} disabled={loading} />}
                </div>}

                {recoveryEnrollment && setupStep === "idle" && <div className="space-y-2 border rounded p-3">
                    <h4 className="font-semibold">Replace a lost MFA factor</h4>
                    <p className="text-sm">Enter your current password above. Your recent recovery code grants one enrollment attempt within ten minutes. Enrolling a factor invalidates remaining recovery codes.</p>
                    <Button type="button" variant="outline" disabled={loading || !currentPassword} onClick={() => fetchMfaSetup("totp", true)}>Recover authenticator app</Button>
                    <Button type="button" variant="outline" disabled={loading || !currentPassword} onClick={() => fetchMfaSetup("webauthn", true)}>Enroll replacement passkey</Button>
                </div>}
                {setupStep === "idle" ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {/* TOTP Option */}
                        <div className={`p-4 rounded-xl border transition-colors group ${isTotpActive ? "border-emerald-500/20 bg-emerald-500/5" : "border-white/5 bg-white/5 hover:bg-white/10"}`}>
                            <div className="flex items-start justify-between mb-4">
                                <div className="p-2 bg-blue-500/10 rounded-lg group-hover:scale-110 transition-transform">
                                    <Smartphone className="h-6 w-6 text-blue-400" />
                                </div>
                                {isTotpActive ? (
                                    <div className="flex items-center gap-2">
                                        <div className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-3 py-1 rounded-full text-xs font-semibold flex items-center gap-1">
                                            <CheckCircle2 className="h-3 w-3" /> Active
                                        </div>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            className="text-amber-400 hover:text-amber-300 hover:bg-amber-500/10 text-xs h-7 px-2"
                                            onClick={() => resetMethod("totp")}
                                            disabled={loading}
                                        >
                                            Reset
                                        </Button>
                                    </div>
                                ) : (
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => fetchMfaSetup("totp")}
                                        disabled={loading}
                                    >
                                        {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Setup App"}
                                    </Button>
                                )}
                            </div>
                            <h4 className="font-bold text-lg mb-1">Authenticator App</h4>
                            <p className="text-xs text-muted-foreground leading-relaxed">
                                Use a mobile app like Google Authenticator, Authy, or Microsoft Authenticator to generate 6-digit codes.
                            </p>
                        </div>

                        {/* WebAuthn Option */}
                        <div className={`p-4 rounded-xl border transition-colors group ${isWebauthnActive ? "border-emerald-500/20 bg-emerald-500/5" : "border-white/5 bg-white/5 hover:bg-white/10"}`}>
                            <div className="flex items-start justify-between mb-4">
                                <div className="p-2 bg-emerald-500/10 rounded-lg group-hover:scale-110 transition-transform">
                                    <Fingerprint className="h-6 w-6 text-emerald-400" />
                                </div>
                                {isWebauthnActive ? (
                                    <div className="flex items-center gap-2">
                                        <div className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-3 py-1 rounded-full text-xs font-semibold flex items-center gap-1">
                                            <CheckCircle2 className="h-3 w-3" /> Active
                                        </div>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            className="text-amber-400 hover:text-amber-300 hover:bg-amber-500/10 text-xs h-7 px-2"
                                            onClick={() => resetMethod("webauthn")}
                                            disabled={loading}
                                        >
                                            Reset
                                        </Button>
                                    </div>
                                ) : (
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => fetchMfaSetup("webauthn")}
                                        disabled={loading}
                                    >
                                        {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Register"}
                                    </Button>
                                )}
                            </div>
                            <h4 className="font-bold text-lg mb-1">Biometrics / Passkey</h4>
                            <p className="text-xs text-muted-foreground leading-relaxed">
                                Use your device's fingerprint, face ID, or hardware security key for the fastest and most secure login.
                            </p>
                        </div>
                    </div>
                ) : setupStep === "totp" ? (
                    <div className="flex flex-col items-center justify-center p-6 bg-white/5 rounded-2xl border border-white/10 animate-in fade-in zoom-in duration-300">
                        <div className="mb-6 relative">
                            <div className="absolute -inset-4 bg-primary/20 blur-xl rounded-full animate-pulse"></div>
                            <img src={mfaData?.qrCode} alt="Security QR" className="relative h-48 w-48 rounded-xl border-4 border-white inline-block" />
                        </div>

                        <div className="text-center mb-6 max-w-sm">
                            <h4 className="text-lg font-bold mb-2">Scan with Authenticator</h4>
                            <p className="text-sm text-muted-foreground">
                                Scan the QR code above, then enter the 6-digit verification code generated by your app.
                            </p>
                        </div>

                        <div className="relative w-full max-w-[280px] mx-auto mb-6 h-16">
                            {/* Visual 6-Box Layout */}
                            <div className="absolute inset-0 flex justify-between pointer-events-none">
                                {[...Array(6)].map((_, i) => (
                                    <div
                                        key={i}
                                        className={`w-10 h-16 flex items-center justify-center text-3xl font-mono rounded-md border ${
                                            totpCode.length === i 
                                                ? 'border-primary ring-1 ring-primary focus:bg-white/10' 
                                                : 'border-white/20 bg-white/5'
                                        }`}
                                    >
                                        {totpCode[i] || ""}
                                    </div>
                                ))}
                            </div>
                            
                            {/* Invisible Native Input for seamless autofill, touch, and typing */}
                            <input
                                className="absolute inset-0 w-full h-full opacity-0 cursor-text z-10"
                                maxLength={6}
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                value={totpCode}
                                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
                            />
                        </div>

                        <div className="flex gap-3">
                            <Button variant="ghost" onClick={() => { setSetupStep("idle"); setMfaData(null); setTotpCode(""); }}>Cancel</Button>
                            <Button onClick={verifyTotp} disabled={totpCode.length !== 6 || loading}>
                                {loading && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                                Complete Setup
                            </Button>
                        </div>
                    </div>
                ) : null}

                {isMfaEnabled && setupStep === "idle" && (
                    <div className="mt-8 pt-6 border-t border-white/5">
                        <div className="flex items-center justify-between p-4 bg-red-500/5 rounded-xl border border-red-500/10">
                            <div>
                                <h4 className="text-sm font-bold text-red-400 uppercase tracking-widest">Danger Zone</h4>
                                <p className="text-xs text-muted-foreground mt-1">Disable all MFA methods. Your account will be significantly less secure.</p>
                            </div>
                            <Button variant="destructive" size="sm" onClick={disableAll} disabled={loading}>
                                Disable All MFA
                            </Button>
                        </div>
                    </div>
                )}
            {isMfaEnabled && setupStep === "idle" && <section className="space-y-3 border-t pt-4">
                <h3 className="font-semibold">One-time recovery codes</h3>
                <p className="text-sm text-muted-foreground">{remainingCodes} unused. Generating new codes invalidates the old set and signs out existing sessions. Store codes offline; each can be used once.</p>
                {shownCodes.length ? <div className="border rounded p-3 space-y-3">
                    <p>Save these now. They cannot be displayed again.</p>
                    <ul className="font-mono text-sm select-all">{shownCodes.map(code => <li key={code}>{code}</li>)}</ul>
                    <Button onClick={async () => { setShownCodes([]); await signOut({ callbackUrl: "/sign-in" }); }}>Saved codes; sign in again</Button>
                </div> : <div className="flex gap-2">
                    <Button type="button" variant="outline" disabled={loading} onClick={() => changeRecoveryCodes("generate")}>Generate replacement codes</Button>
                    {remainingCodes > 0 && <Button type="button" variant="outline" disabled={loading} onClick={() => changeRecoveryCodes("revoke")}>Revoke codes</Button>}
                </div>}
            </section>}
            {oauthReady && <div className="space-y-3 border-t pt-4">
                <h3 className="font-semibold">External login providers</h3>
                <p className="text-sm text-muted-foreground">Link only after verifying your current password and existing factor. Accounts with local MFA must verify an enrolled factor after provider authentication. Privileged accounts without MFA must use local credentials to enroll first.</p>
                {Array.from(new Set([...oauthProviders, ...oauthLinks.map(link => link.provider)])).map(provider => {
                    const linked = oauthLinks.some(link => link.provider === provider);
                    return <div key={provider} className="flex items-center justify-between">
                        <span>{provider}</span>
                        <Button type="button" variant="outline" disabled={loading} onClick={() => changeOAuth(linked ? "unlink" : "start", provider)}>{linked ? "Unlink" : "Link"}</Button>
                    </div>;
                })}
                {oauthProviders.length === 0 && oauthLinks.length === 0 && <p>No external login providers configured.</p>}
            </div>}
            </CardContent>
        </Card>
    );
}
