import type { AttendanceDb } from "./attendance-schedule";

export type AttendanceAbsenceNotice = {
  schoolId: number;
  studentId?: number;
  employeeId?: number;
  eventKey: string;
  subject: string;
  body: string;
  link?: string;
  channels?: Array<"IN_APP" | "SMS" | "PUSH" | "EMAIL" | "TELEGRAM">;
};

export type AttendanceAbsenceNoticeQueue = (
  db: AttendanceDb,
  input: AttendanceAbsenceNotice,
) => Promise<void>;

export async function createAutomaticAbsence(db: AttendanceDb, input: {
  schoolId: number;
  studentId?: number;
  employeeId?: number;
  date: string;
  cutoffAt: Date;
  timezone: string;
  scheduleRevision: number;
  name: string;
  cutoffTime: string;
  notificationsEnabled: boolean;
  notify?: AttendanceAbsenceNoticeQueue;
}): Promise<number | null> {
  const studentId = input.studentId ?? null;
  const employeeId = input.employeeId ?? null;
  if ((studentId === null) === (employeeId === null)) {
    throw new TypeError("Exactly one attendance subject is required");
  }
  const subjectType = studentId === null ? "TEACHER" : "STUDENT";
  const subjectId = studentId ?? employeeId!;
  const key = `attendance-auto-absence:v1:${input.schoolId}:${subjectType}:${subjectId}:${input.date}`;
  const inserted = await db.query(`INSERT INTO attendance_events
      (school_id,student_id,employee_id,identification_method,event_type,result,attendance_status,event_date,
       occurred_at,reason,actor_user_id,dedupe_key,school_class_id,section_snapshot)
    VALUES($1,$2,$3,'AUTOMATIC_CUTOFF','SCHOOL_ENTRY','ACCEPTED','ABSENT',$4,$5,
      'Automatically marked absent at the configured school-local attendance cutoff',NULL,$6,
      CASE WHEN $2::int IS NULL THEN NULL ELSE (
        SELECT a.school_class_id FROM student_class_assignments a
         WHERE a.school_id=$1 AND a.student_id=$2 AND a.status='ACTIVE' AND a.is_current=true
           AND a.created_at<=$5 AND (a.start_date IS NULL OR a.start_date<=$4::date)
           AND (a.end_date IS NULL OR a.end_date>=$4::date)
         ORDER BY a.created_at DESC,a.id DESC LIMIT 1
      ) END,
      CASE WHEN $2::int IS NULL THEN NULL ELSE (
        SELECT a.section FROM student_class_assignments a
         WHERE a.school_id=$1 AND a.student_id=$2 AND a.status='ACTIVE' AND a.is_current=true
           AND a.created_at<=$5 AND (a.start_date IS NULL OR a.start_date<=$4::date)
           AND (a.end_date IS NULL OR a.end_date>=$4::date)
         ORDER BY a.created_at DESC,a.id DESC LIMIT 1
      ) END)
    ON CONFLICT (school_id,dedupe_key) DO NOTHING
    RETURNING id`, [
    input.schoolId, studentId, employeeId, input.date, input.cutoffAt, key,
  ]);
  const row = inserted.rows[0];
  if (!row) return null;
  const eventId = Number(row.id);
  await db.query(`INSERT INTO audit_logs
      ("user",role,school_id,action,module,record_id,event_type,result,metadata)
    VALUES('Attendance scheduler','SYSTEM',$1,'Automatically marked absent at attendance cutoff',
      'Attendance',$2,'ATTENDANCE_AUTOMATIC_ABSENCE','SUCCESS',$3::jsonb)`,
  [input.schoolId, eventId, JSON.stringify({
    subjectType, subjectId, studentId, employeeId, date: input.date,
    cutoffAt: input.cutoffAt.toISOString(), timezone: input.timezone,
    scheduleRevision: input.scheduleRevision, source: "SCHOOL_SCHEDULE",
  })]);
  if (input.notificationsEnabled && input.notify) {
    await input.notify(db, {
      schoolId: input.schoolId,
      ...(studentId === null ? { employeeId: employeeId! } : { studentId }),
      eventKey: `attendance:${input.schoolId}:${eventId}:ABSENT`,
      subject: subjectType === "TEACHER" ? "Teacher absence recorded" : "Attendance alert",
      body: `Attendance Alert: ${input.name} has been marked ABSENT today because no valid school-entry attendance was recorded by ${input.cutoffTime}. Please contact the school if you need clarification.`,
      channels: ["IN_APP", "SMS", "EMAIL", "PUSH", "TELEGRAM"],
    });
  }
  return eventId;
}
