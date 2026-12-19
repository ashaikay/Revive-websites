import {handleLeaveRequest,validId,validText,type LeaveBoundaryDependencies} from '../_shared/leaveRequestBoundary.ts';
export interface DecideInput{target_workspace_id:string;initiating_user_id:string;target_request_id:string;target_leave_request_id:string;target_decision:'approve'|'decline';target_decline_reason:string|null;expected_version:number;}
export const handleDecide=(request:Request,deps:LeaveBoundaryDependencies<DecideInput>)=>handleLeaveRequest(request,deps,'decision,declineReason,expectedVersion,leaveRequestId,requestId,workspaceId',(b,userId)=>{
 const v=b.expectedVersion;if(!validId(b.leaveRequestId)||!Number.isSafeInteger(v)||(v as number)<1||!validText(b.declineReason))return null;
 if(b.decision==='approve'?b.declineReason!==null:b.decision==='decline'?b.declineReason===null:true)return null;
 return{target_workspace_id:b.workspaceId as string,initiating_user_id:userId,target_request_id:b.requestId as string,target_leave_request_id:b.leaveRequestId,target_decision:b.decision,target_decline_reason:b.declineReason as string|null,expected_version:v as number};
});
