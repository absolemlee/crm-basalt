import {projectHandler,projectResponse,listBoards} from "@/lib/project-boundary";
export const GET=(req:Request)=>projectHandler(req,async a=>projectResponse({withLogos:[],all:(await listBoards(a,true)).map(b=>({id:b.id,name:b.title,logo_url:null,primary_color:b.brand_primary_color,icon:null,description:b.description.slice(0,100)}))}));
