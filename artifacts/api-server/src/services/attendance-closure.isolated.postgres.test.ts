import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { beforeAll, afterAll, beforeEach, describe, it, expect, vi } from "vitest";
import { DatabasePool, type DatabasePoolClient } from "@workspace/db/driver";

// Transport capability, like sending, is synthetic here. The real SMS readiness
// gate correctly refuses an unconfigured provider even when send() is injected.
// This changes no environment credential or application delivery control.
vi.mock("./notification-channel-policy", async original => ({
  ...await original<typeof import("./notification-channel-policy")>(),
  notificationChannelAvailability: () => ({ IN_APP: true, SMS: true, EMAIL: true, PUSH: false, TELEGRAM: false }),
}));
// Every application query is forwarded unchanged to the independently verified
// disposable PostgreSQL pool. No database result or query is mocked.
const target = vi.hoisted(() => ({ pg: null as any }));
vi.mock("@workspace/db", () => ({ pool: {
  query: (...args: any[]) => {
    if (!target.pg) throw new Error("Isolated PostgreSQL target is not verified");
    return target.pg.query(...args);
  },
  connect: () => {
    if (!target.pg) throw new Error("Isolated PostgreSQL target is not verified");
    return target.pg.connect();
  },
} }));
import { assessAttendanceDay } from "./attendance-assessment";
import { createAutomaticAbsence } from "./attendance-automatic-absence";
import { defaultAttendanceSchedule, ATTENDANCE_SCHEDULE_ACTION, schoolLocalTimeInstant } from "./attendance-schedule";
import { attendanceClosureSummary } from "./attendance-closure-summary";
import { attendanceProofPayload, verifyAttendanceProof, checkAttendanceCutoff,
  reconcileCutoffFromOffline, effectiveAttendanceStatusSql } from "./attendance-cutoff-security";
import { queueAttendanceCutoffCommunication } from "../routes/attendance";
import { queueCommunicationNotification, dispatchCommunicationDeliveries } from "./communication-service";
import { defaultNotificationPolicy } from "./notification-channel-policy";

const approved = process.env.ATTENDANCE_CLOSURE_ISOLATED_APPROVED === "1";
describe.skipIf(!approved)("approved disposable PostgreSQL: automatic closure verification", () => {
  let dir: string, server: ChildProcess, pg: DatabasePool;
  const date = "2026-11-30";
  const cutoff = new Date(`${date}T09:00:00Z`);
  const sql = async (query: string, values?: any[]) => (await pg.query(query, values)).rows;
  const count = async (table: string, where = "true") => Number((await sql(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`))[0].n);
  async function tx<T>(body: (client: DatabasePoolClient) => Promise<T>): Promise<T> {
    const client = await pg.connect();
    try { await client.query("BEGIN"); const result = await body(client); await client.query("COMMIT"); return result; }
    catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }
  async function parallel<T>(work: Promise<T>[]): Promise<T[]> {
    // A failed assertion must not leave sibling workers running into the next
    // fixture's TRUNCATE and manufacture unrelated fixture-lock deadlocks.
    const results = await Promise.allSettled(work);
    const failed = results.find(r => r.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    return results.map(r => (r as PromiseFulfilledResult<T>).value);
  }
  async function close(schoolId = 1, now = cutoff) {
    let student = 0, employee = 0, pages = 0;
    do {
      const result = await tx(c => assessAttendanceDay(c, schoolId, now, student, queueAttendanceCutoffCommunication, employee));
      student = result.nextAfterStudentId ?? (result.nextAfterEmployeeId ? 2147483647 : 0);
      employee = result.nextAfterEmployeeId ?? 0; pages++;
      if (pages > 20) throw new Error("Unexpected fixture pagination loop");
    } while (student || employee);
  }
  async function saveSchedule(schoolId: number, overrides: Record<string, any> = {}) {
    const schedule = { ...structuredClone(defaultAttendanceSchedule), automaticClosureEnabled: true,
      timezone: schoolId === 1 ? "Africa/Lagos" : "America/New_York", ...overrides };
    schedule.rules.classroomAnomalies = false; schedule.rules.missingTagOut = false;
    await sql(`INSERT INTO audit_logs("user",role,school_id,action,module,metadata)
      VALUES('Fictional Admin','SCHOOL_ADMIN',$1,$2,'Attendance',$3::jsonb)`,
    [schoolId, ATTENDANCE_SCHEDULE_ACTION, JSON.stringify({ revision: 1, schedule })]);
  }
  const absenceInput = (employee = false) => ({
    schoolId: 1, ...(employee ? { employeeId: 21 } : { studentId: 12 }),
    date, cutoffAt: cutoff, timezone: "Africa/Lagos", scheduleRevision: 1,
    name: "Fictional person", cutoffTime: "10:00", notificationsEnabled: true,
    notify: queueAttendanceCutoffCommunication,
  });
  async function absenceId() {
    return Number((await sql("SELECT id FROM attendance_events WHERE school_id=1 AND student_id=12 AND identification_method='AUTOMATIC_CUTOFF'"))[0].id);
  }
  const channels = ["SMS", "EMAIL"] as const;
  function providers(failOnce = false, ambiguous = false) {
    let failed = false;
    const delivered = new Set<string>();
    const calls: any[] = [];
    const make = (channel: "sms" | "email") => ({ provider: "isolated-mock", channel,
      send: vi.fn(async (input: any) => {
        calls.push({ channel, ...input });
        if (failOnce && !failed && channel === "email") {
          failed = true;
          return { provider: "isolated-mock", channel, status: "FAILED", accepted: false, delivered: false,
            failure: { category: ambiguous ? "TIMEOUT" : "RATE_LIMIT", retryable: true } };
        }
        expect(delivered.has(input.idempotencyKey)).toBe(false);
        delivered.add(input.idempotencyKey);
        return { provider: "isolated-mock", channel, status: "ACCEPTED", accepted: true, delivered: false,
          providerMessageId: `fixture-${input.idempotencyKey}` };
      }) });
    return { adapters: { sms: make("sms"), email: make("email") } as any, calls, delivered };
  }
  const dispatch = (p: ReturnType<typeof providers>, milliseconds = 60_000) =>
    dispatchCommunicationDeliveries(pg, 50, { providers: p.adapters, channels: [...channels],
      now: () => new Date(Date.now() + milliseconds) });

  beforeAll(async () => {
    // Explicit approval gate, fresh server, no inherited app/provider credentials.
    dir = await mkdtemp(path.join(tmpdir(), "attendance-closure-approved."));
    const env = { PATH: process.env.PATH, HOME: dir, LANG: "C.UTF-8" };
    execFileSync("initdb", ["-D", `${dir}/data`, "-U", "attendance_fixture", "-A", "trust", "--no-locale"],
      { env, stdio: "ignore" });
    server = spawn("postgres", ["-D", `${dir}/data`, "-k", dir, "-h", "", "-p", "5432",
      "-c", "max_connections=30"], { env, stdio: "ignore" });
    pg = new DatabasePool({ host: dir, port: 5432, user: "attendance_fixture", database: "postgres",
      max: 16, connectionTimeoutMillis: 1000, statement_timeout: 15000, application_name: "attendance-closure-isolated-verification" });
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try { await pg.query("SELECT 1"); ready = true; break; } catch { await new Promise(r => setTimeout(r, 50)); }
    }
    if (!ready) throw new Error("Disposable PostgreSQL failed to start; shared database fallback forbidden");
    const identity = (await pg.query(`SELECT current_database() AS name, current_user AS role,
      inet_server_addr() AS tcp,current_setting('data_directory') AS data,
      current_setting('unix_socket_directories') AS sockets,pg_postmaster_start_time() AS started`)).rows[0];
    expect(identity).toMatchObject({ name: "postgres", role: "attendance_fixture", tcp: null,
      data: `${dir}/data`, sockets: dir });
    expect(Date.now() - new Date(identity.started).getTime()).toBeLessThan(60_000);
    target.pg = pg;
    await sql(await readFile(new URL("../test/attendance-closure-fixture.sql", import.meta.url), "utf8"));
  }, 30_000);
  afterAll(async () => {
    target.pg = null; await pg?.end();
    if (server && server.exitCode === null) {
      server.kill("SIGTERM"); await new Promise<void>(resolve => server.once("exit", () => resolve()));
    }
    if (dir?.startsWith(`${tmpdir()}/attendance-closure-approved.`)) await rm(dir, { recursive: true, force: true });
  }, 30_000);
  beforeEach(async () => {
    await sql(`TRUNCATE schools,app_users,students,employees,parents,parent_student_relationships,
      school_memberships,school_classes,student_class_assignments,academic_sessions,academic_terms,
      school_calendar_events,attendance_events,attendance_corrections,attendance_discrepancies,
      audit_logs,communication_notifications,communication_deliveries,communication_preferences RESTART IDENTITY CASCADE;
      INSERT INTO schools(id,name,status) VALUES(1,'Fictional Lagos School','ACTIVE'),(2,'Fictional New York School','ACTIVE');
      INSERT INTO students VALUES
        (11,1,NULL,'Present','Student','ACTIVE','Class','A','2026-01-01','2026-01-01'),
        (12,1,NULL,'Missing','Student','ACTIVE','Class','A','2026-01-01','2026-01-01'),
        (31,2,NULL,'Second','Student','ACTIVE','Class','A','2026-01-01','2026-01-01');
      INSERT INTO employees VALUES(21,1,105,'Missing','Teacher','ACTIVE','TEACHER','2026-01-01','2026-01-01'),
        (41,2,NULL,'Second','Teacher','ACTIVE','TEACHER','2026-01-01','2026-01-01');
      INSERT INTO app_users VALUES(101,'ACTIVE','parent-one@example.invalid','+2348000000001'),
        (102,'ACTIVE','admin-one@example.invalid','+2348000000002'),
        (103,'ACTIVE','parent-two@example.invalid','+2348000000003'),
        (104,'ACTIVE','admin-two@example.invalid','+2348000000004'),
        (105,'ACTIVE','teacher@example.invalid','+2348000000005');
      INSERT INTO parents VALUES(1,1,101,'ACTIVE',NULL,NULL),(2,2,103,'ACTIVE',NULL,NULL);
      INSERT INTO parent_student_relationships VALUES(1,12,'ACTIVE'),(2,31,'ACTIVE');
      INSERT INTO school_memberships VALUES(102,1,'SCHOOL_ADMIN','ACTIVE'),(104,2,'SCHOOL_ADMIN','ACTIVE'),
        (105,1,'TEACHER','ACTIVE');
      INSERT INTO academic_sessions VALUES(1,1,'Fixture','2026-01-01','2026-12-31','ACTIVE',true),
        (2,2,'Fixture','2026-01-01','2026-12-31','ACTIVE',true);
      INSERT INTO academic_terms VALUES(1,1,1,'Fixture','2026-01-01','2026-12-31','ACTIVE',true),
        (2,2,2,'Fixture','2026-01-01','2026-12-31','ACTIVE',true);
      INSERT INTO attendance_events(school_id,student_id,identification_method,event_type,result,attendance_status,
        event_date,occurred_at,dedupe_key) VALUES(1,11,'NFC','SCHOOL_ENTRY','ACCEPTED','PRESENT','2026-11-30',
        '2026-11-30T08:59:59Z','existing-valid-entry');
      INSERT INTO communication_preferences VALUES(101,1,'ATTENDANCE','SMS',true),(103,2,'ATTENDANCE','SMS',true);`);
    await saveSchedule(1); await saveSchedule(2);
    const policy = defaultNotificationPolicy();
    policy.events.ATTENDANCE_ABSENCE = { allowed: ["IN_APP", "EMAIL", "SMS"], defaults: ["IN_APP", "EMAIL", "SMS"] };
    await sql(`INSERT INTO audit_logs("user",role,action,module,event_type,result,metadata)
      VALUES('Fictional Owner','PLATFORM_OWNER','Fixture only','NotificationPolicy','GLOBAL_CHANNEL_POLICY_UPDATED',
        'SUCCESS',$1::jsonb)`, [JSON.stringify({ policy })]);
  });

  it("eight simultaneous workers create one closure, one missing-student absence and one teacher absence", async () => {
    const original = await sql("SELECT * FROM attendance_events WHERE dedupe_key='existing-valid-entry'");
    const gate = await pg.connect();
    await gate.query("BEGIN");
    await gate.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`attendance-assessment:1:${date}`]);
    const workers = Array.from({ length: 8 }, () => close());
    let waiting = 0;
    try {
      for (let n = 0; n < 100; n++) {
        waiting = Number((await sql(`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE application_name='attendance-closure-isolated-verification' AND wait_event='advisory'`))[0].n);
        if (waiting >= 2) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting).toBeGreaterThanOrEqual(2);
    } finally {
      await gate.query("COMMIT"); gate.release();
      await parallel(workers);
    }
    expect(await count("attendance_events", "identification_method='AUTOMATIC_CUTOFF' AND student_id=12")).toBe(1);
    expect(await count("attendance_events", "identification_method='AUTOMATIC_CUTOFF' AND employee_id=21")).toBe(1);
    expect(await count("audit_logs", "event_type='ATTENDANCE_DAY_CLOSED'")).toBe(1);
    expect(await count("communication_notifications")).toBe(2);
    expect(await count("communication_deliveries")).toBe(5);
    expect(await sql("SELECT * FROM attendance_events WHERE dedupe_key='existing-valid-entry'")).toEqual(original);
    expect(await count("attendance_events", "school_id=2")).toBe(0);
  });
  it.each([false, true])("the real unique index rejects duplicate concurrent subject creation, teacher=%s", async teacher => {
    await parallel(Array.from({ length: 6 }, () => tx(c => createAutomaticAbsence(c, absenceInput(teacher)))));
    expect(await count("attendance_events", "identification_method='AUTOMATIC_CUTOFF'")).toBe(1);
    expect(await count("communication_notifications")).toBe(1);
  });
  it("duplicate scheduled execution and simultaneous notification enqueue do not duplicate recipients/channels", async () => {
    await close(); await close();
    const eventKey = `attendance:1:${await absenceId()}:ABSENT`;
    await parallel(Array.from({ length: 5 }, () => tx(c => queueCommunicationNotification(c, {
      recipientUserId: 101, schoolId: 1, subjectStudentId: 12, category: "ATTENDANCE",
      eventKey, subject: "Fixture", body: "Fixture only", link: "/", channels: ["IN_APP", "EMAIL", "SMS"],
    }))));
    expect(await count("communication_notifications")).toBe(2);
    expect(await count("communication_deliveries")).toBe(5);
  });
  it("concurrent dispatchers claim each delivery once and only call injected mock providers", async () => {
    await close(); const mock = providers();
    await parallel(Array.from({ length: 6 }, () => dispatch(mock)));
    expect(mock.calls, JSON.stringify(await sql(`SELECT d.channel,d.status,d.error_code,n.recipient_user_id
      FROM communication_deliveries d JOIN communication_notifications n ON n.id=d.notification_id ORDER BY d.id`))).toHaveLength(3);
    expect(mock.delivered.size).toBe(3);
    expect(await count("communication_deliveries", "status='PROCESSING'")).toBe(0);
    expect(await count("communication_deliveries", "status='SENT'")).toBe(5);
    expect(mock.calls.some(c => c.to === "parent-one@example.invalid")).toBe(true);
    expect(mock.calls.some(c => c.to === "admin-one@example.invalid")).toBe(true);
    expect(mock.calls.some(c => c.to === "teacher@example.invalid")).toBe(false);
    expect(await count("communication_notifications", "recipient_user_id IN (103,104,105)")).toBe(0);
  });
  it("known failed delivery retries with the same provider idempotency key and no duplicate accepted message", async () => {
    await close(); const mock = providers(true);
    await dispatch(mock); expect(await count("communication_deliveries", "status='FAILED'")).toBe(1);
    await parallel([dispatch(mock, 180_000), dispatch(mock, 180_000)]);
    expect(mock.calls).toHaveLength(4); expect(mock.delivered.size).toBe(3);
    const attempts = mock.calls.filter(c => c.channel === "email").map(c => c.idempotencyKey);
    expect(new Set(attempts).size).toBe(2);
    expect(await count("communication_notifications")).toBe(2);
  });
  it("ambiguous sends and a stopped processing worker remain held instead of being blindly resent", async () => {
    await close(); const mock = providers(true, true); await dispatch(mock);
    expect(await count("communication_deliveries", "error_code='PROVIDER_OUTCOME_UNKNOWN'")).toBe(1);
    const calls = mock.calls.length; await dispatch(mock, 3_600_000); expect(mock.calls).toHaveLength(calls);
    await sql(`UPDATE communication_deliveries SET status='PROCESSING',last_attempt_at=now()-interval '20 minutes'
      WHERE channel='SMS'`);
    await dispatch(mock, 3_600_000);
    expect(mock.calls).toHaveLength(calls);
    expect(await count("communication_deliveries", "error_code='PROVIDER_OUTCOME_UNKNOWN'")).toBe(2);
  });
  it("a backend crash rolls back its transaction; a restarted worker safely completes", async () => {
    const client = await pg.connect();
    await client.query("BEGIN"); await assessAttendanceDay(client, 1, cutoff, 0, queueAttendanceCutoffCommunication);
    const pid = Number((await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
    client.on("error", () => {});
    const terminated = new Promise<void>(resolve => client.once("end", () => resolve()));
    await pg.query("SELECT pg_terminate_backend($1)", [pid]);
    await terminated; client.release(true);
    await close();
    expect(await count("attendance_events", "identification_method='AUTOMATIC_CUTOFF'")).toBe(2);
    expect(await count("audit_logs", "event_type='ATTENDANCE_DAY_CLOSED'")).toBe(1);
    expect(await count("communication_notifications")).toBe(2);
  });
  it("committed roster pages survive a later-page failure and retry without duplicate absence", async () => {
    await sql(`INSERT INTO students(id,school_id,first_name,last_name,status,created_at,admission_date)
      SELECT n,1,'Fictional','Paged student','ACTIVE','2026-01-01','2026-01-01' FROM generate_series(1000,1500) n`);
    const first = await tx(c => assessAttendanceDay(c, 1, cutoff, 0, queueAttendanceCutoffCommunication));
    expect(first.nextAfterStudentId).not.toBeNull();
    expect(await count("audit_logs", "event_type='ATTENDANCE_DAY_CLOSED'")).toBe(0);
    await expect(tx(async c => {
      await assessAttendanceDay(c, 1, cutoff, first.nextAfterStudentId!, queueAttendanceCutoffCommunication);
      throw new Error("Fictional worker failure after later page");
    })).rejects.toThrow("Fictional worker failure");
    await close();
    expect(await count("attendance_events", "identification_method='AUTOMATIC_CUTOFF' AND student_id IS NOT NULL")).toBe(502);
    expect(await count("attendance_events", "identification_method='AUTOMATIC_CUTOFF' AND employee_id IS NOT NULL")).toBe(1);
    expect(await count("audit_logs", "event_type='ATTENDANCE_DAY_CLOSED'")).toBe(1);
    expect(await count("communication_notifications")).toBe(2);
  }, 30_000);
  it("separate school timezones close independently at their own 10:00 logical cutoff", async () => {
    await parallel([close(1, new Date("2026-11-30T09:00:15Z")), close(2, new Date("2026-11-30T09:00:15Z"))]);
    expect(await count("attendance_events", "school_id=2")).toBe(0);
    await close(2, schoolLocalTimeInstant(date, "10:00", "America/New_York"));
    expect(await count("audit_logs", "event_type='ATTENDANCE_DAY_CLOSED'")).toBe(2);
    expect(await count("attendance_events", "school_id=2 AND identification_method='AUTOMATIC_CUTOFF'")).toBe(2);
    expect(await count("communication_notifications", "school_id=2 AND recipient_user_id IN (101,102)")).toBe(0);
  });
  it("preserves 09:59:59 and exactly 10:00 entries when the worker ticks at 10:00:15", async () => {
    await sql(`INSERT INTO attendance_events(school_id,student_id,identification_method,event_type,result,
      attendance_status,event_date,occurred_at,dedupe_key)
      VALUES(1,12,'FINGERPRINT','SCHOOL_ENTRY','ACCEPTED','PRESENT',$1,'2026-11-30T09:00:00Z','exact-cutoff')`, [date]);
    await close(1, new Date("2026-11-30T09:00:15Z"));
    expect(await count("attendance_events", "student_id IS NOT NULL AND identification_method='AUTOMATIC_CUTOFF'")).toBe(0);
    expect(await count("attendance_events", "employee_id IS NOT NULL AND identification_method='AUTOMATIC_CUTOFF'")).toBe(1);
  });
  it.each(["holiday", "leave", "closed weekday", "closure", "outside term"])("honors %s without changing valid history", async kind => {
    if (kind === "holiday") await sql(`INSERT INTO school_calendar_events(school_id,status,category,audience,start_date)
      VALUES(1,'ACTIVE','HOLIDAY',ARRAY['STUDENT','TEACHER'],$1)`, [date]);
    if (kind === "leave") await saveSchedule(1, { exemptions: [{ studentId: 12, from: date, to: date, reason: "Approved leave" }],
      staffExemptions: [{ employeeId: 21, from: date, to: date, reason: "Approved non-working day" }] });
    if (kind === "closed weekday") await saveSchedule(1, { operatingDays: [2, 3, 4, 5] });
    if (kind === "closure") await saveSchedule(1, { closures: [{ date, reason: "Approved closure" }] });
    if (kind === "outside term") await sql("UPDATE academic_terms SET status='ARCHIVED' WHERE school_id=1");
    await close();
    expect(await count("attendance_events")).toBe(1); expect(await count("communication_notifications")).toBe(0);
  });
  it("signed pre-cutoff offline evidence reconciles immutably and cancels only unsent absence deliveries", async () => {
    await close(); const absence = await absenceId();
    const proof = { schoolId: 1, deviceId: 7, studentId: 12, eventType: "SCHOOL_ENTRY", method: "NFC",
      occurredAt: new Date("2026-11-30T08:59:59Z"), eventKey: "fictional-original-event-001" };
    const payload = attendanceProofPayload(proof);
    const signature = createHmac("sha256", "fictional-test-secret").update(payload).digest("hex");
    await tx(async c => {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`attendance-state:1:12:${date}`]);
      expect(await checkAttendanceCutoff(c, { ...proof, date,
        trustedOfflineProof: verifyAttendanceProof(payload, signature, "fixture.fictional-test-secret") })).toBe(absence);
      const evidence = (await c.query(`INSERT INTO attendance_events(school_id,student_id,device_id,identification_method,
        event_type,result,attendance_status,event_date,occurred_at,dedupe_key)
        VALUES(1,12,7,'NFC','SCHOOL_ENTRY','ACCEPTED','PRESENT',$1,$2,'signed-offline-evidence') RETURNING id`,
      [date, proof.occurredAt])).rows[0].id;
      await reconcileCutoffFromOffline(c, { schoolId: 1, absenceId: absence, evidenceEventId: evidence, deviceId: 7 });
      await reconcileCutoffFromOffline(c, { schoolId: 1, absenceId: absence, evidenceEventId: evidence, deviceId: 7 });
    });
    const row = (await sql(`SELECT attendance_status AS original,${effectiveAttendanceStatusSql("e")} AS effective
      FROM attendance_events e WHERE id=$1`, [absence]))[0];
    expect(row).toEqual({ original: "ABSENT", effective: "PRESENT" });
    expect(await count("audit_logs", "event_type='ATTENDANCE_CUTOFF_OFFLINE_RECONCILED'")).toBe(1);
    expect(await count("communication_deliveries", "status='CANCELLED'")).toBe(2);
    expect(await count("communication_deliveries", "channel='IN_APP' AND status='SENT'")).toBe(2);
    expect(await attendanceClosureSummary(pg, 1, date)).toMatchObject({
      automaticallyAbsentStudents: 1, automaticallyAbsentTeachers: 1, offlineReconciliations: 1,
    });
  });
  it("unsigned, invalid/tampered pre-cutoff proof and any post-cutoff self-service evidence cannot clear absence", async () => {
    await close();
    const proof = { schoolId: 1, deviceId: 7, studentId: 12, eventType: "SCHOOL_ENTRY", method: "NFC",
      occurredAt: new Date("2026-11-30T08:59:59Z"), eventKey: "fictional-original-event-001" };
    const payload = attendanceProofPayload(proof);
    const sig = createHmac("sha256", "fictional-test-secret").update(payload).digest("hex");
    for (const signature of [undefined, "0".repeat(64), sig]) {
      const candidate = signature === sig ? { ...proof, studentId: 13 } : proof;
      const trusted = verifyAttendanceProof(attendanceProofPayload(candidate), signature, "fixture.fictional-test-secret");
      expect(trusted).toBe(false);
      await expect(tx(c => checkAttendanceCutoff(c, { ...proof, date, trustedOfflineProof: trusted }))).rejects.toMatchObject({ statusCode: 409 });
    }
    await expect(tx(c => checkAttendanceCutoff(c, { ...proof, date,
      occurredAt: new Date("2026-11-30T09:00:01Z"), trustedOfflineProof: true }))).rejects.toMatchObject({ statusCode: 409 });
    expect(await count("audit_logs", "event_type='ATTENDANCE_CUTOFF_OFFLINE_RECONCILED'")).toBe(0);
  });
  it("a trusted pre-cutoff sync racing closure finishes present without rewriting either history", async () => {
    const proof = { schoolId: 1, deviceId: 7, studentId: 12, eventType: "SCHOOL_ENTRY", method: "FINGERPRINT",
      occurredAt: new Date("2026-11-30T08:59:59Z"), eventKey: "fictional-original-event-race" };
    const payload = attendanceProofPayload(proof);
    const signature = createHmac("sha256", "fictional-test-secret").update(payload).digest("hex");
    const sync = () => tx(async c => {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`attendance-state:1:12:${date}`]);
      const prior = await checkAttendanceCutoff(c, { ...proof, date,
        trustedOfflineProof: verifyAttendanceProof(payload, signature, "fixture.fictional-test-secret") });
      const evidence = (await c.query(`INSERT INTO attendance_events(school_id,student_id,device_id,identification_method,
        event_type,result,attendance_status,event_date,occurred_at,dedupe_key)
        VALUES(1,12,7,'FINGERPRINT','SCHOOL_ENTRY','ACCEPTED','PRESENT',$1,$2,'signed-offline-race')
        ON CONFLICT(school_id,dedupe_key) DO NOTHING RETURNING id`, [date, proof.occurredAt])).rows[0];
      if (prior && evidence) await reconcileCutoffFromOffline(c,
        { schoolId: 1, absenceId: prior, evidenceEventId: evidence.id, deviceId: 7 });
    });
    await parallel([close(), sync()]);
    await sync(); await close();
    expect(await count("attendance_events", "dedupe_key='signed-offline-race'")).toBe(1);
    expect((await sql(`SELECT ${effectiveAttendanceStatusSql("e")} AS status FROM attendance_events e
      WHERE school_id=1 AND student_id=12`)).every(e => e.status === "PRESENT")).toBe(true);
    expect(await count("audit_logs", "event_type='ATTENDANCE_DAY_CLOSED'")).toBe(1);
    expect(await count("attendance_events", "dedupe_key='existing-valid-entry' AND attendance_status='PRESENT'")).toBe(1);
  });
});
