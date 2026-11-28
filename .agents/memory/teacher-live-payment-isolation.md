---
name: Teacher LIVE payment isolation
description: Product and recovery boundaries for Teacher/Staff Flutterwave LIVE payments.
---

Teacher/Staff LIVE payments require their own exact release approval and registered callback and webhook URLs. Student LIVE approval must never enable Teacher checkout. Keep new checkout selection fail-closed, persist provider mode on each payment, and use that saved mode for verification, refund, and webhook recovery. Existing SANDBOX records remain recoverable with TEST configuration even after the process-wide provider mode changes.

**Why:** Teacher NFC is a separate product with a fixed NGN 2,000 price and platform-only allocation. A broad student release must not authorize it, while changing the active provider mode must not strand historical payment records.

**How to apply:** When changing Teacher/Staff billing, keep the release gate and transport separate from student payment routes. Provider callbacks and webhooks are signals only; verify the exact stored reference, amount, currency, and transaction through the adapter bound to the saved provider mode. Keep code readiness separate from configuring or activating LIVE.
