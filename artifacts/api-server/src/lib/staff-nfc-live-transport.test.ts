import { describe, expect, it, vi } from "vitest";
import { StaffNfcFlutterwaveLiveAdapter } from "./staff-nfc-live-transport";
import { STAFF_NFC_LIVE_RELEASE } from "./staff-nfc-live-config";

const reference = "staffnfc_live_1234567890abcdef1234567890abcdef";
const callbackUrl = "https://educore.example.org/my-nfc-subscription";

function liveEnv(released = true): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    EDUCORE_FLUTTERWAVE_MODE: "LIVE",
    FLUTTERWAVE_LIVE_SECRET_KEY: "FLWSECK-fictional-live-secret",
    FLUTTERWAVE_LIVE_WEBHOOK_VERIF_HASH: "fictional-live-webhook-verifier-123",
    FLUTTERWAVE_TEST_WEBHOOK_VERIF_HASH: "fictional-test-webhook-verifier-456",
    ...(released ? { EDUCORE_STAFF_NFC_LIVE_RELEASE: STAFF_NFC_LIVE_RELEASE } : {}),
    EDUCORE_STAFF_NFC_LIVE_CALLBACK_URL: callbackUrl,
    EDUCORE_STAFF_NFC_LIVE_WEBHOOK_URL: "https://educore.example.org/api/webhooks/flutterwave/staff-nfc",
  };
}

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify({ status: "success", data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("teacher Flutterwave LIVE transport", () => {
  it("initializes a fixed NGN 2,000 checkout with no school split", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response({
      link: "https://checkout.flutterwave.com/v3/hosted/pay/fictional-session",
      tx_ref: reference,
    }));
    const env = liveEnv();
    const adapter = new StaffNfcFlutterwaveLiveAdapter(env, { fetch });

    await expect(adapter.initializePayment({
      reference, amountMinor: 200_000, currency: "NGN",
      email: "teacher@example.invalid", returnUrl: callbackUrl,
    })).resolves.toEqual({
      reference,
      checkoutUrl: "https://checkout.flutterwave.com/v3/hosted/pay/fictional-session",
    });

    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe("https://api.flutterwave.com/v3/payments");
    const body = JSON.parse(String(request?.body));
    expect(body).toMatchObject({
      tx_ref: reference,
      amount: 2000,
      currency: "NGN",
      redirect_url: callbackUrl,
      customer: { email: "teacher@example.invalid" },
    });
    expect(body).not.toHaveProperty("subaccounts");
    expect(body).not.toHaveProperty("meta.schoolId");
  });

  it("does not initialize when the separate teacher release is absent", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const adapter = new StaffNfcFlutterwaveLiveAdapter(liveEnv(false), { fetch });
    await expect(adapter.initializePayment({
      reference, amountMinor: 200_000, currency: "NGN",
      email: "teacher@example.invalid", returnUrl: callbackUrl,
    })).rejects.toThrow("Teacher LIVE checkout release is blocked");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("independently verifies the original reference, amount, currency, and full charge", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response({
      id: 912345,
      tx_ref: reference,
      currency: "NGN",
      amount: 2000,
      charged_amount: 2000,
      status: "successful",
      app_fee: 10,
      flw_ref: "FLW-TEACHER-123",
      created_at: "2026-11-28T10:15:30.000Z",
    }));
    const adapter = new StaffNfcFlutterwaveLiveAdapter(liveEnv(), { fetch });

    await expect(adapter.verifyPayment({
      reference, amountMinor: 200_000, currency: "NGN", providerTransactionId: "912345",
    })).resolves.toMatchObject({
      reference,
      amountMinor: 200_000,
      currency: "NGN",
      status: "succeeded",
      providerTransactionId: "912345",
      providerFeeMinor: 1000,
      providerFlwReference: "FLW-TEACHER-123",
    });
    expect(fetch.mock.calls[0]?.[0]).toBe("https://api.flutterwave.com/v3/transactions/912345/verify");
  });

  it.each([
    ["another reference", { tx_ref: "staffnfc_live_other1234567890abcdef" }],
    ["another currency", { currency: "USD" }],
    ["another amount", { amount: 2001 }],
    ["a partial charge", { charged_amount: 1999 }],
    ["a split transaction", { subaccounts: [{ id: "RS_FictionalSchool123" }] }],
  ])("rejects a LIVE transaction with %s", async (_label, override) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response({
      id: "912345",
      tx_ref: reference,
      currency: "NGN",
      amount: 2000,
      charged_amount: 2000,
      status: "successful",
      ...override,
    }));
    const adapter = new StaffNfcFlutterwaveLiveAdapter(liveEnv(), { fetch });
    await expect(adapter.verifyPayment({
      reference, amountMinor: 200_000, currency: "NGN", providerTransactionId: "912345",
    })).rejects.toThrow();
  });

  it("keeps provider-pending results pending and never grants success from a callback alone", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response({
      id: "912345",
      tx_ref: reference,
      currency: "NGN",
      amount: 2000,
      charged_amount: 0,
      status: "pending",
    }));
    const adapter = new StaffNfcFlutterwaveLiveAdapter(liveEnv(), { fetch });
    await expect(adapter.verifyPayment({
      reference, amountMinor: 200_000, currency: "NGN", providerTransactionId: "912345",
    })).resolves.toMatchObject({ status: "pending" });
  });

  it("recovers a delayed payment by saved reference without requiring a callback transaction ID", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response({ id: "912345", tx_ref: reference }))
      .mockResolvedValueOnce(response({
        id: "912345",
        tx_ref: reference,
        currency: "NGN",
        amount: 2000,
        charged_amount: 2000,
        status: "successful",
      }));
    const adapter = new StaffNfcFlutterwaveLiveAdapter(liveEnv(), { fetch });
    await expect(adapter.verifyCheckoutStatus({
      reference, amountMinor: 200_000, currency: "NGN",
    })).resolves.toMatchObject({
      status: "succeeded",
      providerTransactionId: "912345",
      reference,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]?.[0]).toBe(
      `https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`,
    );
    expect(fetch.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
  });

  it("can authenticate a delayed signed webhook even after new teacher checkout is closed", () => {
    const adapter = new StaffNfcFlutterwaveLiveAdapter(liveEnv(false), { fetch: vi.fn() });
    expect(() => adapter.authenticateWebhook({
      "verif-hash": "fictional-live-webhook-verifier-123",
    })).not.toThrow();
    expect(() => adapter.authenticateWebhook({
      "verif-hash": "fictional-test-webhook-verifier-456",
    })).toThrow();
  });

  it("submits one refund request and verifies the exact amount before accepting it", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response({
      id: "777",
      transaction_id: "912345",
      amount_refunded: 2000,
      status: "completed-bank-transfer",
    }));
    const adapter = new StaffNfcFlutterwaveLiveAdapter(liveEnv(), { fetch });
    await expect(adapter.requestRefund({
      providerTransactionId: "912345",
      amountMinor: 200_000,
      currency: "NGN",
      reason: "Teacher subscription refund",
    })).resolves.toMatchObject({
      providerRefundId: "777",
      providerTransactionId: "912345",
      amountMinor: 200_000,
      status: "succeeded",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe("https://api.flutterwave.com/v3/transactions/912345/refund");
  });
});
