import { describe, expect, it } from "vitest";
import { STAFF_NFC_LIVE_RELEASE, staffNfcLiveConfiguration } from "./staff-nfc-live-config";

function liveEnv(): NodeJS.ProcessEnv {
  const callback = "https://educore.example.org/my-nfc-subscription";
  return {
    NODE_ENV: "production",
    EDUCORE_FLUTTERWAVE_MODE: "LIVE",
    FLUTTERWAVE_LIVE_SECRET_KEY: "FLWSECK-fictional-live-secret",
    FLUTTERWAVE_LIVE_WEBHOOK_VERIF_HASH: "fictional-live-webhook-verifier-123",
    FLUTTERWAVE_TEST_WEBHOOK_VERIF_HASH: "fictional-test-webhook-verifier-456",
    EDUCORE_STAFF_NFC_LIVE_RELEASE: STAFF_NFC_LIVE_RELEASE,
    EDUCORE_STAFF_NFC_LIVE_CALLBACK_URL: callback,
    EDUCORE_STAFF_NFC_LIVE_WEBHOOK_URL: "https://educore.example.org/api/webhooks/flutterwave/staff-nfc",
  };
}

describe("teacher-only Flutterwave LIVE configuration", () => {
  it("requires the separate teacher release plus exact callback and webhook configuration", () => {
    expect(staffNfcLiveConfiguration(liveEnv())).toMatchObject({
      providerConfigurationReady: true,
      releaseApproved: true,
      callbackReady: true,
      webhookReady: true,
      callbackUrl: "https://educore.example.org/my-nfc-subscription",
      webhookUrl: "https://educore.example.org/api/webhooks/flutterwave/staff-nfc",
      checkoutReady: true,
    });
  });

  it("does not read or require the student LIVE release", () => {
    const env = liveEnv();
    Object.defineProperty(env, "EDUCORE_FLUTTERWAVE_DIRECT_RELEASE", {
      get() {
        throw new Error("Student release must not be read for teacher checkout");
      },
    });
    expect(staffNfcLiveConfiguration(env).checkoutReady).toBe(true);
  });

  it("a student release cannot enable teacher checkout", () => {
    const env = liveEnv();
    delete env.EDUCORE_STAFF_NFC_LIVE_RELEASE;
    env.EDUCORE_FLUTTERWAVE_DIRECT_RELEASE = "STUDENT_DIRECT_3200_V1";
    expect(staffNfcLiveConfiguration(env)).toMatchObject({
      releaseApproved: false,
      checkoutReady: false,
    });
  });

  it.each([
    ["wrong release token", { EDUCORE_STAFF_NFC_LIVE_RELEASE: "STUDENT_DIRECT_3200_V1" }],
    ["missing public callback", { EDUCORE_STAFF_NFC_LIVE_CALLBACK_URL: undefined }],
    ["callback on a Development host", { EDUCORE_STAFF_NFC_LIVE_CALLBACK_URL: "https://preview.replit.dev/my-nfc-subscription" }],
    ["wrong webhook endpoint", { EDUCORE_STAFF_NFC_LIVE_WEBHOOK_URL: "https://educore.example.org/api/webhooks/flutterwave/direct-student" }],
    ["TEST mode", { EDUCORE_FLUTTERWAVE_MODE: "TEST" }],
    ["non-production runtime", { NODE_ENV: "development" }],
  ])("blocks checkout when %s", (_label, override) => {
    expect(staffNfcLiveConfiguration({ ...liveEnv(), ...override }).checkoutReady).toBe(false);
  });

  it("does not expose provider credentials or imply LIVE readiness without a release", () => {
    const env = liveEnv();
    delete env.EDUCORE_STAFF_NFC_LIVE_RELEASE;
    const result = staffNfcLiveConfiguration(env);
    expect(result.checkoutReady).toBe(false);
    expect(JSON.stringify(result)).not.toContain("fictional");
  });
});
