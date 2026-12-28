import { createHash } from "node:crypto";
/** Internal deterministic IDs converge on the same tenant-bound record across conversion paths. */
export const conversionId=(kind:string,teamId:string,source:string)=>createHash("sha256").update(JSON.stringify(["uoc-conversion-v1",kind,teamId,source])).digest("hex").slice(0,24);
