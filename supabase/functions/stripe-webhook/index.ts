// Pairpace: Stripe webhook.
// Stripe calls this after checkout and whenever a subscription changes.
// It sets pairs.paid_until so both partners get access.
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

// Newer Stripe API versions moved current_period_end onto the subscription item.
function periodEnd(sub: any): string | null {
  const t = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end;
  return t ? new Date(t * 1000).toISOString() : null;
}

async function syncSubscription(subId: string, pairIdHint?: string) {
  const sub: any = await stripe.subscriptions.retrieve(subId);
  const pairId = pairIdHint ?? sub.metadata?.pair_id;
  const update = {
    paid_until: LIVE.has(sub.status) ? periodEnd(sub) : new Date().toISOString(),
    stripe_customer_id: typeof sub.customer === "string" ? sub.customer : sub.customer?.id ?? null,
    stripe_subscription_id: sub.id,
  };
  const q = db.from("pairs").update(update);
  const { error } = pairId && UUID.test(pairId) ? await q.eq("id", pairId) : await q.eq("stripe_subscription_id", sub.id);
  if (error) throw error;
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
        const pairId = obj.client_reference_id;
        if (obj.subscription && pairId && UUID.test(pairId)) {
          // Remember which pair this subscription belongs to for future renewals.
          await stripe.subscriptions.update(obj.subscription, { metadata: { pair_id: pairId } });
          await syncSubscription(obj.subscription, pairId);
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
        if (subId) await syncSubscription(typeof subId === "string" ? subId : subId.id);
        break;
      }
    }
  } catch (e) {
    console.error(e);
    return new Response("Webhook handler failed", { status: 500 }); // Stripe will retry
  }
  return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
});
