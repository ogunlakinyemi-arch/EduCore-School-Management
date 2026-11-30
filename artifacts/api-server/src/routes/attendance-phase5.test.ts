import express from "express";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type AttendanceEvent = {
  id: number;
  schoolId: number;
  studentId: number;
  deviceId: number;
  eventType: string;
  occurredAt: string;
  identificationMethod?: string;
  schoolClassId?: number | null;
  cardId?: number | null;
};

const state = vi.hoisted(() => ({
  events: [] as AttendanceEvent[],
  nextEventId: 1,
  credential: {
    identifier: "gate-a",
    secret: "correct-secret",
    schoolId: 10,
    deviceId: 100,
    status: "ACTIVE",
    deviceStatus: "ACTIVE",
    configured: true,
  },
  student: { id: 501, schoolId: 10, status: "ACTIVE" },
  cards: [{ id: 700, uid: "CARD-A", schoolId: 10, studentId: 501, status: "ACTIVE" }] as Array<{
    id: number; uid: string; schoolId: number; studentId: number | null; status: string;
  }>,
  policy: "NFC_ONLY",
  biometricEnrollments: [] as Array<Record<string, unknown>>,
  duplicateSeconds: 60,
  studentClassId: 200,
  deviceClassId: 200,
  currentStudent: {
    studentId: 501,
    studentName: "Tomi Adeyemi",
    className: "JSS1",
    section: "A",
    academicSession: "2025/2026",
    term: "First Term",
  } as Record<string, unknown>,
  notifications: [] as Array<Record<string, unknown>>,
  discrepancies: [] as Array<Record<string, unknown>>,
}));

const poolMock = vi.hoisted(() => {
  const result = (rows: any[]) => ({ rows, rowCount: rows.length });
  const query = vi.fn(async (text: string, values: unknown[] = []) => {
    if (text.includes("FROM school_subscription_manual_locks")) return result([]);
    if (text.includes("FROM device_credentials")) {
      const identifier = String(values[0]);
      const c = state.credential;
      if (identifier !== c.identifier || c.status !== "ACTIVE") return result([]);
      return result([{
        credentialId: 1,
        deviceId: c.deviceId,
        schoolId: c.schoolId,
        secretHash: createHash("sha256").update(c.secret).digest("hex"),
        deviceStatus: c.deviceStatus,
      }]);
    }
    if (text.includes("FROM platform_devices WHERE id")) {
      return result(state.credential.configured && state.credential.deviceStatus === "ACTIVE" ? [{ "?column?": 1 }] : []);
    }
    if (text.includes("UPDATE device_credentials") || text.includes("UPDATE platform_devices")) return result([]);
    if (text.includes("FROM students WHERE id=$1 AND school_id=$2")) {
      return result(state.student.id === Number(values[0]) && state.student.schoolId === Number(values[1]) &&
        state.student.status === "ACTIVE" ? [{ id: state.student.id }] : []);
    }
    if (text.includes("FROM student_identification_policies")) {
      return result(state.policy === "NFC_ONLY" ? [] : [{ policy: state.policy }]);
    }
    if (text.includes("FROM nfc_cards")) {
      const card = state.cards.find((candidate) =>
        candidate.uid === String(values[0]) && candidate.schoolId === Number(values[1]) &&
        candidate.studentId != null && candidate.status === "ACTIVE");
      return result(card ? [{ id: card.id, studentId: card.studentId }] : []);
    }
    if (text.includes("FROM biometric_enrollments")) {
      const enrollment = state.biometricEnrollments.find((candidate) =>
        candidate.schoolId === Number(values[0]) && candidate.studentId === Number(values[1]) &&
        candidate.provider === values[2] && candidate.providerReference === values[3] &&
        candidate.status === "ACTIVE" && (candidate.deviceId == null || candidate.deviceId === Number(values[4])));
      return result(enrollment ? [{ id: enrollment.id }] : []);
    }
    if (text.includes("FROM student_class_assignments")) {
      return result(state.studentClassId === null ? [] : [{
        classId: state.studentClassId,
        deviceClassId: state.deviceClassId,
      }]);
    }
    if (text.includes("FROM attendance_settings")) return result([{ seconds: state.duplicateSeconds }]);
    throw new Error(`Unhandled pool query: ${text}`);
  });

  const client = {
    query: vi.fn(async (text: string, values: unknown[] = []) => {
      if (text.includes("SELECT metadata FROM audit_logs") || text.includes("terminalDirection") ||
          text.includes("UPDATE attendance_discrepancies")) return result([]);
      if (text.includes('event_type AS "eventType",occurred_at AS "occurredAt"')) {
        return result(state.events.filter(e=>e.schoolId===Number(values[0]) && e.studentId===Number(values[1]))
          .sort((a,b)=>new Date(b.occurredAt).getTime()-new Date(a.occurredAt).getTime()).slice(0,1));
      }
      if (text.includes("FROM school_subscription_manual_locks")) return result([]);
      if (text.includes("SELECT nc.id FROM nfc_cards nc")) {
        const card = state.cards.find(c => c.id === Number(values[0]) && c.schoolId === Number(values[1])
          && c.studentId === Number(values[2]) && c.status === "ACTIVE");
        return result(card ? [{ id: card.id }] : []);
      }
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text) || text.includes("pg_advisory_xact_lock")) {
        return result([]);
      }
      if (text.startsWith("WITH missing AS")) return result([]);
      if (text.includes("FROM platform_devices d JOIN device_credentials c")) {
        const credential = state.credential;
        return result(credential.status === "ACTIVE" && credential.deviceStatus === "ACTIVE" &&
          credential.configured && Number(values[0]) === credential.deviceId &&
          Number(values[1]) === credential.schoolId && Number(values[2]) === 1 ? [{ "?column?": 1 }] : []);
      }
      if (text.includes("FROM students st") && text.includes("student_class_assignments")) {
        return result(state.student.status === "ACTIVE" &&
          state.student.id === Number(values[1]) && state.student.schoolId === Number(values[0])
          ? [{ ...state.currentStudent }]
          : []);
      }
      if (text.includes("SELECT EXISTS(") && text.includes("attendance_events")) {
        const [, studentId, occurredAt] = values;
        const time = new Date(String(occurredAt)).getTime();
        const hasPriorEntry = state.events.some((event) =>
          event.studentId === Number(studentId) && event.eventType === "SCHOOL_ENTRY" &&
          new Date(event.occurredAt).getTime() <= time);
        return result([{ present: hasPriorEntry }]);
      }
      if (text.includes("INSERT INTO attendance_discrepancies")) {
        const [schoolId, studentId, attendanceEventId, discrepancyType, details] = values;
        const record = { id: state.discrepancies.length + 1, schoolId, studentId, attendanceEventId, discrepancyType, details };
        state.discrepancies.push(record);
        return result([{ id: record.id }]);
      }
      if (text.includes("INSERT INTO attendance_notification_events")) {
        if (text.includes("FROM unnest(ARRAY['SCHOOL_ENTRY'")) {
          const [schoolId, eventId, studentId, eventType] = values;
          if (eventType === "SCHOOL_ENTRY" || eventType === "SCHOOL_EXIT") {
            state.notifications.push({ schoolId, attendanceEventId: eventId, notificationType: eventType, channel: "IN_APP", status: "PENDING", studentId });
          }
        } else if (text.includes("'ATTENDANCE_DISCREPANCY'")) {
          const [schoolId, eventId, discrepancyId, payload] = values;
          state.notifications.push({ schoolId, attendanceEventId: eventId, discrepancyId, notificationType: "ATTENDANCE_DISCREPANCY", channel: "IN_APP", status: "PENDING", payload });
        }
        return result([]);
      }
      if (text.includes("FROM attendance_events")) {
        const [schoolId, studentId, deviceId, eventType, occurredAt, seconds] = values;
        const center = new Date(String(occurredAt)).getTime();
        const windowMs = Number(seconds) * 1000;
        return result(state.events.filter((event) =>
          event.schoolId === Number(schoolId) && event.studentId === Number(studentId) &&
          event.deviceId === Number(deviceId) && event.eventType === eventType &&
          Math.abs(new Date(event.occurredAt).getTime() - center) <= windowMs
        ).map((event) => ({ id: event.id })));
      }
      if (text.includes("INSERT INTO attendance_events")) {
        const [schoolId, studentId, deviceId, cardId, classId, method, eventType, _date, occurredAt] = values;
        const event: AttendanceEvent = {
          id: state.nextEventId++,
          schoolId: Number(schoolId),
          studentId: Number(studentId),
          deviceId: Number(deviceId),
          eventType: String(eventType),
          occurredAt: String(occurredAt),
          identificationMethod: String(method),
          schoolClassId: classId == null ? null : Number(classId),
          cardId: cardId == null ? null : Number(cardId),
        };
        state.events.push(event);
        return result([{
          id: event.id, schoolId: event.schoolId, studentId: event.studentId,
          deviceId: event.deviceId, eventType: event.eventType,
          identificationMethod: String(method), status: "PRESENT", result: "ACCEPTED",
          occurredAt: event.occurredAt, createdAt: event.occurredAt,
        }]);
      }
      // Attendance schedules now read retained governance snapshots. No snapshot
      // is the explicit default-policy fixture, not an unhandled database error.
      if (text.includes('AS "effectiveAt" FROM audit_logs')) return {rows: [], rowCount: 0};
      throw new Error(`Unhandled client query: ${text}`);
    }),
    release: vi.fn(),
  };
  return { query, connect: vi.fn(async () => client), client };
});

vi.mock("@workspace/db", () => ({ pool: poolMock }));
// These device/identity regression cases do not exercise financial eligibility.
vi.mock("../services/subscription-enforcement", async original => ({
  ...await original<typeof import("../services/subscription-enforcement")>(),
  assertSubscriptionAccess: vi.fn(async () => {}),
}));
vi.mock("../services/student-nfc-payment-evidence", () => ({
  assertVerifiedStudentNfcPayment: vi.fn(async () => {}),
}));

import attendanceRouter from "./attendance";
import { AuthError } from "../middlewares/auth";

const app = express();
app.use(express.json());
app.use(attendanceRouter);
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (error instanceof AuthError) return res.status(error.statusCode).json({ error: error.message });
  return res.status(500).json({ error: error instanceof Error ? error.message : "Internal Server Error" });
});

let server: ReturnType<typeof app.listen>;
let baseUrl: string;

async function request(body: Record<string, unknown>, credential = "gate-a.correct-secret") {
  return fetch(`${baseUrl}/device/attendance/events`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-device-credential": credential },
    body: JSON.stringify(body),
  });
}

function event(overrides: Record<string, unknown> = {}) {
  return {
    studentId: 501,
    eventType: "SCHOOL_ENTRY",
    identificationMethod: "NFC",
    nfcUid: "CARD-A",
    occurredAt: new Date().toISOString(),
    ...overrides,
  };
}

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address && typeof address !== "string") baseUrl = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });
});


afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

beforeEach(() => {
  state.events.length = 0;
  state.nextEventId = 1;
  state.credential.status = "ACTIVE";
  state.credential.deviceStatus = "ACTIVE";
  state.credential.configured = true;
  state.credential.deviceId = 100;
  state.credential.schoolId = 10;
  state.student = { id: 501, schoolId: 10, status: "ACTIVE" };
  state.cards = [{ id: 700, uid: "CARD-A", schoolId: 10, studentId: 501, status: "ACTIVE" }];
  state.policy = "NFC_ONLY";
  state.biometricEnrollments.length = 0;
  state.duplicateSeconds = 60;
  state.studentClassId = 200;
  state.deviceClassId = 200;
  state.currentStudent = {
    studentId: 501,
    studentName: "Tomi Adeyemi",
    className: "JSS1",
    section: "A",
    academicSession: "2025/2026",
    term: "First Term",
  };
  state.notifications.length = 0;
  state.discrepancies.length = 0;
});

describe("Phase 5 device attendance behavior", () => {
  it("recognizes an unchanged card across readers but suppresses repeated same-day gate state",async()=>{
    const before=JSON.stringify(state.cards);
    for(const deviceId of [100,101,102]) {
      state.credential.deviceId=deviceId;
      const response = await request(event());
      expect(response.status, await response.clone().text()).toBe(deviceId===100?201:409);
    }
    expect(state.events.map(e=>e.deviceId)).toEqual([100]);
    expect(JSON.stringify(state.cards)).toBe(before);
  });
  it.each(["inactive","unlinked"])("rejects scans after a reader becomes %s without changing the Student card",async change=>{
    if(change==="inactive") state.credential.deviceStatus="INACTIVE";
    else state.credential.configured=false;
    expect((await request(event())).status).toBe(401);
    expect(state.events).toHaveLength(0);
    expect(state.cards[0]!.status).toBe("ACTIVE");
  });
  it("rejects a School A card on a currently authenticated School B reader",async()=>{
    state.credential.schoolId=20;
    expect((await request(event())).status).toBe(403);
    expect(state.events).toHaveLength(0);
  });
  it.each([{schoolId:20},{deviceId:999},{studentId:999}])("rejects manipulated scan identifiers %j",async identifiers=>{
    expect((await request(event(identifiers))).status).toBe(403);
    expect(state.events).toHaveLength(0);
  });
  it("mounts credential-only device ingestion before the blanket Clerk auth router", () => {
    const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    expect(source.indexOf("router.use(attendanceRouter);")).toBeGreaterThan(0);
    expect(source.indexOf("router.use(attendanceRouter);")).toBeLessThan(source.indexOf("router.use(authRouter);"));
  });
  it("rejects missing and invalid device credentials", async () => {
    const missing = await fetch(`${baseUrl}/device/attendance/events`, { method: "POST" });
    expect(missing.status).toBe(401);
    expect((await request(event(), "gate-a.wrong-secret")).status).toBe(401);
  });

  it("rejects inactive credentials, blocked/replaced devices, and unconfigured devices", async () => {
    state.credential.status = "INACTIVE";
    expect((await request(event())).status).toBe(401);
    state.credential.status = "ACTIVE";
    state.credential.configured = false;
    expect((await request(event())).status).toBe(401);
    state.credential.configured = true;
    for (const deviceStatus of ["INACTIVE", "BLOCKED", "REPLACED", "UNKNOWN"]) {
      state.credential.deviceStatus = deviceStatus;
      expect((await request(event())).status).toBe(401);
    }
  });

  it("rejects students and cards from another school, including inactive cards", async () => {
    state.student.schoolId = 11;
    expect((await request(event())).status).toBe(404);
    state.student.schoolId = 10;
    state.cards[0].schoolId = 10;
    state.cards[0].status = "INACTIVE";
    expect((await request(event())).status).toBe(403);
    state.cards[0].status = "BLOCKED";
    expect((await request(event())).status).toBe(403);
    state.cards[0].status = "REPLACED";
    expect((await request(event())).status).toBe(403);
    state.cards[0].status = "ACTIVE";
    state.cards[0].studentId = 502;
    expect((await request(event())).status).toBe(403);
    expect((await request(event({ nfcUid: "UNKNOWN-UID" }))).status).toBe(403);
  });

  it("derives the student from an active same-school NFC UID when studentId is omitted", async () => {
    const response = await request(event({ studentId: undefined }));

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      studentId: 501,
      studentName: "Tomi Adeyemi",
      className: "JSS1",
      section: "A",
      status: "PRESENT",
    });
    expect(state.events[0]?.cardId).toBe(700);
  });

  it("rejects a supplied studentId that does not match the UID's student without recording attendance", async () => {
    const response = await request(event({ studentId: 502 }));

    expect(response.status).toBe(403);
    expect(state.events).toHaveLength(0);
    expect(state.notifications).toHaveLength(0);
  });

  it("does not resolve unbound employee or unassigned cards as students", async () => {
    state.cards[0].studentId = null;

    const response = await request(event({ studentId: undefined }));

    expect(response.status).toBe(403);
    expect(state.events).toHaveLength(0);
  });

  it("rejects an NFC card from another school without mutating attendance history", async () => {
    state.cards[0].schoolId = 11;

    const response = await request(event());

    expect(response.status).toBe(403);
    expect(state.events).toHaveLength(0);
    expect(state.notifications).toHaveLength(0);
    expect(state.discrepancies).toHaveLength(0);
  });

  it("accepts school entry and exit and queues their notifications", async () => {
    const entry = await request(event({ occurredAt: new Date(Date.now() - 120_000).toISOString() }));
    const exit = await request(event({
      eventType: "SCHOOL_EXIT",
      occurredAt: new Date(Date.now() - 1_000).toISOString(),
    }));
    expect(entry.status).toBe(201);
    expect(exit.status).toBe(201);
    expect(state.events.map(({ eventType }) => eventType)).toEqual(["SCHOOL_ENTRY", "SCHOOL_EXIT"]);
    expect(state.notifications.map(({ notificationType }) => notificationType)).toEqual(["SCHOOL_ENTRY", "SCHOOL_EXIT"]);
    expect(state.notifications.every(({ status, channel }) => status === "PENDING" && channel === "IN_APP")).toBe(true);
  });

  it("accepts classroom attendance only for the assigned current class", async () => {
    const matched = await request(event({ eventType: "CLASSROOM_ENTRY" }));
    expect(matched.status).toBe(201);
    expect(state.events[0].schoolClassId).toBe(200);

    state.events.length = 0;
    state.deviceClassId = 201;
    expect((await request(event({ eventType: "CLASSROOM_ENTRY" }))).status).toBe(403);
    expect(state.events).toHaveLength(0);
  });

  it("resolves the same active NFC card to the student's current record after a same-day class transfer", async () => {
    const firstTime = new Date(Date.now() - 30_000);
    const firstResponse = await request(event({ occurredAt: firstTime.toISOString() }));
    expect(firstResponse.status).toBe(201);
    expect(await firstResponse.json()).toMatchObject({
      studentId: 501,
      studentName: "Tomi Adeyemi",
      className: "JSS1",
      section: "A",
      academicSession: "2025/2026",
      term: "First Term",
      status: "PRESENT",
    });
    const originalEvent = { ...state.events[0] };
    expect(originalEvent.cardId).toBe(700);

    state.currentStudent = {
      studentId: 501,
      studentName: "Tomi Adeyemi",
      className: "JSS2",
      section: "B",
      academicSession: "2025/2026",
      term: "First Term",
    };
    const secondResponse = await request(event({
      studentId: undefined,
      eventType: "CLASSROOM_ENTRY",
      occurredAt: new Date(firstTime.getTime() + 61_000).toISOString(),
    }));

    expect(secondResponse.status).toBe(201);
    expect(await secondResponse.json()).toMatchObject({
      studentId: 501,
      studentName: "Tomi Adeyemi",
      className: "JSS2",
      section: "B",
      academicSession: "2025/2026",
      term: "First Term",
      status: "PRESENT",
    });
    expect(state.events).toHaveLength(2);
    expect(state.events.map((storedEvent) => storedEvent.cardId)).toEqual([700, 700]);
    expect(state.events[0]).toEqual(originalEvent);
  });

  it("suppresses a rolling-window classroom duplicate, then accepts after the window", async () => {
    const firstTime = new Date(Date.now() - 30_000);
    expect((await request(event({ eventType:"CLASSROOM_ENTRY",occurredAt: firstTime.toISOString() }))).status).toBe(201);
    expect((await request(event({ eventType:"CLASSROOM_ENTRY",occurredAt: new Date(firstTime.getTime() + 30_000).toISOString() }))).status).toBe(409);
    expect((await request(event({ eventType:"CLASSROOM_ENTRY",occurredAt: new Date(firstTime.getTime() + 61_000).toISOString() }))).status).toBe(201);
    expect(state.events).toHaveLength(2);
  });

  it("rejects biometric attendance without a valid enrollment", async () => {
    state.policy = "NFC_AND_BIOMETRIC";
    const response = await request(event({
      identificationMethod: "FINGERPRINT",
      matchResult: "MATCH",
      provider: "device-vendor",
      providerReference: "missing-enrollment",
      nfcUid: undefined,
    }));
    expect(response.status).toBe(403);
    expect(state.events).toHaveLength(0);
  });

  it("still requires studentId for fingerprint attendance", async () => {
    const response = await request(event({
      studentId: undefined,
      identificationMethod: "FINGERPRINT",
      matchResult: "MATCH",
      provider: "device-vendor",
      providerReference: "enrollment-501",
      nfcUid: undefined,
    }));

    expect(response.status).toBe(400);
    expect(state.events).toHaveLength(0);
  });

  it("accepts fingerprint attendance with an active device-compatible enrollment", async () => {
    state.policy = "NFC_AND_BIOMETRIC";
    state.biometricEnrollments.push({
      id: 900, schoolId: 10, studentId: 501, provider: "device-vendor",
      providerReference: "enrollment-501", deviceId: 100, status: "ACTIVE",
    });
    const response = await request(event({
      identificationMethod: "FINGERPRINT",
      matchResult: "MATCH",
      provider: "device-vendor",
      providerReference: "enrollment-501",
      nfcUid: undefined,
    }));
    expect(response.status).toBe(201);
    expect(state.events).toHaveLength(1);
    expect(state.events[0].identificationMethod).toBe("FINGERPRINT");
  });

  it("reconciles an exit without a prior school entry", async () => {
    const response = await request(event({ eventType: "SCHOOL_EXIT" }));
    expect(response.status).toBe(201);
    expect(state.discrepancies).toHaveLength(1);
    expect(state.discrepancies[0]).toMatchObject({
      schoolId: 10, studentId: 501, attendanceEventId: 1, discrepancyType: "EXIT_WITHOUT_ENTRY",
    });
    expect(state.notifications).toContainEqual(expect.objectContaining({
      attendanceEventId: 1,
      notificationType: "ATTENDANCE_DISCREPANCY",
      status: "PENDING",
    }));
  });
});