import type { AttendanceDb } from "./attendance-schedule";

/** No calendar guess: an approved saved term and audience-specific holiday check are required. */
export async function attendanceCalendarEligibility(db: AttendanceDb, schoolId: number, date: string) {
  const row = (await db.query(`SELECT
    EXISTS(SELECT 1 FROM academic_terms t JOIN academic_sessions s
      ON s.id=t.academic_session_id AND s.school_id=t.school_id
      WHERE t.school_id=$1 AND t.status='ACTIVE' AND s.status='ACTIVE'
        AND $2::date BETWEEN t.start_date AND t.end_date
        AND $2::date BETWEEN s.start_date AND s.end_date) AS "inTerm",
    EXISTS(SELECT 1 FROM school_calendar_events c WHERE c.school_id=$1 AND c.status='ACTIVE'
      AND c.category IN ('HOLIDAY','MID_TERM_BREAK')
      AND $2::date BETWEEN c.start_date AND COALESCE(c.end_date,c.start_date)
      AND 'STUDENT'=ANY(c.audience)) AS "studentHoliday",
    EXISTS(SELECT 1 FROM school_calendar_events c WHERE c.school_id=$1 AND c.status='ACTIVE'
      AND c.category IN ('HOLIDAY','MID_TERM_BREAK')
      AND $2::date BETWEEN c.start_date AND COALESCE(c.end_date,c.start_date)
      AND 'TEACHER'=ANY(c.audience)) AS "teacherHoliday"`, [schoolId, date])).rows[0];
  return { students: row?.inTerm === true && row?.studentHoliday === false,
    teachers: row?.inTerm === true && row?.teacherHoliday === false };
}
