// ... (imports remain)
import { prismadb } from "@/lib/prisma";
import { NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import GitHubProvider from "next-auth/providers/github";
import FacebookProvider from "next-auth/providers/facebook";
import AppleProvider from "next-auth/providers/apple";
import TwitterProvider from "next-auth/providers/twitter";
import { supportedLoginProviders, providerNamespace, externalIdentityKey } from "./oauth-policy";
import { resolveOAuthUser, readLinkedOAuthUser } from "./oauth-identity";
import { issueOAuthStep, consumeOAuthStep, stepMethods } from "./oauth-step";
import { privilegedSessionAllowed, privilegedBootstrapAllowed, requiresPrivilegedMfa } from "./privileged-mfa-policy";
import { consumeRecoveryCode, recoveryCodeCount } from "./mfa-recovery";
import CredentialsProvider from "next-auth/providers/credentials";
import { comparePassword } from "@/lib/password-utils";
import { logActivityInternal } from "@/actions/audit";
import { currentSessionMatches, SESSION_MAX_AGE_SECONDS } from "@/lib/session-policy";
import { isObjectId } from "@/lib/tenant-policy";

export const authOptions: NextAuthOptions = {
  secret: process.env.JWT_SECRET,
  session: {
    strategy: "jwt",
    maxAge: SESSION_MAX_AGE_SECONDS, // Also enforced against original login time.
    updateAge: 60 * 60, // Refresh token every hour
  },

  providers: [
    CredentialsProvider({
      name: "credentials",
      credentials: {
        email: { label: "email", type: "text" },
        password: { label: "password", type: "password" },
        mfaCode: { label: "mfaCode", type: "text" }, // For TOTP
        mfaToken: { label: "mfaToken", type: "text" }, // For WebAuthn/Fallback
        recoveryCode: { label: "Recovery code", type: "text" },
      },

      async authorize(credentials) {
        // console.log(credentials, "credentials");
        if (!credentials?.email || !credentials?.password) {
          throw new Error("Email or password is missing");
        }

        // Normalize email to avoid case sensitivity issues in lookups
        const normalizedEmail =
          typeof credentials.email === "string"
            ? credentials.email.trim().toLowerCase()
            : credentials.email;

        const user = await prismadb.users.findFirst({
          where: {
            email: normalizedEmail,
          },
        });

        //clear white space from password
        const trimmedPassword = credentials.password.trim();

        if (!user) {
          throw new Error("User not found. Please register first.");
        }

        // Check if user is active
        if (user.userStatus !== "ACTIVE") {
          throw new Error("Your account is pending approval. Please contact support.");
        }

        if (!user?.password) {
          throw new Error(
            "Account has no local password. Use Forgot password to recover access."
          );
        }

        const isCorrectPassword = await comparePassword(
          trimmedPassword,
          user.password
        );

        if (!isCorrectPassword) {
          throw new Error("Password is incorrect");
        }

        // SOC2/NIST MFA Check
        const userAny = user as any;
        if (userAny.mfaEnabled) {
          const mfaCode = (credentials as any).mfaCode;
          const mfaToken = (credentials as any).mfaToken;
          const recoveryCode = (credentials as any).recoveryCode;

          // 1. Check TOTP 6-digit code (accept if user has TOTP configured, regardless of primary method)
          if (recoveryCode) {
            const version = await consumeRecoveryCode(userAny, recoveryCode);
            if (!version) throw new Error("Invalid or expired recovery code");
            userAny.session_version = version;
            await logActivityInternal(userAny.id, "MFA_RECOVERY_USED", "Security", "One-time recovery code used", userAny.team_id);
          } else if (mfaCode && userAny.mfaSecret) {
            const { consumeTotpCode } = await import("./mfa-totp");
            const isValid = await consumeTotpCode(user, mfaCode);
            if (!isValid) throw new Error("Invalid verification code");
          }
          // 2. Check Fallback / WebAuthn Token
          else if (mfaToken) {
            const { consumeMfaChallenge } = await import("./mfa-challenge");
            if (!(await consumeMfaChallenge(user.id, user.session_version, "webauthn-receipt", mfaToken))) {
              throw new Error("MFA verification expired. Please try again.");
            }
          }
          // 3. Initiate MFA Challenge — signal primary method + available methods
          else {
            const authenticatorCount = await prismadb.authenticator.count({ where: { userId: user.id } });
            const availableMethods: string[] = [];
            if (userAny.mfaSecret) availableMethods.push("TOTP");
            if (authenticatorCount > 0) availableMethods.push("WEBAUTHN");
            if (await recoveryCodeCount(user.id) > 0) availableMethods.push("RECOVERY");
            // Default to TOTP if available, else WEBAUTHN
            const primaryMethod = availableMethods.includes("TOTP") ? "TOTP" : availableMethods[0] || userAny.mfaMethod;
            throw new Error(`MFA_REQUIRED:${primaryMethod}:${availableMethods.join(",")}`);
          }
        }

        if (!userAny.mfaEnabled && (userAny.mfaSecret || await prismadb.authenticator.count({ where: { userId: user.id } }) || await recoveryCodeCount(user.id))) {
          throw new Error("MFA configuration requires recovery");
        }
        // Record successful login step (SOC2 Compliance)
        const restricted = requiresPrivilegedMfa(userAny) && (!userAny.mfaEnabled || userAny.mustChangePassword);
        await logActivityInternal(userAny.id, restricted ? "MFA_BOOTSTRAP_LOGIN" : "LOGIN_SUCCESS", "auth", restricted ? "Restricted enrollment or password reset credential" : "Verified credentials", userAny.team_id);

        return user;
      },
    }),
  ],
  events: {
    // Update lastLoginAt only on sign-in to avoid concurrent session-triggered writes
    async signIn({ user, account }: any) {
      if (account?.provider !== "credentials" || !isObjectId(user?.id)) return;
      await recordLocalLogin(user.id, requiresPrivilegedMfa(user) && (!user.mfaEnabled || user.mustChangePassword));
    },
  },
  callbacks: {
    // OAuth callbacks are enabled only by the request-scoped handler below.
    async signIn({ user, account }: any) {
      return account?.provider === "credentials" && !!isObjectId(user?.id);
    },
    async jwt({ token, user, account }: any) {
      if (user) {
        if (account?.provider !== "credentials" || !isObjectId(user.id)) throw new Error("Session identity invalid");
        const local = await prismadb.users.findUnique({ where: { id: user.id }, select: {
          id: true, email: true, userStatus: true, session_version: true,
        } });
        if (!local || local.userStatus !== "ACTIVE" || user.session_version !== local.session_version ||
          !Number.isSafeInteger(local.session_version) || local.session_version < 1) throw new Error("Session identity invalid");
        bindLocalToken(token, local, user.mfaEnabled === true, true);
      }
      return token;
    },
    async session(args: any) { return sessionFor(args, false); },
  },
};

// Use only within explicitly allowlisted enrollment/password-reset handlers.
export const bootstrapAuthOptions: NextAuthOptions = {
  ...authOptions,
  callbacks: { ...authOptions.callbacks, async session(args: any) { return sessionFor(args, true); } },
};

async function sessionFor({ token, session }: any, allowBootstrap: boolean) {
      // Bind every authenticated request to a stable database ID and exact
      // revocation version, not a mutable email or provider profile ID.
      if (!isObjectId(token?.id)) throw new Error("Session invalid");
      const user = await prismadb.users.findUnique({
        where: { id: token.id },
        include: { assigned_team: { include: { assigned_plan: true } }, authenticators: { select: { id: true } } },
      });
      if (!currentSessionMatches(token, user)) throw new Error("Session invalid");

      if (!privilegedSessionAllowed(user, token)) {
        if (allowBootstrap && privilegedBootstrapAllowed(user, token)) {
          return { user: { id: user.id, email: user.email, session_version: user.session_version, mustChangePassword: user.mustChangePassword }, expires: session.expires, uocBootstrap: true };
        }
        // Return an empty response, not a weakened authenticated principal.
        // NextAuth preserves the credential JWT for the dedicated enrollment path.
        return {};
      }
      session.user.id = user.id;
      session.user.session_version = user.session_version;
      session.user.name = user.name;
      session.user.email = user.email;
      session.user.avatar = user.avatar;
      session.user.image = user.avatar;
      session.user.isAdmin = user.is_admin;
      session.user.is_account_admin = user.is_account_admin;
      session.user.userLanguage = user.userLanguage;
      session.user.userStatus = user.userStatus;
      session.user.lastLoginAt = user.lastLoginAt;
      session.user.team_id = user.team_id;
      session.user.team_role = user.team_role;
      session.user.mustChangePassword = user.mustChangePassword;
      session.user.termsAccepted = typeof user.termsAccepted === "boolean" ? user.termsAccepted : false;
      session.user.assigned_team = user.assigned_team;
      if (user.roleId) {
        const role = await prismadb.role.findUnique({ where: { id: user.roleId } });
        if (role) {
          session.user.role = role.name;
          session.user.permissions = role.permissions;
        }
      }
      return session;
}

async function recordLocalLogin(id: string, bootstrap = false) {
  try {
    const local = await prismadb.users.findUnique({ where: { id }, select: { id: true, team_id: true, userStatus: true } });
    if (!local || local.userStatus !== "ACTIVE") return;
    await prismadb.users.update({ where: { id }, data: { lastLoginAt: new Date() } });
    await logActivityInternal(id, bootstrap ? "MFA_BOOTSTRAP_LOGIN" : "LOGIN_SUCCESS", "Auth", bootstrap ? "Restricted credential accepted" : "User logged in successfully", local.team_id);
  } catch { console.error("Login audit update failed"); }
}

function bindLocalToken(token: any, local: any, mfaVerified = false, credentialAuthenticated = false) {
  token.uocMfaVerified = mfaVerified;
  token.uocCredentialAuthenticated = credentialAuthenticated;
  token.id = local.id;
  token.sub = local.id;
  token.email = local.email;
  token.session_version = local.session_version;
  token.uocIssuedAt = Math.floor(Date.now() / 1000);
}

export async function getDynamicAuthOptions(): Promise<NextAuthOptions> {
  const options = { ...authOptions, providers: [...authOptions.providers] };
  // DB configuration remains compatible for existing providers. Disabled rows
  // override environment fallbacks; configuration errors fail closed.
  const base = new URL(process.env.NEXTAUTH_URL || "http://invalid.invalid");
  if (base.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)) return options;
  const configs = await prismadb.systemAuthConfig.findMany();
  const env: Record<string, [string | undefined, string | undefined]> = {
    google: [process.env.GOOGLE_ID, process.env.GOOGLE_SECRET],
    github: [process.env.GITHUB_ID, process.env.GITHUB_SECRET],
    facebook: [process.env.FACEBOOK_ID, process.env.FACEBOOK_SECRET],
    apple: [process.env.APPLE_ID, process.env.APPLE_SECRET],
    twitter: [process.env.TWITTER_ID, process.env.TWITTER_SECRET],
  };
  for (const id of supportedLoginProviders) {
    const row = configs.find((c: { provider: string }) => c.provider === id);
    if (row && !row.enabled) continue;
    const [clientId, clientSecret] = row ? [row.clientId, row.clientSecret] : env[id];
    if (!clientId || !clientSecret || !providerNamespace(id, clientId)) continue;
    if (id === "apple" && !process.env.NEXTAUTH_URL?.startsWith("https://")) continue;
    const credentials = { clientId, clientSecret };
    const provider = id === "google" ? GoogleProvider({ ...credentials, checks: ["pkce", "state", "nonce"] })
      : id === "github" ? GitHubProvider({ ...credentials, checks: ["state"] })
      : id === "facebook" ? FacebookProvider({ ...credentials, checks: ["state"] })
      : id === "apple" ? AppleProvider({ ...credentials, checks: ["pkce", "state", "nonce"] })
      : TwitterProvider({ ...credentials, version: "2.0", authorization: { params: { scope: "users.read tweet.read" } }, checks: ["pkce", "state"] });
    options.providers.push(provider);
  }
  // Azure legacy configuration is retained, but multi-tenant issuer validation
  // must be implemented before it can be activated.
  return options;
}

export function configuredNamespace(options: NextAuthOptions, provider: string) {
  const p: any = options.providers.find(p => p.id === provider && p.type === "oauth");
  return providerNamespace(provider, p?.options?.clientId ?? p?.clientId);
}

export function requestOAuthOptions(options: NextAuthOptions, linkToken: string | undefined, apple: boolean, stepToken: string | undefined, setStepToken: (token: string) => void): NextAuthOptions {
  let verifiedLogin: { identityKey: string; id: string; version: number } | null = null;
  let steppedLogin: { identityKey: string; id: string; version: number } | null = null;
  const lookup = (provider: string) => configuredNamespace(options, provider);
  const stepProvider = CredentialsProvider({
    id: "oauth-stepup", name: "OAuth MFA",
    credentials: { code: { label: "Authenticator code", type: "text" }, receipt: { label: "Passkey receipt", type: "text" }, recoveryCode: { label: "Recovery code", type: "text" } },
    async authorize(credentials) {
      const result = await consumeOAuthStep(stepToken, lookup, credentials?.code, credentials?.receipt, credentials?.recoveryCode);
      if (!result) return null;
      steppedLogin = { identityKey: result.identityKey, id: result.user.id, version: result.user.session_version };
      if (result.recovered) await logActivityInternal(result.user.id, "MFA_RECOVERY_USED", "Security", "One-time recovery code used after OAuth", result.user.team_id);
      setStepToken("");
      return { id: result.user.id, email: result.user.email, name: result.user.name };
    },
  });
  const original = options.callbacks!;
  const cookies = apple ? {
    ...options.cookies,
    pkceCodeVerifier: { name: "__Secure-next-auth.pkce.code_verifier", options: { httpOnly: true, sameSite: "none" as const, path: "/", secure: true, maxAge: 900 } },
    state: { name: "__Secure-next-auth.state", options: { httpOnly: true, sameSite: "none" as const, path: "/", secure: true, maxAge: 900 } },
    nonce: { name: "__Secure-next-auth.nonce", options: { httpOnly: true, sameSite: "none" as const, path: "/", secure: true, maxAge: 900 } },
  } : options.cookies;
  return { ...options, providers: [...options.providers, stepProvider], cookies, callbacks: { ...original,
    async signIn(args) {
      const account = args.account;
      if (account?.provider === "credentials") return original.signIn!(args);
      if (account?.provider === "oauth-stepup") return !!steppedLogin && args.user.id === steppedLogin.id;
      if (!account) return false;
      const namespace = configuredNamespace(options, account.provider);
      const key = externalIdentityKey(account, namespace);
      if (!key || !namespace) return false;
      if (linkToken) {
        const { stageOAuthLink } = await import("./oauth-identity");
        if (!await stageOAuthLink(linkToken, account.provider, namespace, key)) return false;
        // A string redirect ends NextAuth sign-in without replacing the local session.
        return new URL("/oauth-link/confirm", process.env.NEXTAUTH_URL).toString();
      }
      const local = await resolveOAuthUser(key);
      if (!local) {
        const pending = await issueOAuthStep(key, account.provider, namespace);
        if (!pending) return false;
        setStepToken(pending);
        return new URL("/oauth-stepup", process.env.NEXTAUTH_URL).toString();
      }
      verifiedLogin = { identityKey: key, id: local.id, version: local.session_version };
      return true;
    },
    async jwt(args) {
      if (!args.user || args.account?.provider === "credentials") return original.jwt!(args);
      if (args.account?.provider === "oauth-stepup") {
        const local = steppedLogin && await readLinkedOAuthUser(steppedLogin.identityKey);
        if (!local || local.id !== steppedLogin!.id || local.session_version !== steppedLogin!.version || !stepMethods(local).length) throw new Error("MFA session invalid");
        bindLocalToken(args.token, local, true);
        args.token.name = local.name;
        args.token.picture = local.avatar;
        return args.token;
      }
      const local = verifiedLogin && await resolveOAuthUser(verifiedLogin.identityKey);
      if (!local || local.id !== verifiedLogin!.id || local.session_version !== verifiedLogin!.version) throw new Error("Session identity invalid");
      bindLocalToken(args.token, local);
      args.token.name = local.name;
      args.token.picture = local.avatar;
      return args.token;
    },
  }, events: { ...options.events, async signIn(args) {
    if (args.account?.provider === "credentials") return options.events?.signIn?.(args);
    if (steppedLogin) await recordLocalLogin(steppedLogin.id);
    else if (verifiedLogin) await recordLocalLogin(verifiedLogin.id);
  } } };
}
