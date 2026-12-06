// Pairpace: leave a pair, or delete your account.
//
// POST { "action": "leave" }   -> leave your pair
// POST { "action": "delete" }  -> delete your account and everything you logged
//
// If the person who pays for Pro leaves or deletes their account, the subscription
// is set to cancel at the end of the paid period, so nobody keeps paying for a pair
// they're not in. The partner keeps Pro until then and can pay themselves after.
//
// Secrets: STRIPE_SECRET_KEY (already set for the webhook).
// Turn OFF "Verify JWT": this function checks the user's token itself.

import Stripe from "npm:stripe@17";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const stripeKey = Deno.env.get("STRIPE_SECRET_KEY") ?? "";
const stripe = stripeKey ? new Stripe(stripeKey) : null;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

function sessionIdOf(token: string): string {
  try {
    const part = token.split(".")[1] ?? "";
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    return String(JSON.parse(atob(b64)).session_id ?? "");
  } catch { return ""; }
}

async function leavePair(userId: string): Promise<{ cancelled: boolean }> {
  const { data: mem } = await db.from("pair_members").select("pair_id").eq("user_id", userId).maybeSingle();
  if (!mem) return { cancelled: false };
  const pairId = mem.pair_id as string;

  const { data: pair } = await db.from("pairs").select("*").eq("id", pairId).single();
  const { data: members } = await db.from("pair_members").select("user_id").eq("pair_id", pairId);
  const others = (members ?? []).map((m) => m.user_id as string).filter((id) => id !== userId);

  // Stop billing if the payer is leaving, or if nobody will be left in the pair.
  let cancelled = false;
  const payerLeaving = pair?.paid_by ? pair.paid_by === userId : true; // unknown payer: be safe
  if (pair?.stripe_subscription_id && stripe && (payerLeaving || others.length === 0)) {
    try {
      if (others.length === 0) await stripe.subscriptions.cancel(pair.stripe_subscription_id);
      else await stripe.subscriptions.update(pair.stripe_subscription_id, { cancel_at_period_end: true });
      cancelled = true;
    } catch (e) { console.error("stripe cancel failed", e); }
  }

  // Hand the pair to the partner so their data stays if the creator leaves or deletes.
  if (pair && pair.created_by === userId && others.length > 0) {
    await db.from("pairs").update({ created_by: others[0], ...(payerLeaving ? { paid_by: null } : {}) }).eq("id", pairId);
    // Splits are stored as the creator's share, so flip them for the new creator.
    const { data: splits } = await db.from("splits").select("station, creator_pct").eq("pair_id", pairId);
    for (const s of splits ?? []) {
      await db.from("splits").update({ creator_pct: 100 - (s.creator_pct as number) }).eq("pair_id", pairId).eq("station", s.station);
    }
  } else if (pair && payerLeaving && pair.paid_by === userId) {
    await db.from("pairs").update({ paid_by: null }).eq("id", pairId);
  }

  await db.from("pair_members").delete().eq("pair_id", pairId).eq("user_id", userId);
  if (others.length === 0) await db.from("pairs").delete().eq("id", pairId); // empty pair: remove it
  return { cancelled };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: { user }, error } = await db.auth.getUser(token);
  if (error || !user) return json({ error: "Please sign in again." }, 401);

  // If two-step sign-in is installed, this session must have entered its code.
  const sid = sessionIdOf(token);
  const check = await db.from("verified_sessions").select("session_id").eq("session_id", /^[0-9a-f-]{36}$/i.test(sid) ? sid : "00000000-0000-0000-0000-000000000000").maybeSingle();
  if (!check.error && !check.data) return json({ error: "Please enter your sign-in code first." }, 403);

  let action = "";
  try { action = String((await req.json()).action ?? ""); } catch { /* empty body */ }

  try {
    if (action === "leave") {
      const r = await leavePair(user.id);
      return json({ ok: true, ...r });
    }
    if (action === "delete") {
      const r = await leavePair(user.id);
      await db.from("push_subscriptions").delete().eq("user_id", user.id);
      const { error: delErr } = await db.auth.admin.deleteUser(user.id);
      if (delErr) throw delErr;
      return json({ ok: true, deleted: true, ...r });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "Something went wrong. Please try again, or email hello@pairpace.uk." }, 500);
  }
});
