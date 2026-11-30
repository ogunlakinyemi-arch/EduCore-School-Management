import { z } from "zod";
import { createEmailProvider, ResendEmailProvider } from "./communication-providers";
import { validVapidConfiguration, vapidConfiguration, vapidConfigurationProblem } from "./web-push-configuration";
import { developmentPaymentNotificationsSuppressed } from "../lib/development-payment-notification-policy";
import {getTelegramHealth} from "./telegram-provider";
import { notificationLaunchBoundary } from "./notification-launch-boundary";
import {bulkSmsConfigurationReady} from "./bulksmsnigeria-provider";
import {smsEventAllowed} from "./sms-event-policy";
import {financialReminderChannels} from "./financial-reminder-policy";
const financialEvent=(event:string)=>event==="FINANCE"||event==="NFC_REMINDER";
export const policyEvents = ["ATTENDANCE_ENTRY","ATTENDANCE_EXIT","ATTENDANCE_ABSENCE","NFC_REMINDER","SUBSCRIPTION",
  "EMERGENCY","ATTENDANCE","ACADEMIC","ASSIGNMENT","FINANCE","PAYMENT","ANNOUNCEMENT","ACCOUNT","SYSTEM","PARTNER","SECURITY"] as const;
export const policyChannels = ["IN_APP","PUSH","SMS","EMAIL","TELEGRAM"] as const;
export type PolicyChannel = typeof policyChannels[number];
/** Preferences, not transport activation: saved permissions and consent still veto delivery. */
export const defaultOnNotificationChannels = ["IN_APP", "PUSH", "TELEGRAM"] as const;
const channel = z.enum(policyChannels);
const rule = z.object({ allowed:z.array(channel).max(5), defaults:z.array(channel).max(5) })
  .refine(r=>r.defaults.every(c=>r.allowed.includes(c)), "Defaults must be allowed channels");
export const notificationPolicySchema = z.object({
  events:z.record(z.enum(policyEvents),rule),
  schools:z.record(z.string().regex(/^[1-9]\d*$/),z.object({enabled:z.boolean(),allowed:z.array(channel).max(5)})),
});
export type NotificationChannelPolicy = z.infer<typeof notificationPolicySchema>;
type Db = {query:(sql:string,values?:unknown[])=>Promise<{rows:any[]}>};
export function defaultNotificationPolicy():NotificationChannelPolicy {
  return {events:Object.fromEntries(policyEvents.map(event=>[event,{
    allowed:["IN_APP","EMAIL","PUSH","TELEGRAM",...(smsEventAllowed(event)||financialEvent(event)?["SMS"]:[])],
    defaults:[...defaultOnNotificationChannels],
  }])),schools:{}} as NotificationChannelPolicy;
}
/** Append-only existing audit storage avoids a migration; absent policy is conservative. */
export async function loadNotificationPolicy(db:Db):Promise<NotificationChannelPolicy> {
  const r=await db.query(`SELECT metadata->'policy' AS policy FROM audit_logs WHERE module='NotificationPolicy'
    AND event_type='GLOBAL_CHANNEL_POLICY_UPDATED' AND role='PLATFORM_OWNER' AND school_id IS NULL
    AND result='SUCCESS'
    ORDER BY id DESC LIMIT 1`);
  if(!r.rows[0])return defaultNotificationPolicy();
  // Malformed stored policy fails closed rather than reverting to permissive defaults.
  return notificationPolicySchema.parse(r.rows[0].policy);
}
export function globallyAllowedChannels(policy:NotificationChannelPolicy):Set<PolicyChannel>{
  return new Set(Object.entries(policy.events).flatMap(([event,rule])=>
    (rule?.allowed??[]).filter(channel=>channel!=="SMS"||smsEventAllowed(event)||financialEvent(event))));
}
export type PolicyValidationIssue = "UNAVAILABLE_DEFAULT" | "OVERRIDE_NOT_GLOBALLY_ALLOWED";
/**
 * The only savable policy states: a channel may be Allowed while its delivery is
 * unavailable (permission never activates delivery), but it may not newly become
 * a Default; a school override may only opt into globally allowed channels.
 * Entries already saved in the current policy are retained (and removable) so a
 * changed environment never blocks saving unrelated edits.
 */
export function policyValidationIssue(next:NotificationChannelPolicy,current:NotificationChannelPolicy,
  availability:Record<PolicyChannel,boolean>):PolicyValidationIssue|null{
  for(const [event,rule] of Object.entries(next.events)){
    const previous=current.events[event as keyof typeof current.events]?.defaults??[];
    if(rule?.defaults.some(c=>!availability[c]&&!previous.includes(c)))return "UNAVAILABLE_DEFAULT";
  }
  const global=globallyAllowedChannels(next);
  for(const [id,override] of Object.entries(next.schools)){
    const previous=current.schools[id]?.allowed??[];
    if(override.allowed.some(c=>!global.has(c)&&!previous.includes(c)))return "OVERRIDE_NOT_GLOBALLY_ALLOWED";
  }
  return null;
}
export function notificationEvent(category:string,eventKey:string|null):typeof policyEvents[number] {
  const key=(eventKey??"").toUpperCase();
  if(key.includes("EMERGENCY"))return "EMERGENCY";
  if(category==="ATTENDANCE" || category==="SECURITY"){
    if(key.includes("SCHOOL_EXIT")||key.includes("SECURITY_EXIT")||key.includes(":EXIT"))return "ATTENDANCE_EXIT";
    if(key.includes("SCHOOL_ENTRY")||key.includes("SECURITY_ENTRY")||key.includes(":ENTRY"))return "ATTENDANCE_ENTRY";
    if(category==="ATTENDANCE"&&(key.includes("ABSEN")||key.includes("DISCREP")))return "ATTENDANCE_ABSENCE";
  }
  if(key.includes("NFC")||key.includes("CARD_REMINDER"))return "NFC_REMINDER";
  return policyEvents.includes(category as any)?category as typeof policyEvents[number]:"SYSTEM";
}
export function allowedNotificationChannels(policy:NotificationChannelPolicy,event:string,schoolId:number|null):PolicyChannel[]{
  const configured=policy.events[event as keyof typeof policy.events];
  if(!configured)return [];
  const school=schoolId===null?undefined:policy.schools[String(schoolId)];
  if(school?.enabled===false)return [];
  // Preserve saved policy, but never allow SMS outside the approved two events.
  return configured.allowed.filter(c=>(c!=="SMS"||smsEventAllowed(event))&&(!school||school.allowed.includes(c)));
}
/** Email/SMS inherit saved selections. Standard channels are always selected,
 * but never expand an Owner/school permission ceiling or activate a transport. */
export function effectiveNotificationChannels(
  policy: NotificationChannelPolicy, event: string, schoolId: number | null,
  schoolDefaults?: Record<string, readonly string[]>,
): PolicyChannel[] {
  const override = schoolDefaults?.[event];
  const selected = override === undefined
    ? policy.events[event as keyof typeof policy.events]?.defaults ?? []
    : Array.isArray(override) ? override : [];
  const allowed = allowedNotificationChannels(policy, event, schoolId);
  return [...new Set([...defaultOnNotificationChannels, ...selected])]
    .filter((c): c is PolicyChannel => allowed.includes(c as PolicyChannel));
}
/** Fixed financial reminders honor Owner and school selections without changing
 * the existing campaign policy or operational delivery controls. */
export function financialReminderSelectedChannels(policy:NotificationChannelPolicy,event:string,
 schoolId:number|null=null,schoolDefaults?:Record<string,readonly string[]>):PolicyChannel[]{
 const selected=schoolDefaults?.[event]
  ??policy.events[event as keyof typeof policy.events]?.defaults
  ??[];
 const school=schoolId===null?undefined:policy.schools[String(schoolId)];
 const allowed=school?.enabled===false?[]:
  (policy.events[event as keyof typeof policy.events]?.allowed??[])
   .filter(channel=>!school||school.allowed.includes(channel));
 return [...new Set([...defaultOnNotificationChannels,...selected])]
  .filter((channel):channel is PolicyChannel=>financialReminderChannels.includes(channel as typeof financialReminderChannels[number])
    &&allowed.includes(channel as PolicyChannel));
}
export function notificationChannelAvailability(env:NodeJS.ProcessEnv=process.env):Record<PolicyChannel,boolean>{
  if (!notificationLaunchBoundary(env).allowed || developmentPaymentNotificationsSuppressed(env)) {
    return { IN_APP: true, SMS: false, EMAIL: false, PUSH: false, TELEGRAM: false };
  }
  return notificationChannelConfiguration(env);
}
/** Setup/consent may be prepared without permitting a dispatcher claim. */
export function notificationChannelConfiguration(env:NodeJS.ProcessEnv=process.env):Record<PolicyChannel,boolean>{
  const emailReady=()=>{
    // Configuration is tenant-independent. Development locks and the launch
    // boundary restrict delivery availability, not whether Resend is configured.
    const selected=env.COMMUNICATION_EMAIL_PROVIDER?.trim().toLowerCase();
    if(!selected||["mock","dev","development","test"].includes(selected.toLowerCase()))return false;
    if(selected==="resend"){
      if(!env.RESEND_API_KEY||!env.EMAIL_FROM)return false;
      // Constructor validation is local only: no network, recipient or tenant.
      // Do not use the transport factory here: it correctly returns a suppressed
      // provider in locked Development, which is not missing configuration.
      try { new ResendEmailProvider({apiKey:env.RESEND_API_KEY,from:env.EMAIL_FROM});return true; }
      catch{return false;}
    }
    try { const p=createEmailProvider(env);return ["resend","http-email"].includes(p.provider); }
    catch{return false;}
  };
  return {IN_APP:true,SMS:bulkSmsConfigurationReady(env),EMAIL:emailReady(),
    PUSH:validVapidConfiguration(vapidConfiguration(env)),
    TELEGRAM:getTelegramHealth(env).ready};
}

/** Fixed, non-secret diagnostics; no provider calls and no sender/key disclosure. */
export function emailSetupDetail(env: NodeJS.ProcessEnv = process.env): string {
  const selected = env.COMMUNICATION_EMAIL_PROVIDER?.trim().toLowerCase();
  if (!selected) return "Owner setup required: confirm the saved COMMUNICATION_EMAIL_PROVIDER setting selects Resend. Do not add a duplicate setting.";
  if (["mock","dev","development","test"].includes(selected)) return "COMMUNICATION_EMAIL_PROVIDER selects a non-delivering mock/test provider.";
  if (!["resend","http"].includes(selected)) return "COMMUNICATION_EMAIL_PROVIDER must select a supported provider: resend or http.";
  if (selected === "resend") {
    if (!env.EMAIL_FROM) return "Owner setup required: confirm the saved EMAIL_FROM setting uses the approved verified sender. Do not invent or overwrite the sender.";
    if (!env.RESEND_API_KEY) return "Owner setup required: the Resend credential is unavailable to this runtime. Configure it securely, never in chat.";
  }
  if (selected === "http") {
    if (!env.COMMUNICATION_EMAIL_ENDPOINT) return "COMMUNICATION_EMAIL_ENDPOINT is missing for the selected HTTP Email provider.";
    if (!env.COMMUNICATION_EMAIL_API_KEY) return "COMMUNICATION_EMAIL_API_KEY is missing for the selected HTTP Email provider.";
  }
  if (!notificationChannelConfiguration(env).EMAIL) return selected === "resend"
    ? "EMAIL_FROM must be a valid sender on a Resend-verified domain, not a Gmail/Googlemail address. The company contact can be used as Reply-To, not as a Resend From address."
    : "COMMUNICATION_EMAIL_ENDPOINT is invalid for the selected HTTP Email provider; it must be a valid HTTPS endpoint.";
  if (developmentPaymentNotificationsSuppressed(env)) return "Email configuration passes local validation without a school tenant. Sending remains restricted by the Development notification safety lock; no delivery is claimed.";
  return "Email is configured for preference setup and school activity notifications without requiring a school tenant. Provider/domain authorization and recipient delivery are not verified by this local check.";
}

/** Owner-facing explanation only. No provider requests, DB reads or readiness mutation. */
export function notificationChannelReadiness(env: NodeJS.ProcessEnv = process.env) {
  const configured=notificationChannelConfiguration(env);
  const launch=notificationLaunchBoundary(env);
  const telegram=getTelegramHealth(env);
  const delivery=notificationChannelAvailability(env);
  const held=!env.EDUCORE_NOTIFICATION_LIVE_FROM
    ?"External delivery is held: EDUCORE_NOTIFICATION_LIVE_FROM is not set. Existing TEST history remains isolated."
    :"External delivery is held: the notification launch cutoff is invalid, in the future or before the retained TEST boundary. Existing TEST history remains isolated.";
  const pushMissing=["VAPID_PUBLIC_KEY","VAPID_PRIVATE_KEY","VAPID_SUBJECT"].filter(key=>!env[key]);
  const pushProblem=vapidConfigurationProblem(vapidConfiguration(env));
  const details:Record<PolicyChannel,string>={
    IN_APP:"In-App is available under existing user and school permissions.",
    SMS:bulkSmsConfigurationReady(env)
      ?"BulkSMSNigeria is configured for emergency, student absence and fixed Monday/Friday financial reminders. Explicit recipient opt-in and delivery safety controls still apply; sending and receipt are not verified."
      :"SMS requires COMMUNICATION_SMS_PROVIDER=bulksmsnigeria, BULKSMSNIGERIA_API_TOKEN and BULKSMSNIGERIA_SENDER_ID.",
    EMAIL:emailSetupDetail(env),
    PUSH:pushMissing.length
      ?`Push configuration is incomplete: ${pushMissing.join(", ")}.`
      :configured.PUSH
        ?"Push configuration passes local validation. A recipient still needs a supported browser, permission and an active subscription; receipt is not verified."
        :developmentPaymentNotificationsSuppressed(env)
          ?"Push sending is restricted by the Development notification safety lock."
          :`Push configuration validation failed: ${pushProblem}`,
    TELEGRAM:`Telegram runtime health: ${telegram.reason}. Bot readiness does not override the launch hold, parent consent or school permissions.`,
  };
  return Object.fromEntries(policyChannels.map(channel=>[channel,{
    configurationReady:configured[channel],
    deliveryReady:delivery[channel],
    configurationDetail:details[channel],
    deliveryHold:channel!=="IN_APP"&&channel!=="SMS"
      ?developmentPaymentNotificationsSuppressed(env)
        ?"External delivery is held by the Development notification safety lock. Configuration checks do not authorize sending."
        :!launch.allowed?held:null
      :null,
  }])) as Record<PolicyChannel,{
    configurationReady:boolean;deliveryReady:boolean;configurationDetail:string;deliveryHold:string|null;
  }>;
}
