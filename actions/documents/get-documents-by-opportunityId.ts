import {currentRelatedDocuments} from "@/lib/document-policy";
export const getDocumentsByOpportunityId=(id:string)=>currentRelatedDocuments("opportunity",id);
