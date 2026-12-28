import {currentRelatedDocuments} from "@/lib/document-policy";
export const getDocumentsByAccountId=(id:string)=>currentRelatedDocuments("account",id);
