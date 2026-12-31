import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { isObjectId, normalizedTeamRole } from "@/lib/tenant-policy";
import { interactionGovernanceVisible } from "./governance";

export type CaseActor = { userId: string; teamId: string };
export type CasePage = { limit: number; cursor?: string };
type Result = { status: number; body: Record<string, unknown> };
type CaseIdentity = { id: string; case_number: string };
const result = (status: number, body: Record<string, unknown>): Result => ({ status, body });
const denied = () => result(404, { error: "Conversation unavailable" });
const invalid = () => result(400, { error: "Invalid pagination" });
const SOURCE = "appgprj_6b2fc93fc42481918abb3a08a585df4f";
const CURSOR_TTL_MS = 10 * 60 * 1000;
const CURSOR_DOMAIN = "uoc.case.timeline.cursor.v1";

async function findAuthorizedCase(tx: any, actor: CaseActor, caseId: string): Promise<CaseIdentity | null> {
  if (!isObjectId(actor.userId) || !isObjectId(actor.teamId) || !isObjectId(caseId)) return null;
  // The actor must be an active member of this exact team, not impersonating a
  // child tenant. Role, membership, terms and case assignment are read afresh.
  const user = await tx.users.findFirst({
    where: { id: actor.userId, team_id: actor.teamId, userStatus: "ACTIVE", mustChangePassword: false, termsAccepted: true },
    select: { id: true, team_role: true }
  });
  if (!user) return null;
  const role = normalizedTeamRole(user);
  if (!["OWNER", "ADMIN", "SUPER_ADMIN", "MEMBER"].includes(role)) return null;
  const team = await tx.team.findFirst({ where: { id: actor.teamId, status: "ACTIVE" }, select: { id: true } });
  if (!team) return null;
  return tx.crm_Cases.findFirst({
    where: {
      id: caseId, team_id: actor.teamId,
      ...(role === "MEMBER" ? { OR: [{ assigned_to: actor.userId }, { createdBy: actor.userId }] } : {})
    },
    select: { id: true, case_number: true }
  });
}

export async function caseInteractionAuthorized(tx: any, actor: CaseActor, caseId: string): Promise<boolean> {
  return !!await findAuthorizedCase(tx, actor, caseId);
}

type Position = { id: string; occurred_at: Date };
function cursorKey(): Buffer | null {
  const secret = process.env.JWT_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) return null;
  return createHmac("sha256", secret).update(CURSOR_DOMAIN).digest();
}

function cursorScope(actor: CaseActor, caseId: string): Buffer {
  return Buffer.from(JSON.stringify([CURSOR_DOMAIN, actor.userId, actor.teamId, caseId]), "utf8");
}

// The continuation may point at a suppressed row. Encryption keeps its opaque
// identifier and timestamp private; AEAD binds it to the caller and exact case.
function writeCursor(key: Buffer, actor: CaseActor, caseId: string, pos: Position, now: Date): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(cursorScope(actor, caseId));
  const raw = Buffer.from(JSON.stringify([pos.id, pos.occurred_at.toISOString(), now.getTime() + CURSOR_TTL_MS]), "utf8");
  const bytes = Buffer.concat([cipher.update(raw), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64url");
}

function readCursor(key: Buffer, actor: CaseActor, caseId: string, token: string, now: Date): Position | null {
  try {
    if (!/^[A-Za-z0-9_-]{40,512}$/.test(token)) return null;
    const buf = Buffer.from(token, "base64url");
    if (buf.toString("base64url") !== token) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
    decipher.setAAD(cursorScope(actor, caseId));
    decipher.setAuthTag(buf.subarray(12, 28));
    const [id, time, expiry] = JSON.parse(Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8"));
    if (!isObjectId(id) || typeof time !== "string" || !Number.isSafeInteger(expiry) || expiry <= now.getTime()) return null;
    const occurred_at = new Date(time);
    if (!Number.isFinite(occurred_at.getTime()) || occurred_at.toISOString() !== time) return null;
    return { id, occurred_at };
  } catch { return null; }
}

type Row = {
  id: string; team_id: string; case_id: string | null; agent_id: string | null; source_kind: string;
  source_record_id: string; channel: string; direction: string; occurred_at: Date;
  redacted_at?: Date | null; consent_revoked_at?: Date | null;
};

async function liveSource(tx: any, event: Row, c: CaseIdentity, actor: CaseActor): Promise<boolean> {
  // Only the signed reception receipt currently proves an explicit case link.
  // Neither email nor phone equality can establish conversation membership.
  if (event.team_id !== actor.teamId || event.case_id !== c.id ||
      event.source_kind !== "MAMEYAL_RECEPTION" || event.channel !== "WEB" || event.direction !== "INBOUND" ||
      !isObjectId(event.agent_id) || !isObjectId(event.source_record_id)) return false;
  const receipt = await tx.uocReceptionReceipt.findFirst({
    where: { id: event.source_record_id, source_id: SOURCE, team_id: actor.teamId, case_id: c.id,
      case_ref: c.case_number, agent_id: event.agent_id, approved_at: event.occurred_at },
    select: { id: true }
  });
  return !!receipt;
}

export async function readCaseInteractionTimeline(
  tx: any, actor: CaseActor, caseId: string, page: CasePage, now = new Date()
): Promise<Result> {
  const c = await findAuthorizedCase(tx, actor, caseId);
  if (!c) return denied();
  if (!Number.isSafeInteger(page.limit) || page.limit < 1 || page.limit > 50) return invalid();
  const key = cursorKey();
  if (!key) return result(503, { error: "Conversation unavailable" });
  const after = page.cursor === undefined ? null : readCursor(key, actor, caseId, page.cursor, now);
  if (page.cursor !== undefined && !after) return invalid();
  const scanLimit = page.limit * 4;
  const rows: Row[] = await tx.uocInteraction.findMany({
    where: {
      team_id: actor.teamId, case_id: c.id, source_kind: "MAMEYAL_RECEPTION",
      ...(after ? { OR: [{ occurred_at: { lt: after.occurred_at } }, { occurred_at: after.occurred_at, id: { lt: after.id } }] } : {})
    },
    select: { id: true, team_id: true, case_id: true, agent_id: true, source_kind: true, source_record_id: true,
      channel: true, direction: true, occurred_at: true, redacted_at: true, consent_revoked_at: true },
    orderBy: [{ occurred_at: "desc" }, { id: "desc" }],
    take: scanLimit + 1
  });
  const items: Array<{ id: string; channel: string; direction: string; source_kind: string; occurred_at: string }> = [];
  let scanned = 0;
  for (const row of rows.slice(0, scanLimit)) {
    scanned++;
    if (!interactionGovernanceVisible(row, now) || !await liveSource(tx, row, c, actor)) continue;
    items.push({ id: row.id, channel: row.channel, direction: row.direction,
      source_kind: row.source_kind, occurred_at: row.occurred_at.toISOString() });
    if (items.length === page.limit) break;
  }
  // Sparse pages never promote suppressed metadata into a visible item. The
  // bounded encrypted continuation nevertheless permits progressing past them.
  const next_cursor = scanned > 0 && scanned < rows.length ? writeCursor(key, actor, caseId, rows[scanned - 1], now) : null;
  return result(200, { case_id: c.id, items, next_cursor });
}
