import {projectHandler,projectResponse,listBoards,createBoard,updateBoard} from "@/lib/project-boundary";
export const GET=(req:Request)=>projectHandler(req,async a=>projectResponse({projects:await listBoards(a,true)}));
export const POST=(req:Request)=>projectHandler(req,a=>createBoard(req,a));
export const PUT=(req:Request)=>projectHandler(req,a=>updateBoard(req,a));
