import { readAttendanceSchedule, attendanceDayOpen, schoolClock, schoolLocalTimeInstant, type AttendanceDb } from "./attendance-schedule";
import { attendanceCalendarEligibility } from "./attendance-calendar";
import { effectiveAttendanceStatusSql } from "./attendance-cutoff-security";

export async function attendanceClosureSummary(db: AttendanceDb, schoolId: number, date: string) {
  const { schedule, revision } = await readAttendanceSchedule(db, schoolId);
  const cutoffAt = schoolLocalTimeInstant(date, "10:00", schedule.timezone);
  const calendar = await attendanceCalendarEligibility(db, schoolId, date);
  const weekday = schoolClock(cutoffAt, schedule.timezone).weekday;
  const dayOpen = attendanceDayOpen(schedule, date, weekday);
  const exemptStudents = schedule.exemptions.filter(e => e.from <= date && e.to >= date).map(e => e.studentId);
  const exemptTeachers = schedule.staffExemptions.filter(e => e.from <= date && e.to >= date).map(e => e.employeeId);
  const row = (await db.query(`WITH roster AS (
    SELECT id,'STUDENT' AS kind FROM students WHERE school_id=$1 AND upper(status)='ACTIVE'
      AND created_at<=$3 AND (admission_date IS NULL OR admission_date<=$2::date)
      AND NOT(id=ANY($4::int[])) AND $6::boolean
    UNION ALL
    SELECT id,'TEACHER' FROM employees WHERE school_id=$1 AND employment_status='ACTIVE'
      AND upper(employee_type)='TEACHER' AND created_at<=$3 AND (date_employed IS NULL OR date_employed<=$2::date)
      AND NOT(id=ANY($5::int[])) AND $7::boolean
    ), states AS (
      SELECT r.*,EXISTS(SELECT 1 FROM attendance_events e WHERE e.school_id=$1 AND e.event_date=$2
        AND ((r.kind='STUDENT' AND e.student_id=r.id) OR (r.kind='TEACHER' AND e.employee_id=r.id))
        AND e.result='ACCEPTED' AND e.event_type='SCHOOL_ENTRY'
        AND e.identification_method<>'AUTOMATIC_CUTOFF' AND e.occurred_at<=$3
        AND ${effectiveAttendanceStatusSql("e")} IN ('PRESENT','LATE')) AS present
      FROM roster r
    )
    SELECT count(*) FILTER(WHERE kind='STUDENT')::int AS "expectedStudents",
      count(*) FILTER(WHERE kind='TEACHER')::int AS "expectedTeachers",
      count(*) FILTER(WHERE kind='STUDENT' AND present)::int AS "presentStudents",
      count(*) FILTER(WHERE kind='TEACHER' AND present)::int AS "presentTeachers",
      (SELECT count(*)::int FROM attendance_events e WHERE e.school_id=$1 AND e.event_date=$2
        AND e.identification_method='AUTOMATIC_CUTOFF' AND e.student_id IS NOT NULL) AS "automaticallyAbsentStudents",
      (SELECT count(*)::int FROM attendance_events e WHERE e.school_id=$1 AND e.event_date=$2
        AND e.identification_method='AUTOMATIC_CUTOFF' AND e.employee_id IS NOT NULL) AS "automaticallyAbsentTeachers",
      (SELECT count(*)::int FROM attendance_corrections c JOIN attendance_events e
        ON e.id=c.attendance_event_id AND e.school_id=c.school_id
        WHERE e.school_id=$1 AND e.event_date=$2 AND e.identification_method='AUTOMATIC_CUTOFF') AS corrections,
      (SELECT count(*)::int FROM audit_logs a JOIN attendance_events e ON e.id=a.record_id AND e.school_id=a.school_id
        WHERE e.school_id=$1 AND e.event_date=$2 AND a.module='Attendance'
          AND a.event_type='ATTENDANCE_CUTOFF_OFFLINE_RECONCILED') AS "offlineReconciliations"
    FROM states`, [schoolId, date, cutoffAt, exemptStudents, exemptTeachers,
    dayOpen && calendar.students, dayOpen && calendar.teachers])).rows[0];
  const closure = (await db.query(`SELECT metadata,"timestamp" AS "closedAt" FROM audit_logs
    WHERE school_id=$1 AND module='Attendance' AND event_type='ATTENDANCE_DAY_CLOSED'
      AND metadata->>'date'=$2 ORDER BY id LIMIT 1`, [schoolId, date])).rows[0];
  const deliveries = (await db.query(`SELECT d.channel,d.status,COALESCE(d.error_code,'') AS reason,count(*)::int AS count
    FROM communication_deliveries d JOIN communication_notifications n ON n.id=d.notification_id
    JOIN attendance_events e ON n.school_id=e.school_id AND n.event_key='attendance:'||e.school_id||':'||e.id||':ABSENT'
    WHERE e.school_id=$1 AND e.event_date=$2 AND e.identification_method='AUTOMATIC_CUTOFF'
    GROUP BY d.channel,d.status,d.error_code ORDER BY d.channel,d.status,d.error_code`, [schoolId, date])).rows;
  return {
    schoolId, date, timezone: schedule.timezone, cutoffAt: cutoffAt.toISOString(), revision,
    enabled: schedule.automaticClosureEnabled,
    eligibleSchoolDay: dayOpen && (calendar.students || calendar.teachers),
    closedAt: closure?.closedAt ? new Date(closure.closedAt).toISOString() : null,
    expectedStudents: Number(closure?.metadata?.expectedStudents ?? row?.expectedStudents ?? 0),
    expectedTeachers: Number(closure?.metadata?.expectedTeachers ?? row?.expectedTeachers ?? 0),
    // Freeze the closure's original evidence rather than rewriting history when
    // a later transfer, leave edit or deactivation changes today's roster.
    presentStudents: Number(closure?.metadata?.presentStudents ?? row?.presentStudents ?? 0),
    presentTeachers: Number(closure?.metadata?.presentTeachers ?? row?.presentTeachers ?? 0),
    automaticallyAbsentStudents: Number(row?.automaticallyAbsentStudents ?? 0),
    automaticallyAbsentTeachers: Number(row?.automaticallyAbsentTeachers ?? 0),
    corrections: Number(row?.corrections ?? 0), offlineReconciliations: Number(row?.offlineReconciliations ?? 0),
    deliveries,
  };
}

export async function recordAttendanceDayClosure(db: AttendanceDb, schoolId: number, date: string) {
  // Caller holds the school/day advisory lock, shared by every assessment worker/page.
  const prior = (await db.query(`SELECT 1 FROM audit_logs WHERE school_id=$1 AND module='Attendance'
    AND event_type='ATTENDANCE_DAY_CLOSED' AND metadata->>'date'=$2 LIMIT 1`, [schoolId, date])).rows[0];
  if (prior) return;
  const summary = await attendanceClosureSummary(db, schoolId, date);
  await db.query(`INSERT INTO audit_logs
    ("user",role,school_id,action,module,event_type,result,metadata)
    VALUES('Attendance scheduler','SYSTEM',$1,'Closed school-day attendance','Attendance',
      'ATTENDANCE_DAY_CLOSED','SUCCESS',$2::jsonb)`, [schoolId, JSON.stringify(summary)]);
}
