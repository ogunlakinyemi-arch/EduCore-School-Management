# Automatic school-local 10:00 attendance closure

## Registered Bobadex terminal inspection — 2026-11-30

**Result: registration and historical operation verified; signed late-sync
compatibility NOT VERIFIED. No safe adapter-only resolution was established.**
Inspection used scoped SELECTs through the Production read-only database route,
not device commands, credentials or an application-database write connection.
These are database observations, not a live physical-device health test or a
new certification of the deployment's database binding.

### 1. Actual registration and configuration

| Item | Observed value / evidence |
|---|---|
| School | Bobadex Group of Schools, numeric ID **7**, status `active` |
| Device | Numeric ID **3**, name **Main Gate**, registered serial **DEVICE-1000** |
| Protocol identifier | Current protocol maps numeric device 3 to **EDUCORE03** and school 7 to **SCH07**. The registry stores numeric IDs; receipts do not retain the original wire spelling. |
| Registered hardware type | **NFC**; this is not evidence of a particular manufacturer/model or fingerprint capability |
| Registration | Created **2026-10-24 11:17:00.617 UTC**, `ACTIVE`, `CONFIGURED` |
| School binding | Existing `(device_id=3, school_id=7)` binding, created at registration; preserved |
| Attendance direction | **ENTRY_EXIT**, retained configuration audit **327**, 2026-10-24 11:43:08.201 UTC |
| Last seen / authenticated use | Last seen **2026-11-23 12:55:08.122 UTC**; current credential last used **12:55:08.092 UTC** that day |
| Credential lifecycle | One `ACTIVE` credential record (**8**, no recorded expiry), four older `REVOKED` records. No credential identifier, hash or secret value was retrieved. |
| Owner inventory-reader context | Latest Owner binding audit **637** says `RELEASED`; it is not an active Owner-capture authorization |
| Campus security-reader registration | No `security_readers` row for this school/device; do not invent campus-reader permissions |
| School offline configuration | Latest schedule audit **748**, revision **4**, `Africa/Lagos`, `rules.offlineSync=true`, `offlineMaxHours=72` |
| Automatic closure setting | That saved schedule has **no explicit `automaticClosureEnabled` field**; the current schedule parser defaults it to `false`. No setting was written or enabled. |
| Model, firmware build, signing profile, secure-clock/queue capabilities | **Not recorded in the inspected registry or registration audit.** Related device tables expose no model/firmware/capability columns. Registration audit **325** contains no metadata. |

The actual serial remains `DEVICE-1000`; a proposed or documented hardware
identity correction is not evidence that it was applied. No serial, binding,
credential, registration, status, direction or device history was changed.

### 2. Existing event evidence

- **195** retained `NFC_TERMINAL_EVENT` receipts for school 7/device 3:
  **17 SUCCESS**, **178 DENIED**, spanning **2026-10-24 to 2026-11-23**.
  There are **195 distinct retained event keys**. This alone does not prove
  physical event uniqueness or how often an exact retry reached the endpoint.
- The database contains **17 accepted school gate attendance rows**, plus one
  derived classroom-entry row. The derived row is not an additional physical tap.
- Latest receipts **825** and **827** correspond to accepted ENTRY/EXIT rows
  **17** and **18** on 23 November. Receipt 825 retained original timestamp
  `2026-11-23T13:48:46`, normalized instant `2026-11-23T12:48:46.000Z`,
  and receipt time `2026-11-23T12:49:23.219Z`.
- Actual delayed history exists: attendance row **1** recorded an entry at
  **2026-10-24 08:35 WAT**, received at **12:44:22.557 WAT**, and retained
  `PRESENT`. Row **12** is an exit received roughly 50 hours after its recorded
  instant. These demonstrate historical offline ingestion, **not signed
  reconciliation after automatic closure**.
- None of the 195 receipts has a retained top-level signature, verification
  verdict, HMAC, firmware/model or capabilities field. Request headers are not
  retained. **Absence of stored proof does not prove the terminal never sent a
  signature or lacks signing support.**
- Some newer denials retain `DUPLICATE_SUPPRESSED` or `CARD_INELIGIBLE`. Older
  receipts lack the newer scan-reason field; their cause was not guessed.

### 3. Authentication, event identity and offline behavior

The existing software path is JSON **POST `/v1/terminal/events`**, authenticated
using `Authorization: Bearer <device credential>`. Device authentication checks
the registered credential hash and current school/device authorization; the
adapter rechecks active/configured state inside its transaction. Historical
successful receipts are consistent with this path; no request was sent to the
terminal or its endpoint during this inspection.

The terminal supplies `event_id`; all observed IDs are 20–27 characters using
letters/digits/hyphens/underscores. Its firmware's ID-generation algorithm is
**not recorded**. The server generates:

- `eventKey = SHA256(JSON.stringify([numericDeviceId, originalEventId]))`
- A separate SHA-256 fingerprint of the canonical vendor event, including
  normalized UID and original timestamp spelling.
- Shared-handler idempotency identity `vendor:<eventKey>`.

Those hashes support identity/conflict detection; they are **not keyed
per-event signatures**. Advisory locks, durable receipts, fingerprint conflict
checks and attendance dedupe protect exact retries; changed data under an
existing event ID is rejected. Existing success replays recheck current
eligibility. A different event ID also meets the existing scan duplicate window.

Vendor timestamps without an offset are interpreted as WAT and retained along
with the UTC instant. Calendar/range validation rejects malformed dates, times
over five minutes into the future and times over 366 days old. The shared
attendance handler further enforces the school's offline permission/window
(Bobadex: 72 hours for delayed submissions) and stable idempotency identity.
These are bounds, **not independent evidence of a trustworthy physical clock**.
The optional incoming `firmware` field participates in the fingerprint but is
not retained separately, so its value cannot be recovered from that hash.

### 4. Exact signing incompatibility and correction decision

1. The adapter authenticates the **Bearer** credential and passes authenticated
   device context to the shared handler. The HMAC verifier instead reads
   **`X-Device-Credential`** from the original request. A normal Bearer-only
   request therefore supplies no HMAC verification key to that helper.
2. The current `EDUCORE_ATTENDANCE_V1` payload signs school/device numeric IDs,
   resolved student/person identity, normalized attendance type, identification
   method, UTC instant and `vendor:<eventKey>`. Bobadex's wire protocol supplies
   card UID, `CARD_SCAN`, original event ID and timestamp instead. In
   `ENTRY_EXIT` mode the attendance type also depends on server-side state.
3. No retained record establishes that Bobadex firmware can construct that exact
   canonical payload, sign it or preserve the signature through offline retries.
   The strict JSON parser does not accept an extra `signature` body field.

**Fix implemented: none.** Copying a header alone would not establish the missing
canonical signing contract or historical proof. Generating a signature on the
server at receipt time would fabricate pre-cutoff attestation and was not done.
Nor should callers supply an independent second credential merely to satisfy
the verifier: any future adapter must bind verification explicitly to the
credential already authenticated for this device.

### 5. Compatibility with 10:00 closure

| Requirement | Result and limit |
|---|---|
| Preserve valid before-10:00 attendance arriving later | **Historical legacy ingestion observed**, including row 1 above. **NOT VERIFIED for this physical terminal with closure enabled**; it needs a supported signed-event contract. |
| Reject fabricated/invalid proof and late NFC attempts | **Previously verified in the 19-check isolated application suite**, and confirmed by current cutoff source inspection. With closure enabled, a fresh pre-cutoff timestamp submitted after cutoff requires valid proof; a post-cutoff scan cannot clear an existing automatic absence. This is not new physical-device acceptance evidence. |
| No duplicate attendance on retries | **PASS in focused mocked endpoint regression checks**; real PostgreSQL dedupe/concurrency evidence remains the earlier 19 checks. Retained receipts are consistent with durable replay handling. |
| Preserve Bobadex terminal registration and existing operation | **Registration preserved; historical successful operation observed.** No write, reset, physical command or activation was performed. Current connectivity/hardware operation was not newly tested. |

### 6. Checks performed for this inspection

- Scoped read-only Production registration, binding, credential-lifecycle,
  configuration, catalog, receipt and attendance queries. No raw credentials,
  credential hashes, student names or card UIDs were selected.
- **14 existing focused endpoint/parser checks passed**, zero failures:
  11 selected checks for mapped IDs, revoked/inactive authorization, exact replay,
  lost-response recovery, durable denial, duplicate suppression and timestamp
  validation; then three separate conflicting-reuse cases for changed UID,
  firmware and timestamp. Non-selected cases were skipped by the name filter.
- These checks used mocked persistence and notification/security integrations,
  synthetic events and a clean child environment; no real notifications or
  shared-database writes. They are software regression evidence, not fabricated
  Bobadex attendance events.
- The **19 real-PostgreSQL checks were not repeated**, nor were the earlier broad
  299 backend/34 frontend checks. No runtime source changed, so no workflow
  restart, deployment or UI re-verification was needed.

### 7. Precisely what remains missing

Existing records cannot supply the hardware model/build, the supported signed
wire envelope/key-version profile, or guarantees for secure time and immutable
offline queueing. Obtain those facts from existing vendor/firmware evidence
before changing the protocol; do not infer unsupported hardware from missing
database fields.

If the firmware cannot already do it, the device-side change must:

1. Create a stable unique event ID and retain the original event data/time.
2. Sign an agreed versioned, canonical envelope with HMAC-SHA256 (or a separately
   reviewed stronger device-signing scheme), covering device/school identity,
   original event identity, card/person binding, method/type and original instant.
3. Preserve that envelope/signature unchanged across power loss and retries,
   and provide clock synchronization/rollback guarantees. A signature alone
   authenticates a claimed time; it does not prove clock accuracy.
4. Send the agreed signature/version with offline events. A narrowly scoped
   server adapter must validate it using the authenticated device key and map
   the signed raw event into existing attendance logic without weakening card,
   school, cutoff, offline-age or replay checks.

A signed fictional-identity test capture and focused endpoint acceptance are
then required before a separately authorized pilot. **Bobadex closure remains
unactivated; full signed-terminal compatibility/publication approval remains
blocked.** No migrations, real sends, device commands or publishing occurred.
This inspection changed only this report and the existing vendor-inspection
policy memory; no runtime adapter or terminal configuration was changed.

## Final verification follow-up — 2026-11-30

This section records the final follow-up results. The earlier 299 backend and 34
frontend tests were **not rerun**. After explicit user approval, a fresh isolated
PostgreSQL fixture was created, used for **19 new focused checks**, then stopped
and removed.

| Area | Status | Evidence / limitation |
| --- | --- | --- |
| Actual terminal signing | **NOT VERIFIED** | Bobadex's device 3 registration and retained receipts were inspected above. They establish historical operation, not a signed-event profile, firmware build or physical signing acceptance. |
| Real PostgreSQL concurrency | **PASS — isolated fixture scope** | 19 new focused checks passed using PostgreSQL 16.10, real queries/transactions and concurrent connections. At least two workers were directly observed waiting on PostgreSQL advisory locks. This is not serving-target schema certification. |
| Offline reconciliation | **PASS for application helpers on real PostgreSQL; actual vendor hardware NOT VERIFIED** | Signed pre-cutoff evidence reconciled immutable absence, including a concurrent closure/sync race. Unsigned, invalid/tampered and post-cutoff evidence was rejected by the tested helper path. The vendor contract gap remains. |
| Timezone/cutoff | **PASS — tested cases** | Africa/Lagos and America/New_York closed independently at their own logical 10:00. Persisted 09:59:59 and exactly 10:00 entries survived a 10:00:15 evaluation. Holidays, leave, non-working weekdays, approved closures and inactive terms were respected. |
| Notification concurrency/retry | **PASS — real database with safe mocks** | Parent SMS/email/in-app and School Admin email/in-app intent/claim behavior passed; concurrent dispatch and retry caused no duplicate accepted mock sends. Ambiguous outcomes stayed held. Push/Telegram were disabled in this focused fixture, not physically tested. |
| Publication approval | **Not safe to approve as a verified attendance-closure release yet** | Actual terminal signing and the vendor adapter contract remain blockers. No publication, activation, credentials change or worker resumption is authorised by this report. |

### Actual PostgreSQL evidence

The user explicitly approved creating a disposable local test database. The
suite initializes a fresh private cluster and verifies all of the following
before creating any fixture table:

- Database `postgres`, explicitly initialized role `attendance_fixture`.
- Private `/tmp/attendance-closure-approved.*` data and Unix-socket directories
  match the freshly created cluster.
- `inet_server_addr()` is NULL; the server listens on **no TCP interface**.
- The postmaster started during this run, not an existing server.
- Pool host, port, role and database are explicit; no application database URL,
  Production credentials or fallback pool is used.

The test runs in a clean child environment. Application database calls are
forwarded **unchanged** to that verified real pool; query responses are not
mocked. The fixture contains real attendance subject/dedupe constraints,
correction foreign keys and per-recipient/per-channel notification uniqueness.
It is a purpose-built schema subset, **not** a full migration-chain or
Production procedural-constraint rehearsal.

All **19 checks passed, zero failures, zero skipped tests**, with no unhandled
test error in the final run:

1. Eight concurrent closure workers; at least two independently observed waiting
   on an actual PostgreSQL advisory lock; one school/day closure, one missing
   student absence, one teacher absence and unchanged valid entry.
2. Six concurrent direct student absence creations: one record/recipient intent.
3. Six concurrent direct teacher absence creations: one record/recipient intent.
4. Repeated closure and concurrent recipient enqueue: no duplicate notifications
   or channel intents.
5. Six concurrent dispatchers: each eligible delivery claimed once.
6. Known retryable mock-provider failure: stable provider idempotency key, one
   accepted mock outcome per delivery, no duplicate notification rows.
7. Ambiguous provider result and a stale processing worker: manual-reconciliation
   hold, not an automatic resend.
8. Actual `pg_terminate_backend` during an uncommitted closure: PostgreSQL rolled
   the work back; a restarted worker completed without duplicates.
9. A 503-student roster with committed first page, later-page failure/rollback
   and retry: all missing students plus the teacher processed exactly once.
10. Concurrent schools in Africa/Lagos and America/New_York: each uses its own
    cutoff, with no cross-school recipient or attendance effects.
11. Entries at 09:59:59 and exactly 10:00:00 preserved when assessment runs at
    10:00:15.
12. School holiday exclusion.
13. Approved student leave and teacher non-working/leave exception.
14. Non-operating weekday exclusion.
15. Approved school-closure exclusion.
16. Outside-active-term exclusion.
17. Signed pre-cutoff offline evidence accepted by the security/reconciliation
    helpers on real PostgreSQL; original ABSENT unchanged, effective status
    PRESENT, one reconciliation audit, unsent retries cancelled.
18. Missing/invalid/tampered signature and post-cutoff self-service evidence:
    absence not cleared.
19. Signed pre-cutoff synchronization racing closure: final effective attendance
    PRESENT, stable replay dedupe, immutable original history and one closure.

These tests exercise the actual assessment, absence, summary, recipient selection,
notification enqueue/claim/dispatch, cutoff-check and reconciliation services.
They do **not** drive a physical terminal, certify vendor firmware, or establish
full HTTP NFC/biometric ingestion and every payment/device gate under the new
signature contract. The earlier broad regression suites were not repeated.

Initial fixture iterations exposed an incorrect assumption about standard
notification channel defaults and SMS provider-readiness gating. The fixture now
uses explicit allowed channels and mocked transport availability. Concurrent
fixture workers are drained before resets; deliberate backend termination is
awaited before releasing its client. No application delivery policy, database
query, security gate or provider credential was weakened to pass the tests.

Only provider transports and their availability are synthetic. Successful
provider outcomes are recorded by in-memory mock adapters using fictional
`example.invalid` contacts, never sent. Parent consent and tenant/relationship
checks, School Admin selection, SQL intents, unique constraints, claims, retries
and ambiguity holds are real application behavior on the isolated database.
Teachers are absence subjects; the approved absence policy alerts their School
Admins, not the absent teacher directly. Push/Telegram were intentionally
disabled in this fixture and must be reviewed if enabled for a pilot.

Reproduction from the workspace root, only with explicit disposable-target
approval:

```sh
env -i PATH="$PATH" HOME="$HOME" LANG=C.UTF-8 NODE_ENV=test \
  ATTENDANCE_CLOSURE_ISOLATED_APPROVED=1 \
  pnpm --filter @workspace/api-server exec vitest run \
  src/services/attendance-closure.isolated.postgres.test.ts
```

The opt-in flag applies only to that test child process, not a workspace secret,
running app setting or school activation. The suite stops its private server and
removes its temporary cluster on completion.

Retained final evidence:

- `generated-artifacts/attendance-closure-verification/results.json`
- `generated-artifacts/attendance-closure-verification/run.log`

These generated outputs are ignored by Git and deployment. The JSON report
records success with 19 passed, zero failed and zero pending tests. API package
typecheck and `git diff --check` also passed after the focused work.

### Terminal inspection findings

Inspected the current vendor adapter and parser, generic student/biometric
ingestion, employee NFC ingestion, signature helper and retained vendor guides:

- `artifacts/api-server/src/routes/terminal-events.ts`
- `artifacts/api-server/src/lib/terminal-contract.ts`
- `artifacts/api-server/src/routes/attendance.ts`
- `artifacts/api-server/src/routes/employee-nfc.ts`
- `artifacts/api-server/src/services/attendance-cutoff-security.ts`
- `docs/nfc-terminal-vendor-compatibility.md`
- `docs/nfc-terminal-development-api-integration-guide.html`

**Concrete vendor integration limitation:** `/v1/terminal/events` authenticates
`Authorization: Bearer <device credential>` and passes that authenticated device
to the shared attendance handler. However, the new offline-proof verifier reads
`X-Device-Credential` from the original HTTP request. The adapter does not supply
its authenticated Bearer credential to that verifier. Consequently, adding only
`X-Attendance-Signature` to an otherwise normal vendor request is insufficient to
verify a pre-cutoff event synchronized after closure.

The vendor payload contains card UID and a raw terminal `event_id`, while the
downstream canonical signature uses a resolved student/person ID, normalized
attendance event type and the adapter-generated `vendor:<eventKey>` identity.
There is no established firmware contract demonstrating how physical terminals
produce exactly those server-derived values. The parser accepts only its
existing documented payload fields; adding an arbitrary JSON `signature` field
is not a supported solution.

The current vendor adapter does preserve original event ID/timestamp and a
payload fingerprint, serializes retries and rejects changed payloads under an
existing event identity. Those mechanisms are not cryptographic proof that the
terminal originally recorded a timestamp before 10:00.

Generic student/biometric and employee NFC ingestion contain the HMAC-verification
and cutoff checks. Signed pre-cutoff events can reach the reconciliation helper
under that application contract; this is not proof that vendor firmware emits
them. The vendor adapter handles student card scans, not a demonstrated physical
teacher biometric protocol. Older guides describing “no HMAC” are historical,
not evidence of current firmware capability.

**Required before a physical pilot:** obtain the supported terminal model and
firmware build, its immutable queue/event-ID and trustworthy clock behavior, and
a real signed request capture using fictional/approved identities. Agree a
versioned signed payload the terminal can actually construct, covering
school/device identity, person/card binding, original event ID, original instant,
method and event type. Firmware must retain the original payload/signature on
retry; the server adapter must verify that agreed contract using its
already-authenticated device credential without weakening existing authentication,
eligibility or duplicate checks. Changes to that contract require focused
verification before activation, not an assumption that existing hardware works.

### Precise pilot activation sequence — not execution permission

1. **Completed for this rehearsal:** user approved a fresh local fixture and its
   independent identity/isolation checks passed. Never substitute the application
   pool for a later rehearsal.
2. **Passed in the isolated fixture:** real transaction/concurrency checks for same-school workers,
   student/teacher dedupe, notification claims, crash/rollback, partial-page
   recovery and cross-school isolation, with all provider sends mocked.
3. Resolve the vendor signing contract gap and obtain physical firmware evidence
   for signed offline pre-cutoff acceptance, tampering rejection, stable retries
   and post-cutoff absence protection.
4. **Passed in the isolated fixture:** timezone, calendar, leave and
   exact-cutoff/race checks. Recheck only affected paths if the vendor signing
   contract requires code changes; do not repeat unrelated broad suites.
5. Review the evidence and obtain separate user publication approval. Do not
   publish or redeploy merely because a test passes.
6. After a separately approved release, select one pilot school and have its
   authorised Admin review the saved timezone, complete calendar/term, operating
   days, closures and student/teacher leave/non-working exceptions.
7. Review parent links, School Admin recipients, channel selections, consent and
   delivery holds. No real message is permitted until separately authorised.
8. Obtain separate explicit approval to enable **only that named school**.
   Obtain separate worker-resumption authorisation if needed; Development workers
   remain paused until then. Confirm the existing scheduler is actually running
   in the authorised environment.
9. Observe the pilot's original closure audit, one decision per person/day,
   signed reconciliation, audited corrections and delivery state. On a problem,
   disable further automatic closure for the pilot without deleting history;
   reconcile any in-flight provider outcome rather than blindly resending.

### Files changed by this follow-up

```
artifacts/api-server/src/services/attendance-closure.isolated.postgres.test.ts   added
artifacts/api-server/src/test/attendance-closure-fixture.sql                    added
docs/automatic-attendance-closure.md                                           updated
.agents/memory/asynchronous-denial-audit-evidence.md                            updated
.agents/memory/MEMORY.md                                                       updated
```

No application runtime module, provider credential, Flutterwave code, workflow
setting or database migration was changed. The database writes were fictional
fixture data only, inside the approved private cluster.

No school was enabled and no Production SQL, migration, real notification,
Flutterwave change, secrets change, publication or redeployment was performed
for this follow-up inspection.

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

The original implementation verification executed no fixture-data writes. The
approved follow-up above used and removed a private disposable PostgreSQL
fixture; it did not write the application or Production database. Real concurrent
SQL passed within that fixture. Actual serving-target schema compatibility still
requires approved release checks. Preserve retained schedule,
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
2. **Real SQL/concurrency — resolved within the approved fixture:** see the 19
   passing real-PostgreSQL follow-up checks above. This does not certify the full
   serving-target schema, physical terminal behavior or every correction/provider
   race. Never point a fixture rehearsal at Production.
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
