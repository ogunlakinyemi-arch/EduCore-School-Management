import {describe,it,expect,vi} from "vitest";
import {defaultNotificationPolicy,allowedNotificationChannels,notificationEvent,notificationChannelAvailability,
  loadNotificationPolicy,notificationPolicySchema,effectiveNotificationChannels,financialReminderSelectedChannels,policyEvents,
  policyValidationIssue} from "./notification-channel-policy";
import {queueCommunicationNotification} from "./communication-service";
function fixture(options:{policy?:unknown;choices?:Record<string,string[]>;consent?:boolean}={}){
  const deliveries:string[]=[];
  const db={query:vi.fn(async(sql:string,values?:unknown[])=>{
    if(sql.includes("FROM audit_logs"))return {rows:options.policy?[{policy:options.policy}]:[]};
    if(sql.includes("communication_defaults"))return {rows:[{defaults:options.choices??{}}]};
    if(sql.includes("FROM app_users u"))return {rows:[{id:17,isParent:false}]};
    if(sql.includes("INSERT INTO communication_notifications"))return {rows:[{id:51}]};
    if(sql.includes("FROM communication_preferences"))return {rows:[{channel:"SMS",enabled:options.consent!==false}]};
    if(sql.includes("INSERT INTO communication_deliveries"))deliveries.push(values?.[1] as string??"IN_APP");
    return {rows:[]};
  })};
  return {db:db as any,deliveries};
}
async function queue(f:ReturnType<typeof fixture>,category="FINANCE",eventKey="invoice:1"){
  await queueCommunicationNotification(f.db,{recipientUserId:17,schoolId:9,category:category as any,eventKey,
    subject:"Fictional fixture",body:"No real recipient or provider",link:null,channels:["IN_APP","SMS"],useSchoolDefaults:false});
}
describe("Owner notification channel governance",()=>{
  it.each(policyEvents)("allows Owner-controlled SMS selection for %s without selecting it by default",event=>{
    const policy=defaultNotificationPolicy();
    expect(allowedNotificationChannels(policy,event,9)).toContain("SMS");
    expect(policy.events[event]!.defaults).not.toContain("SMS");
  });
  it("maps gate entry/exit, absence, card/subscription and emergency events separately",()=>{
    expect(notificationEvent("SECURITY","PARENT_EVENT:SECURITY_ENTRY:1")).toBe("ATTENDANCE_ENTRY");
    expect(notificationEvent("SECURITY","PARENT_EVENT:SECURITY_EXIT:1")).toBe("ATTENDANCE_EXIT");
    expect(notificationEvent("ATTENDANCE","attendance:1:ABSENT")).toBe("ATTENDANCE_ABSENCE");
    expect(notificationEvent("FINANCE","NFC_CARD_REMINDER:1")).toBe("NFC_REMINDER");
    expect(notificationEvent("SUBSCRIPTION","subscription:1")).toBe("SUBSCRIPTION");
    expect(notificationEvent("ANNOUNCEMENT","campaign:1:EMERGENCY")).toBe("EMERGENCY");
  });
  it("lets the Owner remove SMS permission and prevents a school from expanding it",()=>{
    const p=defaultNotificationPolicy();
    p.events.FINANCE!.allowed=p.events.FINANCE!.allowed.filter(channel=>channel!=="SMS");
    expect(allowedNotificationChannels(p,"FINANCE",9)).not.toContain("SMS");
    p.schools["9"]={enabled:true,allowed:["IN_APP"]};
    expect(allowedNotificationChannels(p,"FINANCE",9)).not.toContain("SMS");
    expect(allowedNotificationChannels(p,"FINANCE",10)).not.toContain("SMS");
    p.schools["9"].enabled=false;expect(allowedNotificationChannels(p,"FINANCE",9)).toEqual([]);
  });
  it("queues an Owner-selected, explicitly consented SMS event",async()=>{
    const policy=defaultNotificationPolicy();policy.events.FINANCE!.defaults.push("SMS");
    const f=fixture({policy});await queue(f);
    expect(f.deliveries).toContain("SMS");
  });
  it("queues Attendance Entry only when selected by Owner and explicitly consented",async()=>{
    const policy=defaultNotificationPolicy();policy.events.ATTENDANCE_ENTRY!.defaults.push("SMS");
    const selected=fixture({policy,consent:true});
    await queue(selected,"SECURITY","attendance:1:SCHOOL_ENTRY");
    expect(selected.deliveries).toContain("SMS");
    const notSelected=defaultNotificationPolicy(),blocked=fixture({policy:notSelected,consent:true});
    await queue(blocked,"SECURITY","attendance:1:SCHOOL_ENTRY");
    expect(blocked.deliveries).not.toContain("SMS");
    const noConsent=fixture({policy,consent:false});
    await queue(noConsent,"SECURITY","attendance:1:SCHOOL_ENTRY");
    expect(noConsent.deliveries).not.toContain("SMS");
  });
  it("unknown or corrupt persisted policy fails closed",async()=>{
    expect(notificationPolicySchema.safeParse({events:{UNKNOWN:{allowed:["SMS"],defaults:[]}},schools:{}}).success).toBe(false);
    await expect(loadNotificationPolicy(fixture({policy:{bad:"policy"}}).db)).rejects.toThrow();
    expect(allowedNotificationChannels(defaultNotificationPolicy(),"unknown",9)).toEqual([]);
  });
  it("reloads independently saved Email and SMS selections without changing other events",async()=>{
    const saved=defaultNotificationPolicy();
    saved.events.FINANCE!.defaults.push("EMAIL","SMS");
    saved.events.ACCOUNT!.defaults.push("EMAIL");
    const loaded=await loadNotificationPolicy(fixture({policy:saved}).db);
    expect(loaded.events.FINANCE!.defaults).toContain("EMAIL");
    expect(loaded.events.FINANCE!.defaults).toContain("SMS");
    expect(loaded.events.ACCOUNT!.defaults).toContain("EMAIL");
    expect(loaded.events.ACCOUNT!.defaults).not.toContain("SMS");
    expect(loaded.events.PAYMENT!.defaults).toEqual(["IN_APP","PUSH","TELEGRAM"]);
  });
  it("rejects defaults outside Owner allowed channels",()=>{
    const p=defaultNotificationPolicy();p.events.FINANCE!.allowed=["IN_APP"];p.events.FINANCE!.defaults=["SMS"];
    expect(notificationPolicySchema.safeParse(p).success).toBe(false);
  });
  it("unconfigured/simulated providers and Telegram are unavailable, not delivered",()=>{
    expect(notificationChannelAvailability({})).toEqual({IN_APP:true,SMS:false,EMAIL:false,PUSH:false,TELEGRAM:false});
    expect(notificationChannelAvailability({COMMUNICATION_SMS_PROVIDER:"mock",COMMUNICATION_EMAIL_PROVIDER:"mock"}).SMS).toBe(false);
  });
  it("saves Email/SMS preferences while unavailable without making either transport ready",()=>{
    const current=defaultNotificationPolicy(),next=defaultNotificationPolicy();
    next.events.ATTENDANCE_ENTRY!.defaults.push("EMAIL","SMS");
    const unavailable={IN_APP:true,EMAIL:false,SMS:false,PUSH:false,TELEGRAM:false};
    expect(policyValidationIssue(next,current,unavailable)).toBeNull();
    expect(allowedNotificationChannels(next,"ATTENDANCE_ENTRY",1)).toEqual(["IN_APP","EMAIL","PUSH","TELEGRAM","SMS"]);
    expect(notificationChannelAvailability({COMMUNICATION_EMAIL_PROVIDER:"mock",COMMUNICATION_SMS_PROVIDER:"mock"}))
      .toMatchObject({EMAIL:false,SMS:false});
  });
  it("Development send locks keep even configured channels unavailable",()=>{
    const result=notificationChannelAvailability({NODE_ENV:"development",EDUCORE_DEVELOPMENT_WORKERS_PAUSED:"true",
      COMMUNICATION_SMS_PROVIDER:"termii",VAPID_PUBLIC_KEY:"fictional",VAPID_PRIVATE_KEY:"fictional",VAPID_SUBJECT:"mailto:fixture@example.invalid"});
    expect(result).toEqual({IN_APP:true,SMS:false,EMAIL:false,PUSH:false,TELEGRAM:false});
  });
  it("permits Email and SMS separately for every existing event without selecting either by default",()=>{
    for(const [event,rule] of Object.entries(defaultNotificationPolicy().events)){
      expect(rule?.allowed).toEqual(["IN_APP","EMAIL","PUSH","TELEGRAM","SMS"]);
      expect(rule?.defaults).toEqual(["IN_APP","PUSH","TELEGRAM"]);
    }
  });
  it.each(policyEvents)("standard channels remain selected for %s despite old empty selections",event=>{
    const p=defaultNotificationPolicy();
    p.events[event]!.defaults=[];
    expect(effectiveNotificationChannels(p,event,9,{[event]:[]})).toEqual(["IN_APP","PUSH","TELEGRAM"]);
  });
  it("does not expand saved Owner or school permission ceilings",()=>{
    const p=defaultNotificationPolicy();
    p.events.ACADEMIC!.allowed=["IN_APP","EMAIL"];
    expect(effectiveNotificationChannels(p,"ACADEMIC",9)).toEqual(["IN_APP"]);
    p.schools["9"]={enabled:true,allowed:["EMAIL"]};
    expect(effectiveNotificationChannels(p,"ACADEMIC",9)).toEqual([]);
    p.schools["9"].enabled=false;
    expect(effectiveNotificationChannels(p,"ACADEMIC",9)).toEqual([]);
  });
  it("keeps Email and SMS selections separate and respects school reminder selections",()=>{
    const p=defaultNotificationPolicy();
    p.events.ACADEMIC!.defaults.push("EMAIL");
    expect(effectiveNotificationChannels(p,"ACADEMIC",9)).toContain("EMAIL");
    expect(effectiveNotificationChannels(p,"ACADEMIC",9,{ACADEMIC:[]})).not.toContain("EMAIL");
    expect(financialReminderSelectedChannels(p,"NFC_REMINDER")).toEqual(["IN_APP","PUSH","TELEGRAM"]);
    p.events.NFC_REMINDER!.defaults.push("EMAIL","SMS");
    expect(financialReminderSelectedChannels(p,"NFC_REMINDER",9)).toEqual(["IN_APP","PUSH","TELEGRAM","EMAIL","SMS"]);
    expect(financialReminderSelectedChannels(p,"NFC_REMINDER",9,{NFC_REMINDER:["EMAIL"]}))
      .toEqual(["IN_APP","PUSH","TELEGRAM","EMAIL"]);
    p.schools["9"]={enabled:false,allowed:[]};
    expect(financialReminderSelectedChannels(p,"NFC_REMINDER",9)).toEqual([]);
    p.events.NFC_REMINDER!.allowed=["IN_APP"];
    delete p.schools["9"];
    expect(financialReminderSelectedChannels(p,"NFC_REMINDER",9)).toEqual(["IN_APP"]);
  });
});
