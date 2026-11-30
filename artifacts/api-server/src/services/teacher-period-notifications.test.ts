import {afterEach,beforeEach,expect,it,vi} from "vitest";
import type {CommunicationDispatchPool,CommunicationQueryClient} from "./communication-service";

const state=vi.hoisted(()=>({
 periods:[] as any[],matchingPeriod:true,alreadyQueued:false,queued:[] as any[],
}));
vi.mock("./communication-service",()=>({
 queueCommunicationNotification:vi.fn(async(_db:any,input:any)=>{
  state.queued.push(input);return 501;
 }),
}));

import {defaultAttendanceSchedule} from "./attendance-schedule";
import {queueCommunicationNotification} from "./communication-service";
import {periodNotices,queueTeacherPeriodNotifications,teacherPeriodStillCurrent,teacherPeriodsSql} from "./teacher-period-notifications";

const start=new Date("2026-11-09T06:55:00Z");
const period={
 id:60,schoolId:1,userId:100,classId:20,date:"2026-11-09",subject:"Maths",className:"Year 1",section:"",
 startTime:"08:00:00",endTime:"08:45:00",startAt:"2026-11-09T07:00:00.000Z",endAt:"2026-11-09T07:45:00.000Z",
};
beforeEach(()=>{
 vi.clearAllMocks();
 state.periods=[period];state.matchingPeriod=true;state.alreadyQueued=false;state.queued=[];
 vi.stubEnv("NODE_ENV","development");vi.stubEnv("REPLIT_DEPLOYMENT","");
 vi.stubEnv("EDUCORE_DEVELOPMENT_PAYMENT_TEST_NOTIFICATIONS_DISABLED","false");
 vi.stubEnv("EDUCORE_DEVELOPMENT_WORKERS_PAUSED","false");
});
afterEach(()=>vi.unstubAllEnvs());

function mockPool(){
 const query=vi.fn(async(sql:string)=>{
  if(sql.includes("module='OwnerNotificationDelivery'"))return {rows:[{
   id:7,metadata:{controls:{paused:false,smsEnabled:false,pushEnabled:false,telegramEnabled:false,pushParentIds:[]},
    activatedAt:"2026-11-09T00:00:00.000Z"},
  }]};
  if(sql.includes("module='Attendance'"))return {rows:[{
   metadata:{schedule:defaultAttendanceSchedule,revision:1},effectiveAt:"2026-11-01T00:00:00.000Z",
  }]};
  if(sql.includes("pg_try_advisory_xact_lock"))return {rows:[{locked:true}]};
  if(sql===teacherPeriodsSql)return {rows:state.matchingPeriod?state.periods:[]};
  if(sql.includes("FROM academic_timetable_entries WHERE status='ACTIVE'"))return {rows:[{id:1}]};
  if(sql.includes("FROM communication_notifications")&&sql.includes("event_key=$3"))
   return {rows:state.alreadyQueued?[{id:501}]:[]};
  return {rows:[]};
 });
 const client={query,release:vi.fn()} as unknown as CommunicationQueryClient & {release:()=>void};
 const pool={query,connect:vi.fn(async()=>client)} as unknown as CommunicationDispatchPool;
 return {pool,query,client};
}

it("builds the five-minute and elapsed reminders from assigned timetable periods with Email",()=>{
 const before=periodNotices(period,"Africa/Lagos",start)[0];
 const ended=periodNotices(period,"Africa/Lagos",new Date("2026-11-09T07:45:00Z"))[0];
 expect(before).toMatchObject({
  recipientUserId:100,schoolId:1,subjectClassId:20,eventKey:"TEACHER_PERIOD:60:2026-11-09:BEFORE",
  channels:["IN_APP","PUSH","TELEGRAM","EMAIL"],
 });
 expect(before.body).toContain("08:00–08:45 Africa/Lagos");
 expect(ended.eventKey).toBe("TEACHER_PERIOD:60:2026-11-09:END");
 expect(teacherPeriodsSql).toContain("te.status='ACTIVE'");
 expect(teacherPeriodsSql).toContain("a.status='ACTIVE'");
 expect(teacherPeriodsSql).toContain("a.assignment_type='CLASS_TEACHER'");
});

it("queues each period once and keeps the source timetable/assignment checks",async()=>{
 const {pool,query}=mockPool();
 await queueTeacherPeriodNotifications(pool,start);
 expect(queueCommunicationNotification).toHaveBeenCalledOnce();
 expect(state.queued[0].channels).toContain("EMAIL");
 expect(query.mock.calls.some(([sql])=>String(sql).includes("pg_try_advisory_xact_lock"))).toBe(true);
 state.alreadyQueued=true;
 await queueTeacherPeriodNotifications(pool,start);
 expect(queueCommunicationNotification).toHaveBeenCalledOnce();
});

it("invalidates stale notices after timetable, assignment, cancellation or rescheduling changes",async()=>{
 const {pool,query}=mockPool();
 const record=periodNotices(period,"Africa/Lagos",start)[0];
 expect(await teacherPeriodStillCurrent(pool,record,start)).toBe(true);
 state.matchingPeriod=false;
 expect(await teacherPeriodStillCurrent(pool,record,start)).toBe(false);
 state.matchingPeriod=true;
 state.periods=[{...period,startTime:"08:10:00"}];
 expect(await teacherPeriodStillCurrent(pool,record,start)).toBe(false);
 expect(query.mock.calls.some(([sql])=>String(sql).includes("teacher_class_assignments"))).toBe(true);
});
