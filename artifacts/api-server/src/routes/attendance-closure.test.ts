import express from "express";
import type { Server } from "node:http";
import { beforeAll, afterAll, beforeEach, describe, it, expect, vi } from "vitest";
const fixture = vi.hoisted(() => ({ roles: [] as any[], summary: vi.fn() }));
vi.mock("@workspace/db", () => ({ pool: {} }));
vi.mock("../services/attendance-closure-summary", () => ({ attendanceClosureSummary: fixture.summary }));
vi.mock("../middlewares/auth", async original => ({
  ...await original<typeof import("../middlewares/auth")>(),
  requireAuthentication: () => (req: any, _res: any, next: any) => {
    req.edupulseUser = { user: { id: 71, status: "ACTIVE" }, roles: fixture.roles }; next();
  },
}));
import router from "./attendance-closure";
let server: Server, url: string;
beforeAll(async () => {
  const app = express(); app.use(router);
  app.use((error: any, _req: any, res: any, _next: any) => res.status(error.statusCode ?? 400).json({ error: error.message }));
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>(r => server.once("listening", r));
  url = `http://127.0.0.1:${(server.address() as any).port}/school/attendance/closure`;
});
afterAll(() => new Promise<void>(r => server.close(() => r())));
beforeEach(() => {
  fixture.roles = [{ role: "SCHOOL_ADMIN", schoolId: 7, status: "ACTIVE" }];
  fixture.summary.mockReset().mockImplementation(async (_db, schoolId, date) => ({
    schoolId, date, timezone: "Africa/Lagos", cutoffAt: "2026-11-30T09:00:00.000Z", revision: 4,
    enabled: true, eligibleSchoolDay: true, closedAt: null, expectedStudents: 5, expectedTeachers: 1,
    presentStudents: 4, presentTeachers: 0, automaticallyAbsentStudents: 1, automaticallyAbsentTeachers: 1,
    corrections: 0, offlineReconciliations: 0, deliveries: [],
  }));
});
describe("closure summary access and API contract, mocked database", () => {
  it("returns no-store per-school summary for School Admin and read-only Platform Owner", async () => {
    for (const roles of [[{ role: "SCHOOL_ADMIN", schoolId: 7, status: "ACTIVE" }],
      [{ role: "PLATFORM_OWNER", schoolId: null, status: "ACTIVE" }]]) {
      fixture.roles = roles;
      const result = await fetch(`${url}?schoolId=7&date=2026-11-30`);
      expect(result.status).toBe(200);
      expect(result.headers.get("cache-control")).toBe("no-store");
      expect(await result.json()).toMatchObject({ schoolId: 7, date: "2026-11-30", expectedStudents: 5 });
    }
  });
  it("rejects another school's Admin, inactive memberships and every non-admin school role before reading", async () => {
    for (const role of ["TEACHER", "STAFF", "PARENT", "STUDENT", "PARTNER"]) {
      fixture.roles = [{ role, schoolId: 7, status: "ACTIVE" }];
      expect((await fetch(`${url}?schoolId=7&date=2026-11-30`)).status).toBe(404);
    }
    fixture.roles = [{ role: "SCHOOL_ADMIN", schoolId: 8, status: "ACTIVE" }];
    expect((await fetch(`${url}?schoolId=7&date=2026-11-30`)).status).toBe(404);
    fixture.roles = [{ role: "SCHOOL_ADMIN", schoolId: 7, status: "INACTIVE" }];
    expect((await fetch(`${url}?schoolId=7&date=2026-11-30`)).status).toBe(404);
    expect(fixture.summary).not.toHaveBeenCalled();
  });
  it("rejects invalid dates or missing tenant scope without database reads", async () => {
    for (const q of ["date=2026-11-30", "schoolId=7&date=2026-02-30", "schoolId=7&date=invalid"])
      expect((await fetch(`${url}?${q}`)).status).toBe(400);
    expect(fixture.summary).not.toHaveBeenCalled();
  });
});
