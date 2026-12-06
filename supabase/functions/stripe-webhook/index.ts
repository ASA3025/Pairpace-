// Pairpace: Stripe webhook.
// Stripe calls this after checkout and whenever a subscription changes.
// It sets pairs.paid_until so both partners get access, remembers who paid,
// and gives referral rewards.
//
// Needs two secrets (Supabase -> Edge Functions -> Secrets):
//   STRIPE_SECRET_KEY      (sk_live_... or sk_test_...)
//   STRIPE_WEBHOOK_SECRET  (whsec_...)
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
// Turn OFF "Verify JWT" for this function: Stripe can't send a Supabase login token.

import Stripe from "npm:stripe@17";
import { createClient } from "npm:@supabase/supabase-js@2";

const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") ?? "");
const cryptoProvider = Stripe.createSubtleCryptoProvider();
const db = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIVE = new Set(["active", "trialing", "past_due"]);
const REFERRAL_CREDIT_PENCE = 499; // one month free
const REFERRAL_TRIAL_DAYS = 30;    // or 30 extra days if the referrer isn't paying yet

// client_reference_id is "<pairId>" or "<pairId>__<userId>" (who pressed Go Pro).
function parseRef(ref: string | null | undefined): { pairId?: string; userId?: string } {
  if (!ref) return {};
  const [pairId, userId] = String(ref).split("__");
  return { pairId: UUID.test(pairId ?? "") ? pairId : undefined, userId: UUID.test(userId ?? "") ? userId : undefined };
}

// Newer Stripe API versions moved current_period_end onto the subscription item.
function periodEnd(sub: any): string | null {
  const t = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end;
  return t ? new Date(t * 1000).toISOString() : null;
}

async function syncSubscription(subId: string, pairIdHint?: string, payer?: string): Promise<string | undefined> {
  const sub: any = await stripe.subscriptions.retrieve(subId);
  const pairId = pairIdHint ?? (UUID.test(sub.metadata?.pair_id ?? "") ? sub.metadata.pair_id : undefined);
  const update: Record<string, unknown> = {
    paid_until: LIVE.has(sub.status) ? periodEnd(sub) : new Date().toISOString(),
    stripe_customer_id: typeof sub.customer === "string" ? sub.customer : sub.customer?.id ?? null,
    stripe_subscription_id: sub.id,
  };
  const payerId = payer ?? (UUID.test(sub.metadata?.paid_by ?? "") ? sub.metadata.paid_by : undefined);
  if (payerId) update.paid_by = payerId;

  const q = db.from("pairs").update(update);
  const { data, error } = pairId ? await q.eq("id", pairId).select("id") : await q.eq("stripe_subscription_id", sub.id).select("id");
  if (error) {
    // Older database without the paid_by column: retry without it.
    if (/paid_by/.test(error.message ?? "")) {
      delete update.paid_by;
      const q2 = db.from("pairs").update(update);
      const r2 = pairId ? await q2.eq("id", pairId).select("id") : await q2.eq("stripe_subscription_id", sub.id).select("id");
      if (r2.error) throw r2.error;
      return r2.data?.[0]?.id;
    }
    throw error;
  }
  return data?.[0]?.id;
}

// When a referred pair makes its first real payment, reward the pair that invited them.
async function rewardReferrer(pairId: string) {
  const { data: pair, error } = await db.from("pairs").select("id, referred_by, referral_rewarded").eq("id", pairId).maybeSingle();
  if (error || !pair || !pair.referred_by || pair.referral_rewarded) return; // no referral columns yet, or nothing to do

  // Claim the reward first so retries can't pay out twice.
  const { data: claimed } = await db.from("pairs").update({ referral_rewarded: true })
    .eq("id", pairId).eq("referral_rewarded", false).select("id");
  if (!claimed?.length) return;

  const { data: ref } = await db.from("pairs").select("id, stripe_customer_id, paid_until, trial_ends_at").eq("id", pair.referred_by).maybeSingle();
  if (!ref) return;
  const paying = ref.stripe_customer_id && ref.paid_until && new Date(ref.paid_until).getTime() > Date.now();
  if (paying) {
    await stripe.customers.createBalanceTransaction(ref.stripe_customer_id, {
      amount: -REFERRAL_CREDIT_PENCE,
      currency: "gbp",
      description: "Pairpace referral: one month free",
    });
  } else {
    const base = Math.max(Date.now(), ref.trial_ends_at ? new Date(ref.trial_ends_at).getTime() : 0);
    await db.from("pairs").update({ trial_ends_at: new Date(base + REFERRAL_TRIAL_DAYS * 86_400_000).toISOString() }).eq("id", ref.id);
  }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const signature = req.headers.get("stripe-signature");
  const body = await req.text();
  let event: any;
  try {
    event = await stripe.webhooks.constructEventAsync(
      body, signature ?? "", Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "", undefined, cryptoProvider,
    );
  } catch (_e) {
    return new Response("Invalid signature", { status: 400 });
  }

  try {
    const obj = event.data.object;
    switch (event.type) {
      case "checkout.session.completed": {
        const { pairId, userId } = parseRef(obj.client_reference_id);
        if (obj.subscription && pairId) {
          // Remember which pair (and who paid) for future renewals.
          await stripe.subscriptions.update(obj.subscription, {
            metadata: { pair_id: pairId, ...(userId ? { paid_by: userId } : {}) },
          });
          await syncSubscription(obj.subscription, pairId, userId);
        }
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
        await syncSubscription(obj.id);
        break;
      case "invoice.paid":
      case "invoice.payment_succeeded": {
        const subId = obj.subscription ?? obj.parent?.subscription_details?.subscription;
        if (subId) {
          const pairId = await syncSubscription(typeof subId === "string" ? subId : subId.id);
          if (pairId && (obj.amount_paid ?? 0) > 0) await rewardReferrer(pairId);
        }
        break;
      }
    }
  } catch (e) {
    console.error(e);
    return new Response("Webhook handler failed", { status: 500 }); // Stripe will retry
  }
  return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
});
