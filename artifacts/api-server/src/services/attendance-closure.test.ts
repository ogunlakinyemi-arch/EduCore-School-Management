import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { assessAttendanceDay } from "./attendance-assessment";
import { defaultAttendanceSchedule, schoolLocalTimeInstant, attendanceScheduleSchema } from "./attendance-schedule";
import { attendanceProofPayload, verifyAttendanceProof, checkAttendanceCutoff,
  reconcileCutoffFromOffline, automaticAbsenceNoticeCurrent } from "./attendance-cutoff-security";
import { attendanceCalendarEligibility } from "./attendance-calendar";

const at = (time: string) => new Date(`2026-11-30T${time}:00+01:00`);
function fixture() {
  const schedule = structuredClone(defaultAttendanceSchedule);
  schedule.automaticClosureEnabled = true;
  schedule.rules.classroomAnomalies = false;
  const students = [{ id: 11, firstName: "Ada", lastName: "Example" }, { id: 12, firstName: "Tayo", lastName: "Example" }];
  const teachers = [{ id: 21, firstName: "Teacher", lastName: "Example" }];
  const events: any[] = [];
  const audits: any[] = [];
  const keys = new Set<string>();
  const notices = vi.fn(async (_db: unknown, _notice: any) => {});
  let calendar = { inTerm: true, studentHoliday: false, teacherHoliday: false };
  const query = vi.fn(async (sql: string, values: any[] = []): Promise<{rows: any[]}> => {
    if (sql.includes("pg_advisory")) return { rows: [] };
    if (sql.includes('AS "effectiveAt"')) return { rows: [{ metadata: { schedule, revision: 3 } }] };
    if (sql.includes('AS "inTerm"')) return { rows: [calendar] };
    if (sql.includes("WITH roster AS")) return { rows: [{ expectedStudents: 2, expectedTeachers: 1 }] };
    if (sql.includes("FROM students") && sql.includes("id>$2")) return { rows: students.filter(s => s.id > values[1]) };
    if (sql.includes("FROM employees WHERE") && sql.includes("id>$2")) return { rows: teachers.filter(s => s.id > values[1]) };
    if (sql.includes("FROM attendance_events e") && sql.includes("AS status") && !sql.includes("JOIN")) {
      const isTeacher = sql.includes("e.employee_id=$2");
      return { rows: events.filter(e => e.schoolId === values[0] && (isTeacher ? e.employeeId : e.studentId) === values[1]) };
    }
    if (sql.includes("FROM attendance_events e") && sql.includes("ORDER BY e.occurred_at")) {
      const isTeacher = sql.includes("e.employee_id=$2");
      return { rows: events.filter(e => e.schoolId === values[0] && (isTeacher ? e.employeeId : e.studentId) === values[1]) };
    }
    if (sql.includes("INSERT INTO attendance_events")) {
      if (keys.has(values[5])) return { rows: [] };
      keys.add(values[5]);
      const e = { id: events.length + 101, schoolId: values[0], studentId: values[1], employeeId: values[2],
        date: values[3], occurredAt: values[4], method: "AUTOMATIC_CUTOFF", eventType: "SCHOOL_ENTRY", status: "ABSENT" };
      events.push(e);
      return { rows: [{ id: e.id }] };
    }
    if (sql.includes("INSERT INTO audit_logs")) {
      audits.push({ schoolId: values[0], metadata: JSON.parse(values.at(-1)), closure: sql.includes("'ATTENDANCE_DAY_CLOSED'") });
      return { rows: [] };
    }
    if (sql.includes("FROM audit_logs") && sql.includes("'ATTENDANCE_DAY_CLOSED'")) {
      const a = audits.find(a => a.closure && a.schoolId === values[0] && a.metadata.date === values[1]);
      return { rows: a ? [{ metadata: a.metadata, closedAt: at("10:00") }] : [] };
    }
    if (sql.includes("UPDATE attendance_discrepancies") || sql.includes("communication_deliveries")) return { rows: [] };
    throw new Error(`Unhandled SQL in closure fixture: ${sql}`);
  });
  return { db: { query }, query, schedule, students, teachers, events, audits, notices,
    setCalendar: (v: typeof calendar) => { calendar = v; } };
}

describe("automatic 10:00 closure with mocked transactions and no external delivery", () => {
  it("keeps legacy schedules review-only and validates fixed 10:00 activation", () => {
    const legacy: any = structuredClone(defaultAttendanceSchedule);
    delete legacy.automaticClosureEnabled; delete legacy.staffExemptions;
    expect(attendanceScheduleSchema.parse(legacy)).toMatchObject({ automaticClosureEnabled: false, staffExemptions: [] });
    expect(attendanceScheduleSchema.safeParse({ ...legacy, automaticClosureEnabled: true, absenceAssessment: "10:15" }).success).toBe(false);
  });
  it("does not close before 10:00; preserves entry before/exact cutoff and marks missing students/teachers absent", async () => {
    const f = fixture();
    f.events.push({ id: 1, schoolId: 1, studentId: 11, method: "NFC", eventType: "SCHOOL_ENTRY", status: "PRESENT", occurredAt: at("09:59") });
    expect((await assessAttendanceDay(f.db, 1, at("09:59"), 0, f.notices)).automaticallyAbsentStudents).toBe(0);
    expect(f.audits).toHaveLength(0);
    const result = await assessAttendanceDay(f.db, 1, at("10:00"), 0, f.notices);
    expect(result).toMatchObject({ automaticallyAbsentStudents: 1, automaticallyAbsentTeachers: 1 });
    expect(f.notices).toHaveBeenCalledTimes(2);
    expect(f.notices.mock.calls[0]?.[1]).toBeDefined();
    const studentNotice = (f.notices.mock.calls as any[]).find(c => c[1].studentId === 12)?.[1];
    expect(studentNotice.body).toContain("Tayo Example has been marked ABSENT");
    expect(studentNotice.channels).toEqual(["IN_APP", "SMS", "EMAIL", "PUSH", "TELEGRAM"]);
    expect(f.audits.filter(a => a.closure)).toHaveLength(1);
    expect(f.query.mock.calls.some(([, v]) => v?.[0] === "attendance-state:1:12:2026-11-30")).toBe(true);
  });
  it("does not count classroom-only evidence or post-cutoff entries as valid school entry", async () => {
    const f = fixture();
    f.events.push({ schoolId: 1, studentId: 11, method: "FINGERPRINT", eventType: "CLASSROOM_ENTRY", status: "PRESENT", occurredAt: at("09:00") },
      { schoolId: 1, studentId: 12, method: "NFC", eventType: "SCHOOL_ENTRY", status: "LATE", occurredAt: at("10:01") });
    expect((await assessAttendanceDay(f.db, 1, at("10:02"), 0, f.notices)).automaticallyAbsentStudents).toBe(2);
  });
  it("repeated execution uses stable unique decisions, one closure and one notification intent per person", async () => {
    const f = fixture();
    await assessAttendanceDay(f.db, 1, at("10:00"), 0, f.notices);
    await assessAttendanceDay(f.db, 1, at("10:01"), 0, f.notices);
    expect(f.events).toHaveLength(3);
    expect(f.notices).toHaveBeenCalledTimes(3);
    expect(f.audits.filter(a => a.closure)).toHaveLength(1);
    expect(f.query.mock.calls.find(([s]) => s.includes("INSERT INTO attendance_events"))?.[0])
      .toContain("ON CONFLICT (school_id,dedupe_key) DO NOTHING");
  });
  it("honors approved student and teacher leave, calendar holidays and closed weekdays", async () => {
    const f = fixture();
    f.schedule.exemptions = [{ studentId: 11, from: "2026-11-30", to: "2026-11-30", reason: "Approved leave" }];
    f.schedule.staffExemptions = [{ employeeId: 21, from: "2026-11-30", to: "2026-11-30", reason: "Non-working day" }];
    const r = await assessAttendanceDay(f.db, 1, at("10:00"), 0, f.notices);
    expect(r).toMatchObject({ automaticallyAbsentStudents: 1, automaticallyAbsentTeachers: 0 });
    const holiday = fixture();
    holiday.setCalendar({ inTerm: true, studentHoliday: true, teacherHoliday: true });
    expect((await assessAttendanceDay(holiday.db, 1, at("10:00"), 0, holiday.notices)).reviewed).toBe(0);
    expect(holiday.events).toHaveLength(0);
    const closed = fixture();
    closed.schedule.operatingDays = [2, 3, 4, 5];
    expect((await assessAttendanceDay(closed.db, 1, at("10:00"), 0, closed.notices)).reviewed).toBe(0);
    const breakDay = fixture();
    breakDay.setCalendar({ inTerm: false, studentHoliday: false, teacherHoliday: false });
    await assessAttendanceDay(breakDay.db, 1, at("10:00"), 0, breakDay.notices);
    expect(breakDay.events).toHaveLength(0);
  });
  it("does not overwrite approved manual absence, excusal or presence and honors notification off", async () => {
    const f = fixture();
    f.events.push({ schoolId: 1, studentId: 11, method: "MANUAL", status: "EXCUSED", eventType: "SCHOOL_ENTRY", occurredAt: at("09:00") });
    f.schedule.rules.notifications = false;
    await assessAttendanceDay(f.db, 1, at("10:00"), 0, f.notices);
    expect(f.events.filter(e => e.method === "AUTOMATIC_CUTOFF")).toHaveLength(2);
    expect(f.notices).not.toHaveBeenCalled();
  });
  it("scopes every absence and audit to its own school and handles school-local timezone cutoffs", async () => {
    const f = fixture();
    f.schedule.timezone = "America/New_York";
    const before = new Date("2026-11-30T14:59:00Z");
    const cutoff = new Date("2026-11-30T15:00:00Z");
    expect((await assessAttendanceDay(f.db, 2, before, 0, f.notices)).automaticallyAbsentStudents).toBe(0);
    await assessAttendanceDay(f.db, 2, cutoff, 0, f.notices);
    expect(f.events.every(e => e.schoolId === 2)).toBe(true);
    expect(f.audits.every(e => e.schoolId === 2)).toBe(true);
    expect(schoolLocalTimeInstant("2026-11-30", "10:00", "Africa/Lagos").toISOString()).toBe("2026-11-30T09:00:00.000Z");
    expect(schoolLocalTimeInstant("2026-07-01", "10:00", "America/New_York").toISOString()).toBe("2026-07-01T14:00:00.000Z");
  });
});

describe("late device cutoff security and immutable offline reconciliation", () => {
  const input = { schoolId: 1, deviceId: 5, studentId: 11, eventType: "SCHOOL_ENTRY", method: "NFC",
    occurredAt: at("09:59"), eventKey: "stable-event-001" };
  it("requires signed stable identity/timestamp evidence; tampering fails without weakening device authentication", () => {
    const payload = attendanceProofPayload(input);
    const sig = createHmac("sha256", "fixture-secret").update(payload).digest("hex");
    expect(verifyAttendanceProof(payload, sig, "fixture.fixture-secret")).toBe(true);
    for (const changed of [{ schoolId: 2 }, { deviceId: 6 }, { studentId: 12 }, { occurredAt: at("09:00") }, { eventKey: "different" }])
      expect(verifyAttendanceProof(attendanceProofPayload({ ...input, ...changed }), sig, "fixture.fixture-secret")).toBe(false);
    expect(verifyAttendanceProof(payload, sig, "fixture.wrong")).toBe(false);
    expect(verifyAttendanceProof(payload, undefined, "fixture.fixture-secret")).toBe(false);
  });
  it.each(["SCHOOL_ENTRY", "SCHOOL_AUTO", "CLASSROOM_ENTRY"])("rejects late NFC/biometric self-service %s after automatic absence", async eventType => {
    const db = { query: vi.fn(async () => ({ rows: [{ id: 101, cutoffAt: at("10:00"), status: "ABSENT" }] })) };
    await expect(checkAttendanceCutoff(db, { ...input, eventType, date: "2026-11-30", occurredAt: at("10:01"), trustedOfflineProof: true }))
      .rejects.toMatchObject({ statusCode: 409, eventType: "ATTENDANCE_CUTOFF_CLOSED" });
  });
  it("accepts only signed pre-cutoff entry for reconciliation; unsigned/classroom evidence cannot clear it", async () => {
    const db = { query: vi.fn(async () => ({ rows: [{ id: 101, cutoffAt: at("10:00"), status: "ABSENT" }] })) };
    const request = { ...input, date: "2026-11-30", trustedOfflineProof: true };
    expect(await checkAttendanceCutoff(db, request)).toBe(101);
    await expect(checkAttendanceCutoff(db, { ...request, trustedOfflineProof: false })).rejects.toThrow(/signed/);
    await expect(checkAttendanceCutoff(db, { ...request, eventType: "CLASSROOM_ENTRY" })).rejects.toThrow(/cutoff/);
    expect(db.query.mock.calls[0]).toBeDefined();
  });
  it("retains original absence and provider-acknowledged delivery history while cancelling only safe queued retries", async () => {
    const db = { query: vi.fn(async (_s: string, _v?: any[]) => ({ rows: [] })) };
    await reconcileCutoffFromOffline(db, { schoolId: 1, absenceId: 101, evidenceEventId: 202, deviceId: 5 });
    expect(db.query.mock.calls.map(c => c[0]).join("\n")).not.toMatch(/UPDATE attendance_events|DELETE /);
    expect(db.query.mock.calls[0][0]).toContain("WHERE NOT EXISTS");
    expect(db.query.mock.calls[1][0]).toContain("d.provider_acknowledged_at IS NULL");
    expect(db.query.mock.calls[1][1]).toEqual([1, "attendance:1:101:ABSENT"]);
  });
  it("preserves admin corrections and prevents stale automatic notices at retry dispatch", async () => {
    const db = { query: vi.fn(async () => ({ rows: [{ id: 101, cutoffAt: at("10:00"), status: "PRESENT", method: "AUTOMATIC_CUTOFF" }] })) };
    expect(await checkAttendanceCutoff(db, { ...input, date: "2026-11-30", occurredAt: at("10:01"), trustedOfflineProof: false })).toBeNull();
    expect(await automaticAbsenceNoticeCurrent(db, 1, "attendance:1:101:ABSENT")).toBe(false);
  });
  it("fails closed without an approved saved term and checks audience-specific holiday ranges", async () => {
    const db = { query: vi.fn(async (_sql: string, _v?: any[]) => ({ rows: [] })) };
    expect(await attendanceCalendarEligibility(db, 1, "2026-11-30")).toEqual({ students: false, teachers: false });
    expect(db.query.mock.calls[0][0]).toContain("c.category IN ('HOLIDAY','MID_TERM_BREAK')");
    expect(db.query.mock.calls[0][1]).toEqual([1, "2026-11-30"]);
  });
});
