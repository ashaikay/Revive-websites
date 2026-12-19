import {handleLeaveRequest,validDate,validId,validText,type LeaveBoundaryDependencies} from '../_shared/leaveRequestBoundary.ts';
export interface SubmitInput{target_workspace_id:string;initiating_user_id:string;target_request_id:string;target_action:'request'|'withdraw';target_leave_request_id:string|null;target_first_date:string|null;target_last_date:string|null;target_note:string|null;expected_version:number;}
export const handleSubmit=(request:Request,deps:LeaveBoundaryDependencies<SubmitInput>)=>handleLeaveRequest(request,deps,'action,expectedVersion,firstDate,lastDate,leaveRequestId,note,requestId,workspaceId',(b,userId)=>{
 const v=b.expectedVersion;if(!Number.isSafeInteger(v)||(v as number)<0||!validText(b.note))return null;
 if(b.action==='request'){if(b.leaveRequestId!==null||v!==0||!validDate(b.firstDate)||!validDate(b.lastDate)||b.lastDate<b.firstDate)return null;}
 else if(b.action==='withdraw'){if(!validId(b.leaveRequestId)||(v as number)<1||b.firstDate!==null||b.lastDate!==null||b.note!==null)return null;}
 else return null;
 return{target_workspace_id:b.workspaceId as string,initiating_user_id:userId,target_request_id:b.requestId as string,target_action:b.action,target_leave_request_id:b.leaveRequestId as string|null,target_first_date:b.firstDate as string|null,target_last_date:b.lastDate as string|null,target_note:b.note as string|null,expected_version:v as number};
});
