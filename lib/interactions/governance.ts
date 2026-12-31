/** A projection guard, not proof of source authorization or consent.
 * Always intersect it with current case and source access.
 */
export type GovernedInteractionTime = {
  occurred_at: Date;
  redacted_at?: Date | null;
  consent_revoked_at?: Date | null;
};
const DAY_MS = 86400000;

export function interactionRetentionDays(raw = process.env.UOC_INTERACTION_RETENTION_DAYS): number | null {
  // Explicit policy only; never infer an unlimited retention period.
  if (typeof raw !== "string" || !/^[1-9][0-9]{0,2}$/.test(raw)) return null;
  const days = Number(raw);
  return days <= 365 ? days : null;
}

export function interactionGovernanceVisible(
  row: GovernedInteractionTime,
  now: Date,
  rawDays = process.env.UOC_INTERACTION_RETENTION_DAYS,
): boolean {
  const days = interactionRetentionDays(rawDays);
  if (days === null || !(now instanceof Date) || !(row?.occurred_at instanceof Date)) return false;
  if (row.redacted_at != null || row.consent_revoked_at != null) return false;
  const nowMs = now.getTime(), eventMs = row.occurred_at.getTime();
  return Number.isFinite(nowMs) && Number.isFinite(eventMs)
    && eventMs <= nowMs && nowMs - eventMs < days * DAY_MS;
}
