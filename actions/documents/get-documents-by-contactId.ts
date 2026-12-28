import {currentRelatedDocuments} from "@/lib/document-policy";
export const getDocumentsByContactId=(id:string)=>currentRelatedDocuments("contact",id);
