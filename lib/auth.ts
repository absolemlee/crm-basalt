// ... (imports remain)
import { prismadb } from "@/lib/prisma";
import { NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import GitHubProvider from "next-auth/providers/github";
import AzureADProvider from "next-auth/providers/azure-ad";
import CredentialsProvider from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { comparePassword } from "@/lib/password-utils";
import { newUserNotify } from "./new-user-notify";
import { logActivityInternal } from "@/actions/audit";
import { canonicalEmail, currentSessionMatches, oauthMaySignIn, SESSION_MAX_AGE_SECONDS } from "@/lib/session-policy";
import { isObjectId } from "@/lib/tenant-policy";

function getGoogleCredentials(): { clientId: string; clientSecret: string } {
  const clientId = process.env.GOOGLE_ID;
  const clientSecret = process.env.GOOGLE_SECRET;
  if (!clientId || clientId.length === 0) {
    // console.warn("Missing GOOGLE_ID");
    return { clientId: "", clientSecret: "" };
  }
  if (!clientSecret || clientSecret.length === 0) {
    // console.warn("Missing GOOGLE_SECRET");
    return { clientId: "", clientSecret: "" };
  }
  return { clientId, clientSecret };
}

export const authOptions: NextAuthOptions = {
  secret: process.env.JWT_SECRET,
  session: {
    strategy: "jwt",
    maxAge: SESSION_MAX_AGE_SECONDS, // Also enforced against original login time.
    updateAge: 60 * 60, // Refresh token every hour
  },

  providers: [
    // Static providers (Env driven) as fallback
    GoogleProvider({
      clientId: getGoogleCredentials().clientId,
      clientSecret: getGoogleCredentials().clientSecret,
    }),

    GitHubProvider({
      name: "github",
      clientId: process.env.GITHUB_ID || "",
      clientSecret: process.env.GITHUB_SECRET || "",
    }),


    AzureADProvider({
      clientId: process.env.AZURE_CLIENT_ID || "",
      clientSecret: process.env.AZURE_CLIENT_SECRET || "",
      tenantId: process.env.AZURE_TENANT_ID || "common",
    }),

    CredentialsProvider({
      name: "credentials",
      credentials: {
        email: { label: "email", type: "text" },
        password: { label: "password", type: "password" },
        mfaCode: { label: "mfaCode", type: "text" }, // For TOTP
        mfaToken: { label: "mfaToken", type: "text" }, // For WebAuthn/Fallback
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
            "Account exists but no password is set. Sign in with Google/GitHub or use 'Forgot password' to set one."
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

          // 1. Check TOTP 6-digit code (accept if user has TOTP configured, regardless of primary method)
          if (mfaCode && userAny.mfaSecret) {
            const { verifyTotpToken } = await import("./mfa-utils");
            const isValid = await verifyTotpToken(mfaCode, userAny.mfaSecret || "");
            if (!isValid) throw new Error("Invalid verification code");
          }
          // 2. Check Fallback / WebAuthn Token
          else if (mfaToken) {
            const { jwtVerify } = await import("jose");
            try {
              if (!process.env.JWT_SECRET) throw new Error("Server misconfigured");
              const secret = new TextEncoder().encode(process.env.JWT_SECRET);
              const { payload } = await jwtVerify(mfaToken, secret);
              if (payload.sub !== user.id || !payload.mfaVerified) {
                throw new Error("Invalid MFA token");
              }
            } catch (e) {
              throw new Error("MFA verification expired. Please try again.");
            }
          }
          // 3. Initiate MFA Challenge — signal primary method + available methods
          else {
            const authenticatorCount = await prismadb.authenticator.count({ where: { userId: user.id } });
            const availableMethods: string[] = [];
            if (userAny.mfaSecret) availableMethods.push("TOTP");
            if (authenticatorCount > 0) availableMethods.push("WEBAUTHN");
            // Default to TOTP if available, else WEBAUTHN
            const primaryMethod = availableMethods.includes("TOTP") ? "TOTP" : availableMethods[0] || userAny.mfaMethod;
            throw new Error(`MFA_REQUIRED:${primaryMethod}:${availableMethods.join(",")}`);
          }
        }

        // Record successful login step (SOC2 Compliance)
        await logActivityInternal(userAny.id, "LOGIN_SUCCESS", "auth", userAny.mfaEnabled ? "Step 1: Credentials" : "Full login", userAny.team_id);

        return user;
      },
    }),
  ],
  events: {
    // Update lastLoginAt only on sign-in to avoid concurrent session-triggered writes
    async signIn({ user }: any) {
      const email = canonicalEmail(user?.email);
      if (!email) return;
      try {
        const local = await prismadb.users.findUnique({ where: { email }, select: { id: true, team_id: true, userStatus: true } });
        if (!local || local.userStatus !== "ACTIVE") return;
        await prismadb.users.update({ where: { id: local.id }, data: { lastLoginAt: new Date() } });
        await logActivityInternal(local.id, "LOGIN_SUCCESS", "Auth", "User logged in successfully", local.team_id);
      } catch (_err) {
        // swallow to avoid deadlocks during concurrent sign-ins
        console.error("Error in signIn event:", _err);
      }
    },
  },
  callbacks: {
    async signIn({ user, account, profile }: any) {
      if (account?.provider === "credentials") return !!isObjectId(user?.id);
      const email = canonicalEmail(user?.email);
      if (!email || account?.type !== "oauth") return false;

      // Google provides a verified-email claim. GitHub's standard provider may
      // return an unverified address, so independently check the verified primary.
      let verified = account.provider === "google" && profile?.email_verified === true &&
        canonicalEmail(profile.email) === email;
      if (account.provider === "github" && typeof account.access_token === "string") {
        try {
          const response = await fetch("https://api.github.com/user/emails", {
            headers: { Authorization: `Bearer ${account.access_token}`, Accept: "application/vnd.github+json" },
            signal: AbortSignal.timeout(10000),
          });
          if (response.ok) {
            const addresses = await response.json();
            verified = Array.isArray(addresses) && addresses.some((address: any) =>
              address.primary === true && address.verified === true && canonicalEmail(address.email) === email);
          }
        } catch { return false; }
      }
      // Azure's mutable email claim is not a verified local identity binding.
      // Keep it fail-closed until subject-based account linking is implemented.
      if (!verified) return false;
      let local = await prismadb.users.findUnique({ where: { email } });
      if (!local) {
        if (process.env.ALLOW_OPEN_REGISTRATION !== "true") return false;
        local = await prismadb.users.create({
          data: { email, name: user.name, avatar: user.image, is_admin: false, is_account_admin: false, userStatus: "ACTIVE" },
        });
      }
      return oauthMaySignIn(local);
    },
    async jwt({ token, user, account }: any) {
      if (user) {
        const email = canonicalEmail(user.email);
        if (!email) throw new Error("Session identity missing");
        const local = await prismadb.users.findUnique({ where: { email }, select: {
          id: true, email: true, userStatus: true, session_version: true, mfaEnabled: true, mustChangePassword: true,
        } });
        if (!local || local.userStatus !== "ACTIVE" ||
          (account?.provider === "credentials" ? user.id !== local.id : !oauthMaySignIn(local)) ||
          !Number.isSafeInteger(local.session_version) || local.session_version < 1) throw new Error("Session identity invalid");
        token.id = local.id;
        token.email = local.email;
        token.session_version = local.session_version;
        token.uocIssuedAt = Math.floor(Date.now() / 1000);
      }
      // Never renew an original-issued-at or revocation version from an
      // already-issued credential. Missing historical token claims invalidate.
      return token;
    },
    async session({ token, session }: any) {
      // Bind every authenticated request to a stable database ID and exact
      // revocation version, not a mutable email or provider profile ID.
      if (!isObjectId(token?.id)) throw new Error("Session invalid");
      const user = await prismadb.users.findUnique({
        where: { id: token.id },
        include: { assigned_team: { include: { assigned_plan: true } } },
      });
      if (!currentSessionMatches(token, user)) throw new Error("Session invalid");

      session.user.id = user.id;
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
    },
  },
};


// Cache for dynamic options to avoid hitting DB on every request (1 min cache)
let cachedOptions: NextAuthOptions | null = null;
let lastCacheTime = 0;
const CACHE_TTL = 60 * 1000;

export async function getDynamicAuthOptions(): Promise<NextAuthOptions> {
  const now = Date.now();
  if (cachedOptions && (now - lastCacheTime < CACHE_TTL)) {
    return cachedOptions;
  }

  // Start with base options (env vars)
  // We clone providers to avoid mutating the exported static object indefinitely if we push/pop
  const newOptions = { ...authOptions, providers: [...authOptions.providers] };

  try {
    const dbConfigs = await prismadb.systemAuthConfig.findMany({
      where: { enabled: true }
    });

    // Add/Override providers from DB
    for (const config of dbConfigs) {
      if (config.provider === 'google') {
        // Find existing index or append
        const existingIndex = newOptions.providers.findIndex(p => p.id === 'google');
        const provider = GoogleProvider({
          clientId: config.clientId,
          clientSecret: config.clientSecret
        });
        if (existingIndex >= 0) {
          newOptions.providers[existingIndex] = provider;
        } else {
          newOptions.providers.push(provider);
        }
      } else if (config.provider === 'github') {
        const existingIndex = newOptions.providers.findIndex(p => p.id === 'github');
        const provider = GitHubProvider({
          name: "github",
          clientId: config.clientId,
          clientSecret: config.clientSecret
        });
        if (existingIndex >= 0) {
          newOptions.providers[existingIndex] = provider;
        } else {
          newOptions.providers.push(provider);
        }
      } else if (config.provider === 'azure-ad') {
        const existingIndex = newOptions.providers.findIndex(p => p.id === 'azure-ad');
        const provider = AzureADProvider({
          clientId: config.clientId,
          clientSecret: config.clientSecret,
          tenantId: config.tenantId || "common",
        });
        if (existingIndex >= 0) {
          newOptions.providers[existingIndex] = provider;
        } else {
          newOptions.providers.push(provider);
        }
      }
    }
  } catch (error) {
    console.error("Failed to fetch dynamic auth config:", error);
    // Fallback to static env vars (newOptions already has them)
  }

  cachedOptions = newOptions;
  lastCacheTime = now;
  return newOptions;
}
