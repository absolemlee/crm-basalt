import {currentDocumentList} from "@/lib/document-policy";
export const getUnassignedDocuments=()=>currentDocumentList({tasksIDs:{isEmpty:true}});
