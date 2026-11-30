import { pool } from "@workspace/db";
import { assessAttendanceDay, type AttendanceReviewNotice } from "./attendance-assessment";
import { readAttendanceSchedule } from "./attendance-schedule";
import { logger } from "../lib/logger";

/** Existing worker-pause guard owns execution. No timers or provider transports here. */
export async function assessScheduledSchools(notify: AttendanceReviewNotice) {
  // Saving a schedule is the explicit school-level opt-in to background reviews.
  const schools = await pool.query(`SELECT DISTINCT school_id FROM audit_logs
    WHERE action='Updated school attendance schedule' AND module='Attendance' AND school_id IS NOT NULL`);
  for (const school of schools.rows) {
    try {
      // Production runs only explicitly enabled automatic closure, never legacy Development review opt-ins.
      if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT) {
        if (!(await readAttendanceSchedule(pool, Number(school.school_id))).schedule.automaticClosureEnabled) continue;
      }
      let cursor = 0, employeeCursor = 0;
      const now = new Date();
      do {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await assessAttendanceDay(client,Number(school.school_id),now,cursor,notify,employeeCursor);
          await client.query("COMMIT");
          cursor = result.nextAfterStudentId ?? (result.nextAfterEmployeeId ? 2147483647 : 0);
          employeeCursor = result.nextAfterEmployeeId ?? 0;
        } catch (error) { await client.query("ROLLBACK"); throw error; }
        finally { client.release(); }
      } while (cursor || employeeCursor);
    } catch {
      logger.warn({ schoolId: Number(school.school_id), code: "ATTENDANCE_ASSESSMENT_RETRY" },
        "School attendance assessment failed; next scheduled tick will retry without blocking other schools");
    }
  }
}
