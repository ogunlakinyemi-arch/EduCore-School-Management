import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  events: [
    { id: 101, school_id: 1, schoolId: 1, student_id: 11, studentId: 11, employee_id: null, employeeId: null, device_id: 51, deviceId: 51, school_class_id: 21, event_type: "SCHOOL_ENTRY", eventType: "SCHOOL_ENTRY", identification_method: "NFC", identificationMethod: "NFC", attendance_status: "PRESENT", status: "PRESENT", result: "ACCEPTED", event_date: "2025-02-03", occurred_at: "2025-02-03T08:00:00.000Z", occurredAt: "2025-02-03T08:00:00.000Z", created_at: "2025-02-03T08:00:00.000Z", createdAt: "2025-02-03T08:00:00.000Z" },
    { id: 202, school_id: 2, schoolId: 2, student_id: 22, studentId: 22, employee_id: null, employeeId: null, device_id: 52, deviceId: 52, school_class_id: 22, event_type: "SCHOOL_ENTRY", eventType: "SCHOOL_ENTRY", identification_method: "NFC", identificationMethod: "NFC", attendance_status: "LATE", status: "LATE", result: "ACCEPTED", event_date: "2025-02-03", occurred_at: "2025-02-03T08:15:00.000Z", occurredAt: "2025-02-03T08:15:00.000Z", created_at: "2025-02-03T08:15:00.000Z", createdAt: "2025-02-03T08:15:00.000Z" },
  ] as Array<Record<string, any>>,
  corrections: [] as unknown[][],
  policies: [{ schoolId: 1, studentId: 11, policy: "NFC_ONLY" }],
  enrollments: [] as Array<Record<string, any>>,
  nextEventId: 301,
  queued: [] as Array<Record<string, any>>,
}));

const poolMock = vi.hoisted(() => {
  const result = (rows: any[] = []) => ({ rows, rowCount: rows.length });
  const query = vi.fn(async (sql: string, values: any[] = []) => {
    if(sql.includes("FROM student_nfc_replacement_requests")) return result([]);
    if (sql.includes("FROM school_subscription_manual_locks")) return result([]);
    if (sql.includes("FROM students WHERE id=$1 AND school_id=$2")) {
      return result(([{ id: 11, school_id: 1 }, { id: 12, school_id: 1 }, { id: 22, school_id: 2 }]).filter(x => x.id === Number(values[0]) && x.school_id === Number(values[1])));
    }
    if (sql.includes("FROM teacher_class_assignments")) {
      const match = sql.includes("FROM students st WHERE") ? Number(values[2]) === 11 : Number(values[2]) === 21;
      return result(Number(values[0]) === 30 && Number(values[1]) === 1 && match ? [{ "?column?": 1 }] : []);
    }
    if (sql.includes("FROM employees WHERE id=$1 AND school_id=$2")) return result(values[0] === 31 && values[1] === 1 ? [{ id: 31 }] : []);
    if (sql.includes("FROM attendance_events WHERE school_id=$1 AND student_id=$2")) {
      return result(state.events.filter(e => e.school_id === Number(values[0]) && e.student_id === Number(values[1])));
    }
    if (sql.includes("FROM attendance_events WHERE school_id=$1 AND school_class_id=$2")) {
      return result(state.events.filter(e => e.school_id === Number(values[0]) && e.school_class_id === Number(values[1]) && e.event_date === values[2]));
    }
    if (/FROM attendance_events(?: e)?\s+WHERE/.test(sql)) {
      return result(state.events.filter(e => e.school_id === Number(values[0])));
    }
    if (sql.includes("FROM attendance_discrepancies d")) return result([{ id: 401, schoolId: 1, studentId: 11, kind: "EXIT_WITHOUT_ENTRY", status: "OPEN" }]);
    if (sql.includes("SELECT entries")) return result([{ entries: 1, exits: 0, present: 1, absent: 0, late: 0, discrepancies: 0 }]);
    if (sql.includes("FROM nfc_cards WHERE id=$1")) return result(Number(values[0]) === 71
      ? [{ id: 71, school_id: 1, student_id: 11, status: "active" }]
      : Number(values[0]) === 72 ? [{ id: 72, school_id: 2, student_id: 22, status: "active" }] : []);
    if (sql.includes("FROM nfc_card_history")) return result([{ id: 1, cardId: Number(values[0]), action: "ISSUED", note: "Original card" }]);
    if (sql.includes("FROM student_identification_policies")) {
      const p = state.policies.find(x => x.schoolId === Number(values[0]) && x.studentId === Number(values[1]));
      return result(p ? [{ policy: p.policy }] : []);
    }
    if (sql.includes("FROM biometric_enrollments")) {
      return result(state.enrollments.filter(x => x.schoolId === Number(values[1]) && x.studentId === Number(values[0])));
    }
    if (sql.includes("INSERT INTO student_identification_policies")) {
      const p = { schoolId: Number(values[0]), studentId: Number(values[1]), policy: String(values[2]) };
      state.policies = state.policies.filter(x => x.studentId !== p.studentId || x.schoolId !== p.schoolId);
      state.policies.push(p);
      return result([{ ...p, status: "ACTIVE", id: 501 }]);
    }
    if (sql.includes("INSERT INTO biometric_enrollments")) {
      const enrollment = { id: 601, provider: values[2], deviceReference: values[3], status: "ACTIVE", enrolledAt: "2025-02-03T09:00:00Z" };
      state.enrollments.push({ ...enrollment, schoolId: Number(values[0]), studentId: Number(values[1]) });
      return result([enrollment]);
    }
    if (sql.startsWith("WITH missing AS")) return result();
    throw new Error(`Unhandled pool query: ${sql}`);
  });
  const client = {
    query: vi.fn(async (sql: string, values: any[] = []) => {
      if(sql.includes("FROM student_nfc_replacement_requests")) return result([]);
      if (sql.includes("FROM school_subscription_manual_locks")) return result([]);
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return result();
      if (sql.includes("pg_advisory")) return result();
      if (sql.includes('SELECT metadata,"timestamp" AS "effectiveAt" FROM audit_logs')) return result();
      if (sql.includes("e.student_id IS NOT DISTINCT FROM $2")) {
        return result(state.events.filter(e => e.school_id === values[0] && e.student_id === values[1] &&
          e.identification_method === "AUTOMATIC_CUTOFF" && e.event_date === values[3])
          .map(e => ({ id: e.id, status: e.attendance_status, cutoffAt: e.occurred_at })));
      }
      if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT)/.test(sql)) return result();
      if (sql.includes('SELECT recipient_user_id AS "recipientUserId"')) {
        return result([{recipientUserId: 91, recipientRole: "PARENT"}]);
      }
      if (sql.startsWith("WITH missing AS")) return result();
      if (sql.includes("FROM attendance_events e WHERE e.id=$1 FOR UPDATE")) {
        const id = Number(values[0]);
        const event = state.events.find(e => e.id === id);
        return result(event ? [{ ...event, attendance_status: event.attendance_status }] : []);
      }
      if (sql.includes("INSERT INTO attendance_events")) {
        const prior = state.events.find(event => event.school_id === Number(values[0]) && event.dedupeKey === values[9]);
        if (prior) return result([prior]);
        const event = { id: state.nextEventId++, school_id: Number(values[0]), schoolId: Number(values[0]), student_id: Number(values[1]), studentId: Number(values[1]), employee_id: values[2], employeeId: values[2], school_class_id: null, event_type: values[3], eventType: values[3], identification_method: "MANUAL", identificationMethod: "MANUAL", attendance_status: values[4], status: values[4], result: "ACCEPTED", occurred_at: values[6], occurredAt: values[6], created_at: values[6], createdAt: values[6] };
        Object.assign(event, {dedupeKey: values[9]});
        state.events.push(event);
        return result([event]);
      }
      if (sql.includes("$2::text AS status") && sql.includes("FROM attendance_events e WHERE e.id=$1")) {
        const event = state.events.find(e => e.id === values[0] && e.school_id === values[2]);
        return result(event ? [{ ...event, status: values[1] }] : []);
      }
      if (sql.includes("UPDATE communication_deliveries")) return result();
      if (sql.includes("UPDATE attendance_events SET attendance_status")) {
        const event = state.events.find(e => e.id === Number(values[1]));
        if (event) { event.attendance_status = values[0]; event.status = values[0]; }
        return result(event ? [event] : []);
      }
      if (sql.includes("INSERT INTO attendance_corrections")) { state.corrections.push(values); return result(); }
      if (sql.includes("INSERT INTO nfc_cards")) return result([{ id: 73, schoolId: Number(values[0]), uid: values[1], studentId: values[2], status: "locked" }]);
      if (sql.includes("UPDATE nfc_cards SET status='replaced'")) return result();
      if (sql.includes("INSERT INTO nfc_card_history")) return result();
      if (sql.includes("INSERT INTO audit_logs")) return result();
      throw new Error(`Unhandled client query: ${sql}`);
    }),
    release: vi.fn(),
  };
  return { query, connect: vi.fn(async () => client), client };
});

vi.mock("@workspace/db", () => ({ pool: poolMock }));
// This suite verifies role/tenant authority, not the independent subscription calendar.
vi.mock("../services/subscription-enforcement", async importOriginal => ({
  ...await importOriginal<typeof import("../services/subscription-enforcement")>(),
  assertSubscriptionAccess: vi.fn(async () => {}),
}));
vi.mock("../services/communication-service", () => ({
  queueCommunicationNotification: vi.fn(async (_client: unknown, input: Record<string, any>) => {
    if (!state.queued.some(item => item.recipientUserId === input.recipientUserId && item.eventKey === input.eventKey)) state.queued.push(input);
    return 901;
  }),
}));
vi.mock("../middlewares/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../middlewares/auth")>();
  return {
    ...actual,
    requireAuthentication: () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      const roleSpecs = String(req.header("x-test-role") ?? "SCHOOL_ADMIN").split(",");
      const roles = roleSpecs.map((spec) => {
        const [role, assignedSchool] = spec.split(":");
        return { role, schoolId: role === "PLATFORM_OWNER" ? null : Number(assignedSchool ?? 1) };
      });
      const role = roles[0]?.role;
      (req as any).edupulseUser = {
        user: { id: roles.some((assignment) => assignment.role === "TEACHER") ? 30 : 10, clerkUserId: `test-${role}`, email: `${role.toLowerCase()}@example.test`, firstName: role, lastName: "Tester", phone: null, status: "ACTIVE" },
        roles: roles.map((assignment, id) => ({ id: id + 1, ...assignment, status: "ACTIVE" })),
      };
      next();
    },
  };
});

import attendanceRouter from "./attendance";
import { AuthError } from "../middlewares/auth";

const app = express();
app.use(express.json());
app.use(attendanceRouter);
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (error instanceof AuthError) return res.status(error.statusCode).json({ error: error.message, code: error.eventType });
  return res.status(500).json({ error: String(error) });
});

let server: ReturnType<typeof app.listen>;
let baseUrl = "";
beforeAll(async () => {
  await new Promise<void>(resolve => {
    server = app.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address && typeof address !== "string") baseUrl = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });
});
afterAll(async () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
beforeEach(() => {
  state.corrections.length = 0;
  state.events = state.events.filter(e => e.id === 101 || e.id === 202);
  state.policies = [{ schoolId: 1, studentId: 11, policy: "NFC_ONLY" }];
  state.enrollments.length = 0;
  state.nextEventId = 301;
  state.queued = [];
  poolMock.query.mockClear();
  poolMock.client.query.mockClear();
});

async function call(path: string, role: string, method = "GET", body?: Record<string, unknown>) {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-test-role": role },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

describe("Phase 5 attendance route role matrix", () => {
  it("rejects invalid event date filters instead of passing them to SQL", async () => {
    expect((await call("/school/attendance/events?schoolId=1&from=not-a-date", "SCHOOL_ADMIN")).status).toBe(400);
    expect((await call("/school/attendance/events?schoolId=1&to=", "SCHOOL_ADMIN")).status).toBe(400);
  });
  it("includes the full final day for date-only event ranges", async () => {
    poolMock.query.mockClear();
    expect((await call("/school/attendance/events?schoolId=1&from=2025-02-03&to=2025-02-03", "SCHOOL_ADMIN")).status).toBe(200);
    const [sql, values] = poolMock.query.mock.calls.find(([text]) => text.includes("FROM attendance_events e WHERE"))!;
    expect(sql).toContain("e.occurred_at < $3");
    expect(values?.[2]).toEqual(new Date("2025-02-04T00:00:00.000Z"));
  });
  it("applies section at event time in SQL together with tenant, class, student, date and status filters", async () => {
    poolMock.query.mockClear();
    const filter = "/school/attendance/events?schoolId=1&classId=3&studentId=11&section=Emerald&from=2025-02-03&to=2025-02-03&status=PRESENT";
    expect((await call(filter, "SCHOOL_ADMIN")).status).toBe(200);
    const [sql, values] = poolMock.query.mock.calls.find(([text]) => text.includes("FROM attendance_events e WHERE"))!;
    expect(sql).toContain("e.school_id=$1");
    expect(sql).toContain("e.student_id=$2");
    expect(sql).toContain("COALESCE(e.school_class_id");
    expect(sql).toContain("a.school_id=e.school_id");
    expect(sql).toContain("COALESCE(e.section_snapshot");
    expect(sql).toContain("a.created_at<=e.occurred_at");
    expect(sql).toContain("a.school_id=e.school_id");
    expect(sql).toContain("e.attendance_status)=$");
    expect(values).toEqual([1, 11, 3, "Emerald", new Date("2025-02-03T00:00:00.000Z"),
      new Date("2025-02-04T00:00:00.000Z"), "PRESENT"]);
    expect((await call(filter.replace("schoolId=1", "schoolId=2"), "SCHOOL_ADMIN")).status).toBe(404);
    expect((await call(filter, "TEACHER")).status).toBe(403);
  });
  it("limits events, today, and discrepancies to authorized school roles", async () => {
    for (const role of ["SCHOOL_ADMIN", "STAFF"]) {
      expect((await call("/school/attendance/events?schoolId=1", role)).status).toBe(200);
      expect((await call("/school/attendance/today?schoolId=1&date=2025-02-03", role)).status).toBe(200);
      expect((await call("/school/attendance/discrepancies?schoolId=1&from=2025-02-03", role)).status).toBe(200);
      expect((await call("/school/attendance/events?schoolId=2", role)).status).toBe(404);
    }
    expect((await call("/school/attendance/events?schoolId=1", "PLATFORM_OWNER")).status).toBe(200);
    expect((await call("/school/attendance/events?schoolId=2", "PLATFORM_OWNER")).status).toBe(200);
    for (const role of ["TEACHER", "ACCOUNTANT", "PARENT", "STUDENT", "PARTNER"]) {
      expect([403, 404]).toContain((await call("/school/attendance/events?schoolId=1", role)).status);
      expect([403, 404]).toContain((await call("/school/attendance/today?schoolId=1&date=2025-02-03", role)).status);
      expect([403, 404]).toContain((await call("/school/attendance/discrepancies?schoolId=1&from=2025-02-03", role)).status);
    }
    expect((await call("/school/attendance/today?schoolId=2&date=2025-02-03", "SCHOOL_ADMIN")).status).toBe(404);
  });

  it("keeps attendance summary and discrepancy GETs free of reconciliation writes", async () => {
    expect((await call("/school/attendance/today?schoolId=1&date=2025-02-03", "SCHOOL_ADMIN")).status).toBe(200);
    expect((await call("/school/attendance/discrepancies?schoolId=1&from=2025-02-03", "SCHOOL_ADMIN")).status).toBe(200);
    expect(poolMock.query.mock.calls.some(([sql]) => sql.startsWith("WITH missing AS"))).toBe(false);
    expect(poolMock.client.query.mock.calls.some(([sql]) => sql.startsWith("WITH missing AS"))).toBe(false);
  });

  it("constrains class and student reports to assigned teachers and the same school", async () => {
    expect((await call("/school/attendance/students/11?schoolId=1", "TEACHER")).status).toBe(200);
    expect((await call("/school/attendance/classes/21?schoolId=1&date=2025-02-03", "TEACHER")).status).toBe(200);
    expect((await call("/school/attendance/students/22?schoolId=1", "TEACHER")).status).toBe(404);
    expect((await call("/school/attendance/classes/22?schoolId=1&date=2025-02-03", "TEACHER")).status).toBe(404);
    expect((await call("/school/attendance/students/22?schoolId=2", "SCHOOL_ADMIN")).status).toBe(404);
    for (const role of ["SCHOOL_ADMIN", "STAFF", "PLATFORM_OWNER"]) {
      expect((await call("/school/attendance/students/11?schoolId=1", role)).status).toBe(200);
      expect((await call("/school/attendance/classes/21?schoolId=1&date=2025-02-03", role)).status).toBe(200);
    }
    for (const role of ["ACCOUNTANT", "PARENT", "STUDENT", "PARTNER"]) {
      expect([403, 404]).toContain((await call("/school/attendance/students/11?schoolId=1", role)).status);
    }
  });

  it("does not let a role in another school bypass a teacher's assigned-class restriction", async () => {
    expect((await call("/school/attendance/students/12?schoolId=1", "TEACHER")).status).toBe(404);
    expect((await call("/school/attendance/students/12?schoolId=1", "TEACHER:1,SCHOOL_ADMIN:2")).status).toBe(404);
    expect((await call("/school/attendance/classes/99?schoolId=1&date=2025-02-03", "TEACHER:1,STAFF:2")).status).toBe(404);
    expect((await call("/school/attendance/students/11?schoolId=1", "TEACHER:1,SCHOOL_ADMIN:1")).status).toBe(200);
    expect((await call("/school/attendance/students/12?schoolId=1", "TEACHER:1,SCHOOL_ADMIN:1")).status).toBe(200);
  });

  it.each(["ABSENT", "LATE", "PRESENT"])("queues parent Email from the real manual classroom workflow without duplicate retries (%s)", async status => {
    const body = {schoolId:1, studentId:11, eventType:"CLASSROOM_ENTRY", occurredAt:"2025-02-03T08:30:00Z", status, reason:"Recorded classroom attendance"};
    const first = await call("/school/attendance/manual", "SCHOOL_ADMIN", "POST", body);
    expect(first.status, await first.clone().text()).toBe(201);
    const firstEvent = await first.json() as {id:number};
    const retry = await call("/school/attendance/manual", "SCHOOL_ADMIN", "POST", body);
    expect(retry.status).toBe(201);
    expect((await retry.json() as {id:number}).id).toBe(firstEvent.id);
    expect(state.events.filter(event=>event.id===firstEvent.id)).toHaveLength(1);
    expect(state.queued).toHaveLength(1);
    expect(state.queued[0]).toMatchObject({schoolId:1,subjectStudentId:11,recipientUserId:91,category:"ATTENDANCE"});
    expect(state.queued[0].channels).toContain("EMAIL");
    expect(poolMock.client.query.mock.calls.find(([sql])=>sql.includes("INSERT INTO attendance_events"))?.[0])
      .toContain("ON CONFLICT (school_id,dedupe_key)");
  });

  it("allows manual attendance only to school admins and staff", async () => {
    const body = { schoolId: 1, studentId: 11, eventType: "SCHOOL_ENTRY", occurredAt: "2025-02-03T08:30:00Z", status: "LATE", reason: "Late arrival" };
    expect((await call("/school/attendance/manual", "SCHOOL_ADMIN", "POST", body)).status).toBe(201);
    expect(poolMock.client.query.mock.calls.some(([sql]) => sql.startsWith("WITH missing AS"))).toBe(true);
    expect((await call("/school/attendance/manual", "STAFF", "POST", body)).status).toBe(201);
    expect((await call("/school/attendance/manual", "PLATFORM_OWNER", "POST", body)).status).toBe(404);
    expect((await call("/school/attendance/manual", "SCHOOL_ADMIN", "POST", { ...body, schoolId: 2 })).status).toBe(404);
    for (const role of ["TEACHER", "ACCOUNTANT", "PARENT", "STUDENT", "PARTNER"]) {
      expect([403, 404]).toContain((await call("/school/attendance/manual", role, "POST", body)).status);
    }
  });

  it("restricts event corrections to same-school school administrators", async () => {
    const corrected = await call("/school/attendance/101/correct", "SCHOOL_ADMIN", "POST", { status: "LATE", reason: "Verified late" });
    const correctedBody = await corrected.text();
    expect(corrected.status, correctedBody).toBe(200);
    expect((await call("/school/attendance/101/correct", "STAFF", "POST", { status: "PRESENT", reason: "Verified entry" })).status).toBe(404);
    expect((await call("/school/attendance/202/correct", "SCHOOL_ADMIN", "POST", { status: "PRESENT", reason: "Wrong school" })).status).toBe(404);
    expect((await call("/school/attendance/202/correct", "PLATFORM_OWNER", "POST", { status: "PRESENT", reason: "Owner correction" })).status).toBe(404);
    for (const role of ["TEACHER", "ACCOUNTANT", "PARENT", "STUDENT", "STAFF", "PARTNER"]) {
      expect([403, 404]).toContain((await call("/school/attendance/101/correct", role, "POST", { status: "PRESENT", reason: "Denied correction" })).status);
    }
  });
  it("keeps original automatic absence unchanged while an authorized Admin records a reasoned correction", async () => {
    state.events.push({ ...state.events[0], id: 303, identification_method: "AUTOMATIC_CUTOFF",
      identificationMethod: "AUTOMATIC_CUTOFF", attendance_status: "ABSENT", status: "ABSENT",
      occurred_at: "2025-02-03T09:00:00Z" });
    for (const role of ["TEACHER", "PARENT", "STUDENT", "STAFF", "PLATFORM_OWNER"]) {
      expect((await call("/school/attendance/303/correct", role, "POST",
        { status: "PRESENT", reason: "Attempt correction" })).status).toBe(404);
    }
    const response = await call("/school/attendance/303/correct", "SCHOOL_ADMIN", "POST",
      { status: "PRESENT", reason: "Verified exceptional attendance" });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({ status: "PRESENT", identificationMethod: "AUTOMATIC_CUTOFF" });
    expect(state.events.find(e => e.id === 303)?.attendance_status).toBe("ABSENT");
    expect(state.corrections[0]?.slice(0, 6)).toEqual([1, 303, JSON.stringify({ status: "ABSENT" }),
      JSON.stringify({ status: "PRESENT" }), "Verified exceptional attendance", 10]);
    expect(poolMock.client.query.mock.calls.some(([s]) => s.includes("UPDATE attendance_events SET"))).toBe(false);
  });
  it("does not allow a new manual event to bypass a closed automatic absence", async () => {
    state.events.push({ ...state.events[0], id: 303, identification_method: "AUTOMATIC_CUTOFF",
      identificationMethod: "AUTOMATIC_CUTOFF", attendance_status: "ABSENT", status: "ABSENT",
      occurred_at: "2025-02-03T09:00:00Z" });
    for (const role of ["STAFF", "SCHOOL_ADMIN"]) {
      expect((await call("/school/attendance/manual", role, "POST", { schoolId: 1, studentId: 11,
        eventType: "SCHOOL_ENTRY", status: "PRESENT", occurredAt: "2025-02-03T09:30:00Z",
        reason: "Must use correction instead" })).status).toBe(409);
    }
    expect(poolMock.client.query.mock.calls.some(([s]) => s.includes("INSERT INTO attendance_events"))).toBe(false);
  });

  it("protects identification policy, biometric enrollment, and NFC history by role and tenant", async () => {
    expect((await call("/school/students/11/identification-policy", "SCHOOL_ADMIN", "PUT", { schoolId: 1, policy: "BIOMETRIC_ONLY" })).status).toBe(200);
    expect((await call("/school/students/11/identification-policy", "STAFF", "PUT", { schoolId: 1, policy: "MANUAL_FALLBACK" })).status).toBe(200);
    expect((await call("/students/11/identification-methods?schoolId=1", "STAFF", "POST", { policy: "NFC_AND_BIOMETRIC" })).status).toBe(200);
    expect((await call("/students/11/identification-methods?schoolId=1", "SCHOOL_ADMIN")).status).toBe(200);
    expect((await call("/students/11/biometric-enrollments?schoolId=1", "SCHOOL_ADMIN", "POST", { provider: "vendor", enrollmentReference: "enroll-11" })).status).toBe(201);
    expect((await call("/students/11/biometric-enrollments?schoolId=1", "STAFF", "POST", { provider: "vendor", enrollmentReference: "enroll-11" })).status).toBe(404);
    expect((await call("/cards/71/history", "STAFF")).status).toBe(200);
    expect((await call("/cards/71/history", "PLATFORM_OWNER")).status).toBe(200);
    expect((await call("/cards/72/history", "SCHOOL_ADMIN")).status).toBe(404);
    for (const role of ["TEACHER", "ACCOUNTANT", "PARENT", "STUDENT", "PARTNER"]) {
      expect([403, 404]).toContain((await call("/students/11/identification-methods?schoolId=1", role)).status);
      expect([403, 404]).toContain((await call("/cards/71/history", role)).status);
    }
    expect((await call("/students/11/identification-methods?schoolId=2", "SCHOOL_ADMIN")).status).toBe(404);
  });

  it("blocks unpaid legacy replacement rather than bypassing the replacement request", async () => {
    const response = await call("/cards/71/replace", "PLATFORM_OWNER", "POST", { uid: "replacement-card" });
    expect(response.status,await response.clone().text()).toBe(409);
    const registration = poolMock.client.query.mock.calls.find(([sql]) => sql.includes("INSERT INTO nfc_cards"));
    expect(registration).toBeUndefined();
  });

  it("denies Platform Owner school attendance and biometric-setting mutations while preserving school-admin access", async () => {
    const attendance = { schoolId: 1, studentId: 11, eventType: "SCHOOL_ENTRY", occurredAt: "2025-02-03T08:30:00Z", status: "LATE", reason: "Late arrival" };
    expect((await call("/school/attendance/manual", "PLATFORM_OWNER", "POST", attendance)).status).toBe(404);
    expect((await call("/school/students/11/identification-policy", "PLATFORM_OWNER", "PUT", {
      schoolId: 1, policy: "BIOMETRIC_ONLY",
    })).status).toBe(404);
    expect((await call("/students/11/biometric-enrollments?schoolId=1", "PLATFORM_OWNER", "POST", {
      provider: "vendor", enrollmentReference: "owner-enrollment",
    })).status).toBe(404);
    expect((await call("/school/attendance/manual", "SCHOOL_ADMIN", "POST", attendance)).status).toBe(201);
  });
});