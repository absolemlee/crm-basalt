import {currentProjectDocuments} from "@/lib/document-policy";
export const getDocumentsByBoardId=(id:string)=>currentProjectDocuments(id);
