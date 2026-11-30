import { Router, type Request, type Response, type NextFunction } from "express";
import { pool } from "@workspace/db";
import { GetAttendanceClosureQueryParams, GetAttendanceClosureResponse } from "@workspace/api-zod";
import { requireAuthentication, assertSchoolAccess, AuthError } from "../middlewares/auth";
import { attendanceClosureSummary } from "../services/attendance-closure-summary";

const router = Router();
router.get("/school/attendance/closure", requireAuthentication(), (req: Request, res: Response, next: NextFunction) => {
  void (async () => {
    const q = GetAttendanceClosureQueryParams.parse(req.query);
    const context = assertSchoolAccess(req, q.schoolId, ["SCHOOL_ADMIN"]);
    const allowed = context.roles.some(r => r.status === "ACTIVE" &&
      ((r.role === "PLATFORM_OWNER" && r.schoolId === null) || (r.role === "SCHOOL_ADMIN" && r.schoolId === q.schoolId)));
    if (!allowed) throw new AuthError(404, "Resource not found");
    const date = q.date;
    if (new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) !== date)
      throw new AuthError(400, "A valid school-local date is required");
    res.setHeader("Cache-Control", "no-store");
    res.json(GetAttendanceClosureResponse.parse(await attendanceClosureSummary(pool, q.schoolId, date)));
  })().catch(next);
});
export default router;
