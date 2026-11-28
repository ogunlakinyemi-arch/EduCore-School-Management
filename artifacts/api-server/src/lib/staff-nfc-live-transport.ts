import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import {
  PaymentProviderError,
  parseFlutterwaveRefund,
  type ExpectedPayment,
  type FeePaymentStatus,
  type FlutterwaveRefundResult,
  type InitializePaymentInput,
  type InitializePaymentResult,
  type PaymentProviderAdapter,
  type VerifiedPayment,
  type VerifyPaymentInput,
  type WebhookInput,
  type WebhookResult,
} from "./fee-providers";
import { flutterwaveLiveStatus, flutterwaveLiveWebhookVerifier } from "./flutterwave-live-config";
import { staffNfcLiveConfiguration } from "./staff-nfc-live-config";

const STAFF_AMOUNT_MINOR = 200_000;
const STAFF_REFERENCE = /^staffnfc_live_[A-Za-z0-9_-]{8,80}$/;
const TRANSACTION_ID = /^[1-9][0-9]{0,15}$/;
const CURRENCY = "NGN";

type JsonObject = Record<string, unknown>;

function fail(message: string): never {
  throw new PaymentProviderError(message);
}

function object(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as JsonObject
    : null;
}

function amountMinor(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const text = String(value);
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,2}))?$/.exec(text);
  if (!match) return null;
  const whole = Number(match[1]);
  const fractional = Number((match[2] ?? "").padEnd(2, "0"));
  const result = whole * 100 + fractional;
  return Number.isSafeInteger(result) ? result : null;
}

function transactionId(value: unknown): string | null {
  const id = typeof value === "number" && Number.isSafeInteger(value) ? String(value)
    : typeof value === "string" ? value : "";
  return TRANSACTION_ID.test(id) && BigInt(id) <= BigInt(Number.MAX_SAFE_INTEGER) ? id : null;
}

function reference(value: unknown): string | null {
  return typeof value === "string" && STAFF_REFERENCE.test(value) ? value : null;
}

function safeCheckoutUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:"
      && url.hostname === "checkout.flutterwave.com"
      && !url.username && !url.password && !url.port
      && /^\/v3\/hosted\/pay\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)
      && !url.search && !url.hash;
  } catch {
    return false;
  }
}

function hasNoSplitEvidence(data: JsonObject): boolean {
  if (data.subaccounts != null && (!Array.isArray(data.subaccounts) || data.subaccounts.length !== 0)) {
    return false;
  }
  return ![
    "subaccount_id",
    "subaccount",
    "split",
    "split_ratio",
    "split_type",
    "split_value",
    "transaction_charge",
    "transaction_charge_type",
  ].some((key) => data[key] != null);
}

function expectedPayment(input: ExpectedPayment): void {
  if (!reference(input.reference) || input.amountMinor !== STAFF_AMOUNT_MINOR || input.currency !== CURRENCY) {
    fail("Teacher LIVE payment details are invalid");
  }
}

function header(headers: WebhookInput["headers"], name: string): string | undefined {
  const matches = Object.entries(headers).filter(([key]) => key.toLowerCase() === name.toLowerCase());
  if (matches.length !== 1) return undefined;
  const value = matches[0][1];
  return Array.isArray(value) ? value.length === 1 ? value[0] : undefined : value;
}

function parseWebhook(rawBody: WebhookInput["rawBody"]): JsonObject {
  try {
    const value = JSON.parse(typeof rawBody === "string" ? rawBody : Buffer.from(rawBody).toString("utf8"));
    const parsed = object(value);
    if (parsed) return parsed;
  } catch {
    // Do not include provider payloads or parsing details in errors.
  }
  return fail("Flutterwave webhook payload is invalid");
}

/**
 * Teacher-only Flutterwave LIVE adapter. It uses the dedicated LIVE credential
 * and never creates a subaccount/split checkout. Construction and unit tests do
 * not make provider requests.
 */
export class StaffNfcFlutterwaveLiveAdapter implements PaymentProviderAdapter {
  readonly provider = "flutterwave" as const;
  readonly mode = "LIVE" as const;
  private readonly secretKey: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetcher: typeof fetch;

  constructor(
    env: NodeJS.ProcessEnv = process.env,
    options: { fetch?: typeof fetch } = {},
  ) {
    if (!flutterwaveLiveStatus(env).configurationReady) {
      fail("Teacher LIVE provider configuration is unavailable");
    }
    this.env = env;
    this.secretKey = env.FLUTTERWAVE_LIVE_SECRET_KEY!;
    this.fetcher = options.fetch ?? fetch;
  }

  generateReference(): string {
    return `staffnfc_live_${randomUUID().replaceAll("-", "")}`;
  }

  validateAmount(value: number, currency: string): boolean {
    return value === STAFF_AMOUNT_MINOR && currency === CURRENCY;
  }

  async initializePayment(input: InitializePaymentInput): Promise<InitializePaymentResult> {
    expectedPayment(input);
    if (input.subaccounts?.length || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) {
      fail("Teacher LIVE checkout details are invalid");
    }
    const config = staffNfcLiveConfiguration(this.env);
    if (!config.checkoutReady || !config.callbackUrl || input.returnUrl !== config.callbackUrl) {
      fail("Teacher LIVE checkout release is blocked");
    }
    const data = await this.request("payments", {
      method: "POST",
      body: JSON.stringify({
        tx_ref: input.reference,
        amount: STAFF_AMOUNT_MINOR / 100,
        currency: CURRENCY,
        redirect_url: config.callbackUrl,
        customer: { email: input.email, ...(input.customerName ? { name: input.customerName } : {}) },
      }),
    });
    if (!safeCheckoutUrl(data.link)) fail("Flutterwave returned an invalid teacher checkout link");
    if (data.tx_ref != null && data.tx_ref !== input.reference) {
      fail("Flutterwave returned a different teacher payment reference");
    }
    return { reference: input.reference, checkoutUrl: data.link };
  }

  async verifyPayment(input: VerifyPaymentInput): Promise<VerifiedPayment> {
    expectedPayment(input);
    const id = transactionId(input.providerTransactionId);
    if (!id) fail("A valid Flutterwave transaction ID is required");
    const data = await this.request(`transactions/${encodeURIComponent(id)}/verify`, { method: "GET" });
    if (String(data.id) !== id
        || data.tx_ref !== input.reference
        || data.currency !== CURRENCY
        || amountMinor(data.amount) !== STAFF_AMOUNT_MINOR
        || !hasNoSplitEvidence(data)) {
      fail("Flutterwave teacher payment verification did not match the reserved payment");
    }

    const providerStatus = data.status;
    if (!["successful", "failed", "cancelled", "pending"].includes(String(providerStatus))) {
      fail("Flutterwave teacher payment status is unavailable");
    }
    const charged = data.charged_amount == null ? null : amountMinor(data.charged_amount);
    if (data.charged_amount != null && charged === null) {
      fail("Flutterwave teacher charged amount is invalid");
    }
    if (providerStatus === "successful" && charged !== STAFF_AMOUNT_MINOR) {
      fail("Flutterwave teacher charged amount does not match the reserved amount");
    }
    if ((providerStatus === "failed" || providerStatus === "cancelled") && charged !== 0) {
      fail("Flutterwave teacher failed payment has an uncertain charged amount");
    }
    if (providerStatus === "pending" && charged !== null
        && charged !== 0 && charged !== STAFF_AMOUNT_MINOR) {
      fail("Flutterwave teacher pending payment has an uncertain charged amount");
    }

    let fee: number | undefined;
    if (data.app_fee != null) {
      const parsedFee = amountMinor(data.app_fee);
      if (parsedFee === null || parsedFee > STAFF_AMOUNT_MINOR) {
        fail("Flutterwave teacher provider fee is invalid");
      }
      fee = parsedFee;
    }
    const status: FeePaymentStatus = providerStatus === "successful"
      ? "succeeded"
      : providerStatus === "failed" || providerStatus === "cancelled" ? "failed" : "pending";
    const paidAt = typeof data.created_at === "string" && Number.isFinite(Date.parse(data.created_at))
      ? new Date(data.created_at).toISOString()
      : undefined;
    return {
      reference: input.reference,
      amountMinor: STAFF_AMOUNT_MINOR,
      currency: CURRENCY,
      status,
      providerTransactionId: id,
      ...(status === "succeeded" && paidAt ? { paidAt } : {}),
      ...(fee === undefined ? {} : { providerFeeMinor: fee }),
      ...(typeof data.flw_ref === "string" && data.flw_ref.length > 0 && data.flw_ref.length <= 200
        ? { providerFlwReference: data.flw_ref }
        : {}),
      ...(charged === null ? {} : { providerChargedAmountMinor: charged }),
    };
  }

  async verifyCheckoutStatus(input: ExpectedPayment): Promise<VerifiedPayment> {
    expectedPayment(input);
    const data = await this.request(
      `transactions/verify_by_reference?tx_ref=${encodeURIComponent(input.reference)}`,
      { method: "GET" },
    );
    const id = transactionId(data.id);
    if (!id || data.tx_ref !== input.reference) fail("Flutterwave teacher checkout status is ambiguous");
    return this.verifyPayment({ ...input, providerTransactionId: id });
  }

  authenticateWebhook(headers: WebhookInput["headers"]): void {
    const expected = flutterwaveLiveWebhookVerifier(this.env);
    const supplied = header(headers, "verif-hash");
    if (!expected || !supplied
        || Buffer.byteLength(expected) !== Buffer.byteLength(supplied)
        || !timingSafeEqual(Buffer.from(expected), Buffer.from(supplied))) {
      fail("Flutterwave teacher webhook signature is invalid");
    }
  }

  async handleWebhook(input: WebhookInput): Promise<WebhookResult> {
    this.authenticateWebhook(input.headers);
    const event = parseWebhook(input.rawBody);
    const data = object(event.data);
    const txRef = data && reference(data.tx_ref);
    const id = data && transactionId(data.id);
    if (event.event !== "charge.completed" || !data || !txRef || !id) {
      fail("Flutterwave teacher webhook event is invalid");
    }
    const expected = await input.resolveExpectedPayment(txRef);
    if (!expected) fail("Flutterwave teacher payment reference is unknown");
    const payment = await this.verifyPayment({ ...expected, providerTransactionId: id });
    const digest = createHash("sha256")
      .update(typeof input.rawBody === "string" ? input.rawBody : Buffer.from(input.rawBody))
      .digest("hex");
    return {
      outcome: "verified",
      eventId: `flutterwave:teacher:${id}:${digest.slice(0, 16)}`,
      payment,
    };
  }

  async getPaymentStatus(input: VerifyPaymentInput): Promise<FeePaymentStatus> {
    return (await this.verifyPayment(input)).status;
  }

  async requestRefund(input: {
    providerTransactionId: string;
    amountMinor: number;
    currency: string;
    reason: string;
  }): Promise<FlutterwaveRefundResult> {
    const id = transactionId(input.providerTransactionId);
    if (!id || !Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0
        || input.amountMinor > STAFF_AMOUNT_MINOR || input.currency !== CURRENCY
        || input.reason.trim().length < 5 || input.reason.trim().length > 500) {
      fail("Flutterwave teacher refund details are invalid");
    }
    const data = await this.request(`transactions/${encodeURIComponent(id)}/refund`, {
      method: "POST",
      body: JSON.stringify({ amount: input.amountMinor / 100, comments: input.reason.trim() }),
    });
    const result = parseFlutterwaveRefund(data);
    if (result.providerTransactionId !== id || result.amountMinor !== input.amountMinor) {
      fail("Flutterwave teacher refund response did not match the request");
    }
    return result;
  }

  async verifyRefund(providerRefundId: string): Promise<FlutterwaveRefundResult> {
    const id = transactionId(providerRefundId);
    if (!id) fail("Flutterwave teacher refund ID is invalid");
    const data = await this.request(`refunds/${encodeURIComponent(id)}`, { method: "GET" });
    const result = parseFlutterwaveRefund(data);
    if (result.providerRefundId !== id) fail("Flutterwave teacher refund verification did not match");
    return result;
  }

  private async request(endpoint: string, init: RequestInit): Promise<JsonObject> {
    const timeout = AbortSignal.timeout(8_000);
    let response: Response;
    try {
      response = await this.fetcher(`https://api.flutterwave.com/v3/${endpoint}`, {
        ...init,
        redirect: "error",
        signal: timeout,
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
          "Content-Type": "application/json",
        },
      });
    } catch {
      fail("Flutterwave teacher provider request is unavailable");
    }
    if (!response.ok || !response.body) fail("Flutterwave teacher provider request is unavailable");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.length;
        if (size > 65_536) {
          await reader.cancel();
          fail("Flutterwave teacher provider response is too large");
        }
        chunks.push(part.value);
      }
    } catch (error) {
      if (error instanceof PaymentProviderError) throw error;
      fail("Flutterwave teacher provider response is unavailable");
    } finally {
      reader.releaseLock();
    }
    let body: JsonObject | null;
    try {
      body = object(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    } catch {
      fail("Flutterwave teacher provider response is invalid");
    }
    const data = body && object(body.data);
    if (body?.status !== "success" || !data) fail("Flutterwave teacher provider response is invalid");
    return data;
  }
}
