import { isTenantManager } from "./tenant-policy";

export function hasEnrolledMfa(user: any): boolean {
    return user?.mfaEnabled === true && (!!user.mfaSecret || (Array.isArray(user.authenticators) && user.authenticators.length > 0));
}
export function requiresPrivilegedMfa(user: any): boolean {
    // Legacy endpoints may still interpret administrative flags separately.
    return isTenantManager(user) || user?.is_admin === true || user?.is_account_admin === true;
}
export function privilegedSessionAllowed(user: any, token: any): boolean {
    return !requiresPrivilegedMfa(user) || (!user.mustChangePassword && hasEnrolledMfa(user) && token?.uocMfaVerified === true);
}
/** Only a local credential login can bootstrap a privileged legacy account.
 * Existing enrolled factors never become bypassable through bootstrap. */
export function privilegedBootstrapAllowed(user: any, token: any): boolean {
    return requiresPrivilegedMfa(user) && token?.uocCredentialAuthenticated === true &&
        (user.mustChangePassword ? (!hasEnrolledMfa(user) || token.uocMfaVerified === true)
            : !user.mfaEnabled && !user.mfaSecret && Array.isArray(user.authenticators) && user.authenticators.length === 0);
}
