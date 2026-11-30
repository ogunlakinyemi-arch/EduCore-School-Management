import { createHmac, timingSafeEqual } from "node:crypto";
import { AuthError } from "../middlewares/auth";
import type { AttendanceDb } from "./attendance-schedule";

/** Firmware signs this exact UTF-8 array with the authenticated device credential's secret. */
export function attendanceProofPayload(input: {
  schoolId: number; deviceId: number; studentId?: number; employeeId?: number;
  eventType: string; method: string; occurredAt: Date; eventKey: string;
}) {
  return JSON.stringify(["EDUCORE_ATTENDANCE_V1", input.schoolId, input.deviceId,
    input.studentId == null ? "TEACHER" : "STUDENT", input.studentId ?? input.employeeId,
    input.eventType, input.method, input.occurredAt.toISOString(), input.eventKey]);
}
export function verifyAttendanceProof(payload: string, signature: unknown, credential: unknown): boolean {
  if (typeof signature !== "string" || !/^[a-fA-F0-9]{64}$/.test(signature) ||
      typeof credential !== "string") return false;
  const dot = credential.indexOf(".");
  if (dot < 1 || dot === credential.length - 1) return false;
  const expected = createHmac("sha256", credential.slice(dot + 1)).update(payload).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

export const effectiveAttendanceStatusSql = (alias: string) => `COALESCE(
  (SELECT c.corrected_value->>'status' FROM attendance_corrections c
   WHERE c.school_id=${alias}.school_id AND c.attendance_event_id=${alias}.id
     AND ${alias}.identification_method='AUTOMATIC_CUTOFF'
   ORDER BY c.id DESC LIMIT 1),
  (SELECT v.attendance_status FROM audit_logs a JOIN attendance_events v
    ON v.id=(a.metadata->>'evidenceEventId')::int AND v.school_id=a.school_id
    WHERE a.school_id=${alias}.school_id AND a.record_id=${alias}.id
      AND ${alias}.identification_method='AUTOMATIC_CUTOFF' AND a.module='Attendance'
      AND a.event_type='ATTENDANCE_CUTOFF_OFFLINE_RECONCILED'
      AND a.role='DEVICE' AND a.result='SUCCESS'
    ORDER BY a.id DESC LIMIT 1),${alias}.attendance_status)`;

/** Subject/day lock must already be held. Only cryptographically attested pre-cutoff entry can reconcile absence. */
export async function checkAttendanceCutoff(db: AttendanceDb, input: {
  schoolId: number; studentId?: number; employeeId?: number; date: string;
  occurredAt: Date; eventType: string; trustedOfflineProof: boolean;
}) {
  const absence = (await db.query(`SELECT e.id,e.occurred_at AS "cutoffAt",
      ${effectiveAttendanceStatusSql("e")} AS status
    FROM attendance_events e
    WHERE e.school_id=$1 AND e.student_id IS NOT DISTINCT FROM $2::int
      AND e.employee_id IS NOT DISTINCT FROM $3::int AND e.event_date=$4
      AND e.identification_method='AUTOMATIC_CUTOFF' AND e.attendance_status='ABSENT'
      AND e.result='ACCEPTED' ORDER BY e.id LIMIT 1`,
  [input.schoolId, input.studentId ?? null, input.employeeId ?? null, input.date])).rows[0];
  if (!absence || absence.status !== "ABSENT") return null;
  const eligible = ["SCHOOL_ENTRY", "SCHOOL_AUTO"].includes(input.eventType) &&
    input.occurredAt.getTime() <= new Date(absence.cutoffAt).getTime();
  if (!eligible || !input.trustedOfflineProof) throw new AuthError(409,
    eligible
      ? "Attendance is closed and marked absent. A signed pre-cutoff device event or School Admin correction is required."
      : "The 10:00 attendance cutoff has passed and this person was marked absent. Contact the School Admin for a correction.",
    "ATTENDANCE_CUTOFF_CLOSED");
  return Number(absence.id);
}

/** Keep original automatic ABSENT row unchanged; authentic event and reconciliation remain separate history. */
export async function reconcileCutoffFromOffline(db: AttendanceDb, input: {
  schoolId: number; absenceId: number; evidenceEventId: number; deviceId: number;
}) {
  await db.query(`INSERT INTO audit_logs
    ("user",role,school_id,action,module,record_id,event_type,result,metadata)
    SELECT 'Authenticated terminal','DEVICE',$1,'Reconciled automatic absence with signed offline entry',
      'Attendance',$2,'ATTENDANCE_CUTOFF_OFFLINE_RECONCILED','SUCCESS',
      jsonb_build_object('evidenceEventId',$3::int,'deviceId',$4::int)
    WHERE NOT EXISTS(SELECT 1 FROM audit_logs WHERE school_id=$1 AND record_id=$2
      AND module='Attendance' AND event_type='ATTENDANCE_CUTOFF_OFFLINE_RECONCILED')`,
  [input.schoolId, input.absenceId, input.evidenceEventId, input.deviceId]);
  await db.query(`UPDATE communication_deliveries d SET status='CANCELLED',
    error_code='ATTENDANCE_OFFLINE_RECONCILED',last_error='Signed pre-cutoff entry received',
    updated_at=NOW() FROM communication_notifications n
    WHERE n.id=d.notification_id AND n.school_id=$1 AND n.event_key=$2
      AND d.status IN ('QUEUED','FAILED') AND d.provider_message_id IS NULL
      AND d.provider_acknowledged_at IS NULL`,
  [input.schoolId, `attendance:${input.schoolId}:${input.absenceId}:ABSENT`]);
}

export async function automaticAbsenceNoticeCurrent(db: AttendanceDb, schoolId: number | null, eventKey: string | null) {
  const match = /^attendance:(\d+):(\d+):ABSENT$/.exec(eventKey ?? "");
  if (!match || Number(match[1]) !== schoolId) return true;
  const row = (await db.query(`SELECT e.identification_method AS method,${effectiveAttendanceStatusSql("e")} AS status
    FROM attendance_events e WHERE e.school_id=$1 AND e.id=$2`,
  [schoolId, Number(match[2])])).rows[0];
  return row?.method !== "AUTOMATIC_CUTOFF" || row.status === "ABSENT";
}
