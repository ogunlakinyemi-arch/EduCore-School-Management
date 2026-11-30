/** SMS is a narrowly scoped opt-in, never a general notification transport. */
import {AsyncLocalStorage} from "node:async_hooks";
import {parseFinancialReminder} from "./financial-reminder-policy";
const fieldCampaign=new AsyncLocalStorage<boolean>();
export const policyEvents = ["ATTENDANCE_ENTRY","ATTENDANCE_EXIT","ATTENDANCE_ABSENCE","NFC_REMINDER","SUBSCRIPTION",
  "EMERGENCY","ATTENDANCE","ACADEMIC","ASSIGNMENT","FINANCE","PAYMENT","ANNOUNCEMENT","ACCOUNT","SYSTEM","PARTNER","SECURITY"] as const;
const policyEventSet=new Set<string>(policyEvents);
/** Only the fresh Owner-authorized, confirmed campaign dispatcher enters this scope. */
export const withFieldSmsCampaignScope=<T>(fn:()=>Promise<T>)=>fieldCampaign.run(true,fn);
export const smsEventAllowed = (event: string) =>
  policyEventSet.has(event) || event==="FINANCIAL_WEEKLY"
    || (event==="BRO_FIELD_FOLLOWUP"&&fieldCampaign.getStore()===true);

export function smsNotificationAllowed(category: string, eventKey: string | null, studentId: unknown,
  event: string): boolean {
  const scheduled=parseFinancialReminder(eventKey);
  if(scheduled?.kind==="GUARDIAN_NFC")
    return category==="SUBSCRIPTION"&&Number(studentId)===scheduled.entity&&event==="NFC_REMINDER";
  if(scheduled)return category==="FINANCE"&&event==="FINANCE";
  if(!smsEventAllowed(event))return false;
  if(event==="ATTENDANCE_ABSENCE")
    return Number.isSafeInteger(Number(studentId))&&Number(studentId)>0;
  return true;
}
