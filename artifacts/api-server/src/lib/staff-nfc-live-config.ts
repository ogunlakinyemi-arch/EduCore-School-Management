import { isIP } from "node:net";
import { flutterwaveLiveStatus } from "./flutterwave-live-config";

export const STAFF_NFC_LIVE_RELEASE = "TEACHER_NFC_DIRECT_2000_V1";

function publicHttpsUrl(value: string | undefined, path: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    const publicHostname = hostname.includes(".")
      && !isIP(hostname)
      && !/(?:^|\.)(?:localhost|local|internal)$/.test(hostname)
      && !/(?:^|\.)replit\.dev$/.test(hostname);
    if (url.protocol !== "https:" || !publicHostname || url.username || url.password
        || url.port || url.search || url.hash || url.pathname !== path) return null;
    return url.href;
  } catch {
    return null;
  }
}

/**
 * Teacher LIVE checkout has its own exact release token and callback
 * registration. Student release flags and merchant-scope reviews are not read.
 * Provider credentials alone never release checkout.
 */
export function staffNfcLiveConfiguration(env: NodeJS.ProcessEnv = process.env) {
  const providerConfigurationReady = flutterwaveLiveStatus(env).configurationReady;
  const releaseApproved = env.EDUCORE_STAFF_NFC_LIVE_RELEASE === STAFF_NFC_LIVE_RELEASE;
  const callbackUrl = publicHttpsUrl(
    env.EDUCORE_STAFF_NFC_LIVE_CALLBACK_URL,
    "/my-nfc-subscription",
  );
  const expectedWebhookUrl = callbackUrl
    ? new URL("/api/webhooks/flutterwave/staff-nfc", callbackUrl).href
    : null;
  const webhookUrl = env.EDUCORE_STAFF_NFC_LIVE_WEBHOOK_URL ?? null;
  const callbackReady = callbackUrl !== null;
  const webhookReady = expectedWebhookUrl !== null && webhookUrl === expectedWebhookUrl;

  return {
    providerConfigurationReady,
    releaseApproved,
    callbackReady,
    webhookReady,
    callbackUrl,
    webhookUrl: webhookReady ? webhookUrl : null,
    checkoutReady: providerConfigurationReady && releaseApproved && callbackReady && webhookReady,
  } as const;
}
