import { attendanceDayOpen, readAttendanceSchedule, schoolClock, schoolLocalTimeInstant, type AttendanceDb } from "./attendance-schedule";
import { createAutomaticAbsence, type AttendanceAbsenceNoticeQueue } from "./attendance-automatic-absence";
import { attendanceCalendarEligibility } from "./attendance-calendar";
import { effectiveAttendanceStatusSql } from "./attendance-cutoff-security";
import { recordAttendanceDayClosure } from "./attendance-closure-summary";

export type AttendanceReviewNotice = AttendanceAbsenceNoticeQueue;

/** Runs inside the caller's transaction; closure decisions use the saved school-local cutoff. */
export async function assessAttendanceDay(db: AttendanceDb, schoolId: number, now: Date,
  afterStudentId = 0, notify?: AttendanceReviewNotice, afterEmployeeId = 0) {
  await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))",
    [`attendance-schedule:${schoolId}`]);
  const { schedule: s, revision } = await readAttendanceSchedule(db, schoolId);
  const clock = schoolClock(now, s.timezone);
  const result = {
    date: clock.date, reviewed: 0, created: 0,
    automaticallyAbsentStudents: 0, automaticallyAbsentTeachers: 0,
    nextAfterStudentId: null as number | null, nextAfterEmployeeId: null as number | null,
  };
  if (!attendanceDayOpen(s, clock.date, clock.weekday)) return result;
  if (s.automaticClosureEnabled) await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))",
    [`academic-calendar:${schoolId}`]);
  const calendar = s.automaticClosureEnabled
    ? await attendanceCalendarEligibility(db, schoolId, clock.date) : { students: true, teachers: false };
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
    [`attendance-assessment:${schoolId}:${clock.date}`]);
  const cutoffAt = schoolLocalTimeInstant(clock.date, s.absenceAssessment, s.timezone);
  const students = calendar.students ? await db.query(`SELECT id,first_name AS "firstName",last_name AS "lastName" FROM students
    WHERE school_id=$1 AND UPPER(status)='ACTIVE' AND id>$2
      AND (NOT $3::boolean OR (created_at<=$4 AND (admission_date IS NULL OR admission_date<=$5::date)))
    ORDER BY id LIMIT 501`,
  [schoolId, afterStudentId, s.automaticClosureEnabled, cutoffAt, clock.date]) : { rows: [] };
  const page = students.rows.slice(0, 500);
  if (students.rows.length > 500) result.nextAfterStudentId = Number(page[499].id);
  for (const student of page) {
    const studentId = Number(student.id);
    if (!attendanceDayOpen(s, clock.date, clock.weekday, studentId)) continue;
    // Same subject/day lock as scanning; a simultaneous scan cannot race an
    // absence assessment. Re-read evidence only after acquiring it.
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      [`attendance-state:${schoolId}:${studentId}:${clock.date}`]);
    const events = (await db.query(`SELECT e.id,e.event_type AS "eventType",${effectiveAttendanceStatusSql("e")} AS status,
      e.identification_method AS method,e.occurred_at AS "occurredAt" FROM attendance_events e
      WHERE e.school_id=$1 AND e.student_id=$2 AND e.event_date=$3 AND e.result='ACCEPTED'
      ORDER BY e.occurred_at,e.id`, [schoolId, studentId, clock.date])).rows;
    const eligibleEvents = events.filter(e => !s.automaticClosureEnabled ||
      new Date(e.occurredAt).getTime() <= cutoffAt.getTime());
    result.reviewed++;
    const present = eligibleEvents.some(e => ["PRESENT", "LATE"].includes(e.status)
      && (s.automaticClosureEnabled ? e.eventType === "SCHOOL_ENTRY" : ["SCHOOL_ENTRY", "CLASSROOM_ENTRY"].includes(e.eventType)));
    // Device ingestion cannot create ABSENT/EXCUSED; either value is manual
    // or an authorized correction, even when original NFC provenance remains.
    const approvedAbsent = events.some(e => e.method !== "AUTOMATIC_CUTOFF" && ["ABSENT","EXCUSED"].includes(e.status));
    const manualPresent = events.some(e => e.method === "MANUAL" && ["PRESENT","LATE"].includes(e.status));
    const alreadyClosed = events.some(e => e.method === "AUTOMATIC_CUTOFF" && e.status === "ABSENT");
    const gates = eligibleEvents.filter(e => ["SCHOOL_ENTRY", "SCHOOL_EXIT"].includes(e.eventType)
      && ["PRESENT", "LATE"].includes(e.status));
    const lastGate = gates.at(-1);
    const entry = gates.find(e => e.eventType === "SCHOOL_ENTRY");
    const classroom = eligibleEvents.some(e => e.eventType === "CLASSROOM_ENTRY" && e.method !== "NFC_GATE_AUTO"
      && ["PRESENT", "LATE"].includes(e.status));
    // Late synchronized evidence can resolve only our own still-open reviews.
    // Approved/dismissed corrections are never reopened or overwritten.
    await db.query(`UPDATE attendance_discrepancies SET status='RESOLVED',resolved_at=NOW(),
      details=details || '{"resolution":"Later attendance evidence received; not a physical-presence guarantee"}'::jsonb
      WHERE school_id=$1 AND student_id=$2 AND status='OPEN'
        AND details->>'assessmentDate'=$3 AND details->>'source'='SCHOOL_SCHEDULE'
        AND ((discrepancy_type='ABSENCE_REVIEW' AND $4::boolean)
          OR (discrepancy_type='MISSING_TAG_OUT' AND $5::boolean)
          OR (discrepancy_type='SCHOOL_PRESENT_CLASS_MISSING' AND $6::boolean))`,
     [schoolId, studentId, clock.date, present || approvedAbsent || manualPresent,
      lastGate?.eventType === "SCHOOL_EXIT", classroom]);
    const kinds: Array<{ kind: string; eventId: number | null; note: string }> = [];
    if (s.automaticClosureEnabled && s.rules.absenceReview && clock.time >= s.absenceAssessment &&
        !present && !approvedAbsent && !manualPresent && !alreadyClosed) {
      const name = [student.firstName, student.lastName].filter(Boolean).join(" ").trim() || "Student";
      const created = await createAutomaticAbsence(db, { schoolId, studentId, date: clock.date,
        cutoffAt, timezone: s.timezone, scheduleRevision: revision, name,
        cutoffTime: s.absenceAssessment, notificationsEnabled: s.rules.notifications, notify });
      if (created !== null) result.automaticallyAbsentStudents++;
    }
    if (!s.automaticClosureEnabled && s.rules.absenceReview && clock.time >= s.absenceAssessment &&
        !present && !approvedAbsent && !manualPresent)
      kinds.push({ kind: "ABSENCE_REVIEW", eventId: null,
        note: "No arrival/classroom evidence received by assessment time. Offline data, exemption or a correction may be pending; physical absence is not proven." });
    const reviewStart = clock.weekday === 5 ? s.fridayMissingTagOut : s.missingTagOutStart;
    if (s.rules.missingTagOut && clock.time >= reviewStart && lastGate?.eventType === "SCHOOL_ENTRY")
      kinds.push({ kind: "MISSING_TAG_OUT", eventId: Number(lastGate.id),
        note: `Exit scan not recorded. Review window ${reviewStart}–${clock.weekday === 5 ? s.fridayMissingTagOut : s.missingTagOutEnd}; location is unknown, not absent.` });
    if (s.rules.classroomAnomalies && clock.time >= s.classroomDeadline && entry && !classroom && !approvedAbsent)
      kinds.push({ kind: "SCHOOL_PRESENT_CLASS_MISSING", eventId: Number(entry.id),
        note: "Gate entry exists without classroom evidence. Provisional NFC class presence is not teacher or biometric confirmation." });
    for (const item of kinds) {
      const key = `attendance-review:v1:${schoolId}:${studentId}:${clock.date}:${item.kind}`;
      const inserted = await db.query(`INSERT INTO attendance_discrepancies
        (school_id,student_id,attendance_event_id,discrepancy_type,status,details)
        SELECT $1,$2,$3,$4,'OPEN',$5::jsonb WHERE NOT EXISTS (
          SELECT 1 FROM attendance_discrepancies WHERE school_id=$1 AND student_id=$2
            AND discrepancy_type=$4 AND (details->>'assessmentDate'=$6 OR attendance_event_id=$3))
        ON CONFLICT DO NOTHING RETURNING id`,
      [schoolId, studentId, item.eventId, item.kind, JSON.stringify({
        source: "SCHOOL_SCHEDULE", assessmentDate: clock.date, revision, note: item.note, eventKey: key,
      }), clock.date]);
      if (!inserted.rows[0]) continue;
      result.created++;
      await db.query(`INSERT INTO audit_logs
        ("user",role,school_id,action,module,record_id,metadata)
        VALUES('Attendance scheduler','SYSTEM',$1,'Created attendance review','Attendance',$2,$3::jsonb)`,
      [schoolId, inserted.rows[0].id, JSON.stringify({ kind: item.kind, date: clock.date, revision })]);
      if (s.rules.notifications && notify) await notify(db, {
        schoolId, studentId, eventKey: key, subject: "Attendance needs review",
        body: item.note,
      });
    }
  }
  if (result.nextAfterStudentId !== null) return result;
  const teachers = calendar.teachers ? await db.query(`SELECT id,first_name AS "firstName",last_name AS "lastName"
    FROM employees WHERE school_id=$1 AND employment_status='ACTIVE'
      AND upper(employee_type)='TEACHER' AND id>$2 AND created_at<=$3
      AND (date_employed IS NULL OR date_employed<=$4::date) ORDER BY id LIMIT 501`,
  [schoolId, afterEmployeeId, cutoffAt, clock.date]) : { rows: [] };
  const teacherPage = teachers.rows.slice(0, 500);
  if (teachers.rows.length > 500) result.nextAfterEmployeeId = Number(teacherPage[499].id);
  for (const teacher of teacherPage) {
    const employeeId = Number(teacher.id);
    if (!attendanceDayOpen(s, clock.date, clock.weekday, undefined, employeeId)) continue;
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      [`attendance-state:${schoolId}:${employeeId}:${clock.date}`]);
    const events = (await db.query(`SELECT e.event_type AS "eventType",${effectiveAttendanceStatusSql("e")} AS status,
      e.identification_method AS method,e.occurred_at AS "occurredAt"
      FROM attendance_events e WHERE e.school_id=$1 AND e.employee_id=$2 AND e.event_date=$3
        AND e.result='ACCEPTED' ORDER BY e.occurred_at,e.id`, [schoolId, employeeId, clock.date])).rows;
    const eligibleEvents = events.filter(e => new Date(e.occurredAt).getTime() <= cutoffAt.getTime());
    const present = eligibleEvents.some(e => e.eventType === "SCHOOL_ENTRY" && ["PRESENT","LATE"].includes(e.status));
    const approvedAbsent = events.some(e => e.method !== "AUTOMATIC_CUTOFF" && ["ABSENT","EXCUSED"].includes(e.status));
    const manualPresent = events.some(e => e.method === "MANUAL" && ["PRESENT","LATE"].includes(e.status));
    const alreadyClosed = events.some(e => e.method === "AUTOMATIC_CUTOFF" && e.status === "ABSENT");
    result.reviewed++;
    if (s.rules.absenceReview && clock.time >= s.absenceAssessment &&
        !present && !approvedAbsent && !manualPresent && !alreadyClosed) {
      const name = [teacher.firstName, teacher.lastName].filter(Boolean).join(" ").trim() || "Teacher";
      const created = await createAutomaticAbsence(db, { schoolId, employeeId, date: clock.date,
        cutoffAt, timezone: s.timezone, scheduleRevision: revision, name,
        cutoffTime: s.absenceAssessment, notificationsEnabled: s.rules.notifications, notify });
      if (created !== null) result.automaticallyAbsentTeachers++;
    }
  }
  if (s.automaticClosureEnabled && s.rules.absenceReview && clock.time >= "10:00" &&
      (calendar.students || calendar.teachers) && result.nextAfterEmployeeId === null)
    await recordAttendanceDayClosure(db, schoolId, clock.date);
  return result;
}
