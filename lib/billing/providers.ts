/**
 * Server-Only Payment Provider Abstraction & Cryptographic Webhook Verifier.
 *
 * Security & Commercial Integrity Invariants:
 * - Never invents successful payments or fake subscription renewals.
 * - Supports real Stripe Checkout / Stripe-Signature HMAC-SHA256 when `STRIPE_SECRET_KEY`
 *   and `STRIPE_WEBHOOK_SECRET` are configured via server environment variables.
 * - Supports generic HMAC-SHA256 webhook verification (`X-Slate-Signature: t=...,v1=...`)
 *   via `BILLING_WEBHOOK_SECRET` with constant-time `crypto.timingSafeEqual` and
 *   5-minute replay-attack timestamp window.
 * - Never logs or exposes payment secrets to the browser.
 */

import crypto from 'node:crypto';
import type {
  BillingInterval,
  PaymentProviderKey,
  PaymentProviderStatus,
  SubscriptionPlanRecord,
} from './types';

export interface CheckoutSessionRequest {
  organizationId: string;
  organizationName: string;
  customerEmail: string;
  plan: SubscriptionPlanRecord;
  billingInterval: BillingInterval;
  successUrl: string;
  cancelUrl: string;
}

export interface CheckoutSessionResult {
  providerKey: PaymentProviderKey;
  configured: boolean;
  checkoutUrl: string | null;
  providerSessionId: string | null;
  message: string;
}

export interface NormalizedWebhookEvent {
  providerKey: PaymentProviderKey;
  providerEventId: string;
  eventType:
    | 'invoice.paid'
    | 'invoice.payment_failed'
    | 'customer.subscription.updated'
    | 'customer.subscription.deleted'
    | 'checkout.session.completed'
    | 'unknown';
  organizationId: string | null;
  planKey: string | null;
  billingInterval: BillingInterval | null;
  providerCustomerId: string | null;
  providerSubscriptionId: string | null;
  providerInvoiceId: string | null;
  amountDueCents: number | null;
  amountPaidCents: number | null;
  currency: string | null;
  hostedInvoiceUrl: string | null;
  failureReason: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean | null;
  rawStatus: string | null;
  payloadSha256: string;
  rawPayload: Record<string, unknown>;
}

export interface PaymentProviderAdapter {
  readonly providerKey: PaymentProviderKey;
  isConfigured(): boolean;
  createCheckoutSession(req: CheckoutSessionRequest): Promise<CheckoutSessionResult>;
}

const MAX_WEBHOOK_TOLERANCE_SECONDS = 300; // 5 minutes replay protection window

export function getPaymentProviderStatus(): PaymentProviderStatus {
  const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() ?? '';
  const stripeConfigured = stripeKey.length > 0 && !stripeKey.includes('replace_with');
  const webhookSecret =
    (process.env.STRIPE_WEBHOOK_SECRET?.trim() || process.env.BILLING_WEBHOOK_SECRET?.trim()) ?? '';
  const webhookSecretConfigured =
    webhookSecret.length >= 16 && !webhookSecret.includes('replace_with');

  return {
    activeProvider: stripeConfigured ? 'stripe' : 'unconfigured',
    stripeConfigured,
    webhookSecretConfigured,
    supportedEvents: [
      'checkout.session.completed',
      'invoice.paid',
      'invoice.payment_failed',
      'customer.subscription.updated',
      'customer.subscription.deleted',
    ],
  };
}

/**
 * Generates an HMAC-SHA256 webhook signature header (`t=<unix>,v1=<hex>`) using the same
 * canonical signed payload format (`${timestamp}.${rawBody}`) used by Stripe & Slate webhooks.
 */
export function signWebhookPayload(
  rawBody: string,
  secret: string,
  timestampSeconds = Math.floor(Date.now() / 1000),
): string {
  const signedPayload = `${timestampSeconds}.${rawBody}`;
  const digest = crypto.createHmac('sha256', secret).update(signedPayload, 'utf8').digest('hex');
  return `t=${timestampSeconds},v1=${digest}`;
}

/**
 * Verifies a Stripe-compatible `t=<unix>,v1=<hex>` HMAC-SHA256 signature header
 * against raw request bytes using constant-time comparison and a replay window.
 */
export function verifyWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string | undefined;
  secret: string;
  toleranceSeconds?: number;
  nowSeconds?: number;
}): { valid: boolean; reason?: string; timestampSeconds?: number } {
  const {
    rawBody,
    signatureHeader,
    secret,
    toleranceSeconds = MAX_WEBHOOK_TOLERANCE_SECONDS,
    nowSeconds = Math.floor(Date.now() / 1000),
  } = params;

  if (!secret || secret.trim().length < 16) {
    return { valid: false, reason: 'Webhook signing secret is not configured on the server.' };
  }
  if (!signatureHeader || !signatureHeader.trim()) {
    return { valid: false, reason: 'Missing webhook signature header.' };
  }

  const parts = signatureHeader.split(',').map((p) => p.trim());
  let timestampStr: string | null = null;
  const signatures: string[] = [];

  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === 't') {
      timestampStr = val;
    } else if (key === 'v1' && /^[a-f0-9]{64}$/i.test(val)) {
      signatures.push(val.toLowerCase());
    }
  }

  if (!timestampStr || !/^\d+$/.test(timestampStr) || signatures.length === 0) {
    return { valid: false, reason: 'Malformed webhook signature header format.' };
  }

  const timestampSeconds = Number(timestampStr);
  if (!Number.isFinite(timestampSeconds)) {
    return { valid: false, reason: 'Invalid webhook signature timestamp.' };
  }

  if (Math.abs(nowSeconds - timestampSeconds) > toleranceSeconds) {
    return {
      valid: false,
      reason: `Webhook timestamp outside allowed ${toleranceSeconds}s replay window.`,
    };
  }

  const expectedHex = crypto
    .createHmac('sha256', secret.trim())
    .update(`${timestampSeconds}.${rawBody}`, 'utf8')
    .digest('hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');

  for (const candidateHex of signatures) {
    const candidateBuf = Buffer.from(candidateHex, 'hex');
    if (
      candidateBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(candidateBuf, expectedBuf)
    ) {
      return { valid: true, timestampSeconds };
    }
  }

  return { valid: false, reason: 'Webhook HMAC signature verification failed.' };
}

/**
 * Stripe REST API Payment Provider Adapter (zero extra SDK needed; standard HTTPS fetch).
 */
class StripePaymentProvider implements PaymentProviderAdapter {
  public readonly providerKey: PaymentProviderKey = 'stripe';

  public isConfigured(): boolean {
    const key = process.env.STRIPE_SECRET_KEY?.trim() ?? '';
    return key.length > 0 && !key.includes('replace_with');
  }

  public async createCheckoutSession(req: CheckoutSessionRequest): Promise<CheckoutSessionResult> {
    const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
    if (!secretKey || secretKey.includes('replace_with')) {
      return {
        providerKey: 'unconfigured',
        configured: false,
        checkoutUrl: null,
        providerSessionId: null,
        message:
          'Stripe is not configured in server environment variables (STRIPE_SECRET_KEY). Subscription saved as pending_payment; no payment was invented.',
      };
    }

    const priceId =
      req.billingInterval === 'annual'
        ? req.plan.stripeAnnualPriceId
        : req.plan.stripeMonthlyPriceId;

    if (!priceId) {
      return {
        providerKey: 'stripe',
        configured: true,
        checkoutUrl: null,
        providerSessionId: null,
        message: `Plan "${req.plan.name}" does not have a Stripe ${req.billingInterval} price ID configured yet. Subscription remains pending_payment until a Platform Admin configures the Stripe price ID or a verified payment webhook arrives.`,
      };
    }

    const form = new URLSearchParams();
    form.set('mode', 'subscription');
    form.set('success_url', req.successUrl);
    form.set('cancel_url', req.cancelUrl);
    form.set('customer_email', req.customerEmail);
    form.set('client_reference_id', req.organizationId);
    form.set('line_items[0][price]', priceId);
    form.set('line_items[0][quantity]', '1');
    form.set('metadata[organization_id]', req.organizationId);
    form.set('metadata[plan_key]', req.plan.planKey);
    form.set('metadata[billing_interval]', req.billingInterval);

    const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });

    const body = (await response.json().catch(() => ({}))) as {
      id?: string;
      url?: string;
      error?: { message?: string };
    };

    if (!response.ok || !body.url || !body.id) {
      throw new Error(
        body.error?.message ?? `Payment provider rejected checkout session creation (${response.status}).`,
      );
    }

    return {
      providerKey: 'stripe',
      configured: true,
      checkoutUrl: body.url,
      providerSessionId: body.id,
      message: 'External checkout session created. Subscription activates only upon verified payment webhook.',
    };
  }
}

class UnconfiguredPaymentProvider implements PaymentProviderAdapter {
  public readonly providerKey: PaymentProviderKey = 'unconfigured';

  public isConfigured(): boolean {
    return false;
  }

  public async createCheckoutSession(req: CheckoutSessionRequest): Promise<CheckoutSessionResult> {
    return {
      providerKey: 'unconfigured',
      configured: false,
      checkoutUrl: null,
      providerSessionId: null,
      message: `No payment provider is configured for "${req.plan.name}" (${req.billingInterval}). Subscription moved to pending_payment; Slate AI never fabricates successful payments. Configure STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET or send a signed billing webhook to activate.`,
    };
  }
}

export function getActivePaymentProvider(): PaymentProviderAdapter {
  const stripe = new StripePaymentProvider();
  return stripe.isConfigured() ? stripe : new UnconfiguredPaymentProvider();
}

function safeIsoFromUnixOrString(val: unknown): string | null {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return new Date(val * 1000).toISOString();
  }
  if (typeof val === 'string' && val.trim()) {
    const parsed = new Date(val);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

/**
 * Parses and normalizes a Stripe-compatible or Slate webhook JSON event into a typed structure.
 */
export function normalizeWebhookEvent(
  providerKey: PaymentProviderKey,
  rawBody: string,
): NormalizedWebhookEvent {
  const payloadSha256 = crypto.createHash('sha256').update(rawBody, 'utf8').digest('hex');
  const parsed = JSON.parse(rawBody) as Record<string, unknown>;

  const providerEventId =
    typeof parsed.id === 'string' && parsed.id.trim().length >= 3 ? parsed.id.trim() : '';
  if (!providerEventId) {
    throw new Error('Webhook payload is missing required event "id" for idempotency tracking.');
  }

  const rawType = typeof parsed.type === 'string' ? parsed.type.trim() : 'unknown';
  const knownTypes = new Set([
    'invoice.paid',
    'invoice.payment_failed',
    'customer.subscription.updated',
    'customer.subscription.deleted',
    'checkout.session.completed',
  ]);
  const eventType = (
    knownTypes.has(rawType) ? rawType : 'unknown'
  ) as NormalizedWebhookEvent['eventType'];

  const dataWrapper = (parsed.data as { object?: Record<string, unknown> } | undefined)?.object;
  const obj: Record<string, unknown> = dataWrapper ?? (parsed.object as Record<string, unknown>) ?? parsed;
  const metadata = (obj.metadata as Record<string, unknown> | undefined) ?? {};

  const organizationId =
    (typeof metadata.organization_id === 'string' && metadata.organization_id.trim()) ||
    (typeof obj.organization_id === 'string' && obj.organization_id.trim()) ||
    (typeof obj.client_reference_id === 'string' && obj.client_reference_id.trim()) ||
    null;

  const planKey =
    (typeof metadata.plan_key === 'string' && metadata.plan_key.trim()) ||
    (typeof obj.plan_key === 'string' && obj.plan_key.trim()) ||
    null;

  const rawInterval =
    (typeof metadata.billing_interval === 'string' && metadata.billing_interval.trim()) ||
    (typeof obj.billing_interval === 'string' && obj.billing_interval.trim()) ||
    null;
  const billingInterval: BillingInterval | null =
    rawInterval === 'annual' ? 'annual' : rawInterval === 'monthly' ? 'monthly' : null;

  const hostedInvoiceUrlRaw =
    typeof obj.hosted_invoice_url === 'string' ? obj.hosted_invoice_url.trim() : null;
  let hostedInvoiceUrl: string | null = null;
  if (hostedInvoiceUrlRaw) {
    try {
      const u = new URL(hostedInvoiceUrlRaw);
      if (u.protocol === 'https:') hostedInvoiceUrl = u.toString();
    } catch {
      hostedInvoiceUrl = null;
    }
  }

  return {
    providerKey,
    providerEventId,
    eventType,
    organizationId,
    planKey,
    billingInterval,
    providerCustomerId: typeof obj.customer === 'string' ? obj.customer : null,
    providerSubscriptionId:
      typeof obj.subscription === 'string'
        ? obj.subscription
        : rawType.startsWith('customer.subscription.') && typeof obj.id === 'string'
          ? obj.id
          : null,
    providerInvoiceId:
      rawType.startsWith('invoice.') && typeof obj.id === 'string'
        ? obj.id
        : typeof obj.invoice === 'string'
          ? obj.invoice
          : null,
    amountDueCents: typeof obj.amount_due === 'number' ? Math.round(obj.amount_due) : null,
    amountPaidCents: typeof obj.amount_paid === 'number' ? Math.round(obj.amount_paid) : null,
    currency: typeof obj.currency === 'string' ? obj.currency.toLowerCase() : null,
    hostedInvoiceUrl,
    failureReason:
      typeof obj.failure_reason === 'string'
        ? obj.failure_reason
        : typeof (obj.last_finalization_error as { message?: string } | undefined)?.message === 'string'
          ? (obj.last_finalization_error as { message: string }).message
          : null,
    periodStart: safeIsoFromUnixOrString(obj.period_start ?? obj.current_period_start),
    periodEnd: safeIsoFromUnixOrString(obj.period_end ?? obj.current_period_end),
    cancelAtPeriodEnd:
      typeof obj.cancel_at_period_end === 'boolean' ? obj.cancel_at_period_end : null,
    rawStatus: typeof obj.status === 'string' ? obj.status : null,
    payloadSha256,
    rawPayload: parsed,
  };
}
