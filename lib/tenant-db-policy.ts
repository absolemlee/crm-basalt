import { isObjectId } from "@/lib/tenant-policy";

/** Reviewed direct-team ownership fields in the primary/CRM schemas.
 *  Other tenant-bearing and relation-only models remain in the review inventory.
 */
export const TENANT_MODEL_RELATIONS: Record<string, string> = {
  ApprovalProcess: "assigned_team",
  ApprovalRequest: "assigned_team",
  Boards: "assigned_team",
  CustomModelRequest: "",
  CustomObjectDefinition: "assigned_team",
  CustomRecord: "assigned_team",
  CustomRole: "team",
  Documents: "assigned_team",
  Form: "",
  FormSubmission: "",
  Invoices: "assigned_team",
  KnowledgeArticle: "assigned_team",
  KnowledgeCategory: "assigned_team",
  NavigationConfig: "assigned_team",
  Notification: "team",
  PageLayout: "assigned_team",
  RolePermission: "assigned_team",
  RoutingConfig: "team",
  SLA_Policy: "assigned_team",
  Tasks: "assigned_team",
  TeamAiConfig: "assigned_team",
  TeamCaptchaConfig: "assigned_team",
  TeamEmailConfig: "assigned_team",
  TeamSmsConfig: "assigned_team",
  ValidationRule: "assigned_team",
  UocInteraction: "",
  UocReceptionBinding: "",
  UocReceptionReceipt: "",
  crm_Accounts: "assigned_team",
  crm_Accounts_Tasks: "assigned_team",
  crm_Agentic_Actions: "",
  crm_Cases: "assigned_team",
  crm_Contacts: "assigned_team",
  crm_Contracts: "assigned_team",
  crm_CustomWidget: "team",
  crm_Document_Chunks: "",
  crm_Entitlement: "",
  crm_Lead_Pools: "assigned_team",
  crm_Leads: "assigned_team",
  crm_Message_Portal: "assigned_team",
  crm_Opportunities: "assigned_team",
  crm_Outreach_Campaigns: "assigned_team",
  crm_Products: "team",
  crm_Quotes: "team",
  crm_Workflow: "assigned_team",
};

const FILTERED = new Set(["findMany","findFirst","findFirstOrThrow","findUnique","findUniqueOrThrow",
  "count","aggregate","groupBy","update","updateMany","delete","deleteMany","upsert"]);
const WRITES = new Set(["update","updateMany","upsert"]);
const RAW = new Set(["findRaw","aggregateRaw"]);
export class TenantBoundaryError extends Error {
  constructor(message = "Tenant database scope denied") { super(message); this.name = "TenantBoundaryError"; }
}
export const isTenantModel = (model: string) => Object.prototype.hasOwnProperty.call(TENANT_MODEL_RELATIONS, model);

function ownerData(data: any, teamId: string, relation: string, creating: boolean, bulk = false): any {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new TenantBoundaryError("Invalid tenant write");
  const copy = { ...data };
  const scalar = copy.team_id;
  const nested = relation ? copy[relation] : undefined;
  if (scalar !== undefined) {
    const value = scalar && typeof scalar === "object" && !Array.isArray(scalar) && Object.keys(scalar).length === 1 ? scalar.set : scalar;
    if (value !== teamId) throw new TenantBoundaryError("Tenant ownership cannot be reassigned");
  }
  if (nested !== undefined) {
    if (bulk || !nested || typeof nested !== "object" || Object.keys(nested).length !== 1 ||
      !nested.connect || Object.keys(nested.connect).length !== 1 || nested.connect.id !== teamId) {
      throw new TenantBoundaryError("Tenant relation must connect to the active tenant");
    }
  }
  // Missing ownership on reviewed root creates must not make orphan records.
  if (creating && scalar === undefined && nested === undefined) copy.team_id = teamId;
  return copy;
}

/** Intersect tenant scope while retaining the unique field outside boolean operators. */
export function applyTenantScope(model: string, operation: string, args: any, teamId: string): any {
  if (!isTenantModel(model)) return args;
  if (!isObjectId(teamId)) throw new TenantBoundaryError("Missing active tenant");
  if (RAW.has(operation)) throw new TenantBoundaryError("Raw tenant query is not authorized");
  const scoped = { ...(args || {}) };
  const relation = TENANT_MODEL_RELATIONS[model];
  if (FILTERED.has(operation)) {
    const where = { ...(scoped.where || {}) };
    const prior = where.AND === undefined ? [] : Array.isArray(where.AND) ? where.AND : [where.AND];
    scoped.where = { ...where, AND: [...prior, { team_id: teamId }] };
  }
  if (operation === "create") scoped.data = ownerData(scoped.data, teamId, relation, true);
  if (operation === "createMany") {
    scoped.data = Array.isArray(scoped.data)
      ? scoped.data.map((item: any) => ownerData(item, teamId, relation, true, true))
      : ownerData(scoped.data, teamId, relation, true, true);
  }
  if (WRITES.has(operation)) {
    if (operation === "upsert") {
      scoped.create = ownerData(scoped.create, teamId, relation, true);
      scoped.update = ownerData(scoped.update, teamId, relation, false);
    } else scoped.data = ownerData(scoped.data, teamId, relation, false);
  }
  return scoped;
}
