# Automatic school-local 10:00 attendance closure

## Delivery status

Implemented as an extension of the existing school-entry/classroom/exit attendance
engine. Existing saved schedules default to automatic closure **disabled**; this
work did not enable any school. Missing exit evidence remains a review item, not
an invented absence or a claim about physical location.

For an explicitly enabled school with an eligible saved calendar day:

- The existing worker evaluates active students and teachers, excludes approved
  student/teacher date-range exceptions, operating-day closures and
  audience-specific holidays/mid-term breaks, and records missing valid
  school-entry evidence as `AUTOMATIC_CUTOFF` / `ABSENT`.
- Decisions use the school's timezone and 10:00 cutoff. A person created/admitted
  after the cutoff is not retroactively included. Original entry, classroom and
  exit history is not removed.
- School/day and subject/day advisory locks plus the existing unique
  `(school_id,dedupe_key)` constraint protect repeated processing. Roster batches
  cover students then teachers. A failed school does not stop other schools.
- Existing parent/guardian recipient selection, consent, contact availability,
  channel policy, delivery holds and retry/idempotency mechanisms are reused.
  Teacher absence intents go to active same-school School Admins. Requested
  channels do not imply that a channel is configured or that a message was sent.
- After automatic absence, late self-service entry/classroom events are rejected.
  A separate existing School Admin correction workflow appends old/new status,
  reason, actor and timestamp, preserving the original automatic absence.
- Signed, stable-identity pre-cutoff school-entry events can synchronize later,
  subject to all existing device, eligibility, age and duplicate checks.
  Reconciliation appends evidence instead of rewriting the original absence.
- Effective-status attendance readers and filters honor corrections and signed
  reconciliation. Safe queued absence retries are cancelled after correction or
  reconciliation; provider-acknowledged history is retained.
- School Admin and Owner attendance pages show expected students/teachers,
  original entry/absence totals, correction/reconciliation counts and grouped
  channel-delivery states. Expected/entry totals preserve the closure snapshot.
  Automatic absence rows are explicitly labelled separately from manual entries.

## Verification

All **299 selected backend tests across 13 files** passed across the focused run
and the subsequent corrected legacy-device fixture rerun. All **34 selected
frontend tests across 5 files** passed. Focused closure/summary checks were rerun
after final summary changes and also passed. Counts are unique tests, not the
sum of repeated executions.

Backend files:

```
src/services/attendance-closure.test.ts                         15
src/services/attendance-schedule.test.ts
src/routes/attendance-closure.test.ts                           3
src/routes/attendance-schedule.test.ts
src/routes/attendance-communication.test.ts
src/routes/attendance-family.test.ts
src/routes/attendance-roles.test.ts
src/routes/employee-nfc.test.ts
src/routes/terminal-events.test.ts
src/services/communication-service.test.ts
src/routes/attendance-phase5.test.ts                           23
src/routes/attendance-discrepancy-resolution.test.ts
src/services/security-attendance-integration.test.ts
```

Run from the API package with `vitest run` followed by these explicit files.
These selected suites replace database queries/provider transports with fixtures;
they do not certify actual PostgreSQL locking/concurrency or physical delivery.
The older role/device tests now explicitly isolate financial eligibility and
model retained card validation; no production financial guard was changed.

Frontend files:

```
src/components/attendance-closure-summary.test.tsx               4
src/components/school-attendance-schedule.test.tsx              11
src/pages/owner-attendance.test.tsx                              4
src/pages/attendance-schedule.test.tsx                           11
src/pages/teacher-attendance-picker.test.tsx                      4
```

Other checks:

- API and frontend package `typecheck`: passed.
- OpenAPI generation: passed; generated hooks and Zod contracts updated.
- Managed API restart: production bundle built successfully and server listened.
- Managed frontend restart: Vite ready.
- Preview screenshot: sign-in page rendered without a runtime error. This is not
  evidence of an authenticated dashboard journey; dashboard behavior was checked
  with component tests, and route authority with mocked route tests.
- Logs confirmed **all Development background workers remain paused**.
- Some existing frontend fixtures emit jsdom navigation/React act warnings;
  their assertions passed.

## Database/migration requirements

**No new migration or schema push is required by this implementation.** It reuses
existing attendance events, corrections, audit history, communication intents and
delivery tables, and the existing attendance dedupe index. New schedule fields
live in the existing audited schedule snapshot; old snapshots default safely and
older clients cannot silently clear the new configuration.

No database migration, fixture-data write, Production SQL or cleanup was executed
for verification. Actual serving-target schema compatibility and concurrent SQL
execution remain to be verified before activation. Preserve retained schedule,
closure and signed-reconciliation evidence during any future audit retention work.

## Remaining blockers and activation prerequisites

1. **Firmware proof:** Physical terminals have not demonstrated the signed event
   contract. HMAC-SHA256 uses the already-authenticated device credential secret;
   no new key was requested or set. The canonical UTF-8 payload is
   `JSON.stringify(["EDUCORE_ATTENDANCE_V1",schoolId,deviceId,"STUDENT"|"TEACHER",personId,eventType,method,occurredAtISO,eventKey])`.
   Send the matching hex signature in `X-Attendance-Signature`, retain the normal
   `X-Device-Credential` authentication, and use the request body's
   `idempotencyKey` (8–128 characters) as `eventKey`. Reuse it unchanged on retry.
   Never weaken authentication or accept an arbitrary old timestamp to work
   around missing firmware support.
2. **Real SQL/concurrency:** Mocked tests establish application decisions, not
   PostgreSQL execution, simultaneous-worker ordering or signed-offline/correction
   races. Rehearse against an independently verified disposable target before
   enabling a real school; never point the rehearsal at Production.
3. **Worker operation:** The existing dispatch interval is 15 seconds. The
   logical cutoff is exactly 10:00, but execution can occur on a later tick or be
   delayed by load/downtime. This is not a hard real-time 10:00:00 guarantee.
   Development workers are intentionally paused; this work did not change that.
4. **Hardware test workflow:** The pre-existing NFC Hardware Test workflow is
   failed with “Bundler changed; refusing an unsafe output/entry substitution”.
   It was not repaired or restarted here and provides no hardware acceptance
   evidence. The normal API and web preview run.
5. **Approved school setup/publication:** Review calendars, operating days,
   teacher/student exceptions, signed offline support, channel preferences and
   delivery holds before explicit activation. No school was enabled, no real
   notification was sent by these tests, and nothing was published.

Flutterwave functionality, secrets and existing financial eligibility gates were
not changed. Publication still requires the user's approval.

## Exact files changed for this request

Paths include the generated additions/removals from OpenAPI generation.

### API implementation

```
artifacts/api-server/src/normal-server.ts
artifacts/api-server/src/routes/attendance-closure.ts                 added
artifacts/api-server/src/routes/attendance-family.ts
artifacts/api-server/src/routes/attendance-schedule.ts
artifacts/api-server/src/routes/attendance.ts
artifacts/api-server/src/routes/employee-nfc.ts
artifacts/api-server/src/services/attendance-assessment.ts
artifacts/api-server/src/services/attendance-automatic-absence.ts
artifacts/api-server/src/services/attendance-calendar.ts             added
artifacts/api-server/src/services/attendance-closure-summary.ts      added
artifacts/api-server/src/services/attendance-cutoff-security.ts      added
artifacts/api-server/src/services/attendance-schedule.ts
artifacts/api-server/src/services/attendance-scheduler.ts
artifacts/api-server/src/services/communication-service.ts
artifacts/api-server/src/services/owner-attendance.ts
```

### API tests

```
artifacts/api-server/src/routes/attendance-closure.test.ts            added
artifacts/api-server/src/routes/attendance-phase5.test.ts
artifacts/api-server/src/routes/attendance-roles.test.ts
artifacts/api-server/src/routes/attendance-schedule.test.ts
artifacts/api-server/src/routes/terminal-events.test.ts
artifacts/api-server/src/services/attendance-closure.test.ts          added
artifacts/api-server/src/services/attendance-schedule.test.ts
```

### Frontend implementation and tests

```
artifacts/edupulse/src/components/attendance-closure-summary.tsx      added
artifacts/edupulse/src/components/attendance-closure-summary.test.tsx added
artifacts/edupulse/src/components/school-attendance-schedule.tsx
artifacts/edupulse/src/components/school-attendance-schedule.test.tsx
artifacts/edupulse/src/pages/attendance.tsx
artifacts/edupulse/src/pages/owner-attendance.tsx
artifacts/edupulse/src/pages/owner-attendance.test.tsx
```

### OpenAPI and generated contracts

```
lib/api-spec/attendance-schedule.yaml
lib/api-spec/openapi.yaml
lib/api-client-react/src/generated/api.schemas.ts
lib/api-client-react/src/generated/api.ts
lib/api-zod/src/generated/api.ts
lib/api-zod/src/generated/types/assessSchoolAttendance200.ts
lib/api-zod/src/generated/types/assessSchoolAttendanceBody.ts         removed
lib/api-zod/src/generated/types/attendanceAssessmentInput.ts          added
lib/api-zod/src/generated/types/attendanceClosureDelivery.ts          added
lib/api-zod/src/generated/types/attendanceClosureSummary.ts           added
lib/api-zod/src/generated/types/attendanceScheduleUpdate.ts           added
lib/api-zod/src/generated/types/getAttendanceClosureParams.ts         added
lib/api-zod/src/generated/types/index.ts
lib/api-zod/src/generated/types/schoolAttendanceSchedule.ts
lib/api-zod/src/generated/types/schoolAttendanceScheduleStaffExemptionsItem.ts added
lib/api-zod/src/generated/types/updateSchoolAttendanceScheduleBody.ts removed
```

### Documentation and approved policy memory

```
docs/automatic-attendance-closure.md                                 added
.agents/memory/MEMORY.md
.agents/memory/attendance-notification-controls.md
.agents/memory/automatic-attendance-closure-policy.md                 added
```
