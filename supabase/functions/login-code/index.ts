// Pairpace: emails a 6-digit sign-in code for the current session.
//
// Needs one secret (Supabase -> Edge Functions -> Secrets):
//   RESEND_API_KEY   (re_..., the same key you used for SMTP)
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided automatically.
// Turn OFF "Verify JWT" for this function: it checks the user's token itself.

import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const RESEND_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const FROM = "Pairpace <noreply@pairpace.uk>";
const CODE_MINUTES = 10;
const RESEND_COOLDOWN_SECONDS = 30;
const FRESH_SIGNUP_MINUTES = 15; // clicking the confirm-email link already proves inbox access

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

function jwtPayload(token: string): Record<string, unknown> {
  const part = token.split(".")[1] ?? "";
  const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  return JSON.parse(atob(b64));
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sixDigits(): string {
  const n = new Uint32Array(1);
  crypto.getRandomValues(n);
  return String(n[0] % 1_000_000).padStart(6, "0");
}

function emailHtml(code: string): string {
  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#F2F3F5;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F2F3F5;"><tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#FFFFFF;border-radius:16px;overflow:hidden;">
<tr><td style="background:#0F1013;padding:22px 28px;font-family:Arial,Helvetica,sans-serif;font-size:20px;font-weight:bold;color:#F4F5F7;">
<span style="display:inline-block;width:18px;height:18px;border-radius:9px;background:#E4FF3C;vertical-align:middle;"></span><span style="display:inline-block;width:18px;height:18px;border-radius:9px;background:#5AB8FF;margin-left:-6px;margin-right:10px;vertical-align:middle;"></span>Pairpace</td></tr>
<tr><td style="padding:32px 28px;font-family:Arial,Helvetica,sans-serif;">
<h1 style="margin:0 0 12px;font-size:24px;color:#0F1013;">Your sign-in code</h1>
<p style="margin:0 0 20px;font-size:16px;line-height:1.55;color:#3D414A;">Enter this code in Pairpace to finish signing in. It expires in ${CODE_MINUTES} minutes.</p>
<p style="margin:0 0 20px;font-size:34px;font-weight:bold;letter-spacing:8px;color:#0F1013;background:#F2F3F5;border-radius:12px;padding:16px 20px;display:inline-block;">${code}</p>
<p style="margin:0;font-size:14px;line-height:1.55;color:#6B707A;">Didn't try to sign in? Someone may know your password. Change it from the sign-in screen with "Forgot password?", and email hello@pairpace.uk if you're worried.</p>
</td></tr>
<tr><td style="padding:0 28px 28px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#8C919C;">Pairpace · pairpace.uk</td></tr>
</table></td></tr></table></body></html>`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Please sign in first." }, 401);

  // Checks the token with Supabase Auth (signature, expiry, not signed out).
  const { data: { user }, error: userErr } = await db.auth.getUser(token);
  if (userErr || !user || !user.email) return json({ error: "Your sign-in has expired. Please sign in again." }, 401);

  let sessionId = "";
  try { sessionId = String(jwtPayload(token).session_id ?? ""); } catch { /* handled below */ }
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return json({ error: "Please sign in again." }, 401);

  const { data: already } = await db.from("verified_sessions").select("session_id").eq("session_id", sessionId).maybeSingle();
  if (already) return json({ verified: true });

  // Just confirmed their email by clicking the link: that already proves inbox access.
  const confirmedAt = user.email_confirmed_at ? new Date(user.email_confirmed_at).getTime() : 0;
  if (confirmedAt && Date.now() - confirmedAt < FRESH_SIGNUP_MINUTES * 60_000) {
    await db.from("verified_sessions").upsert({ session_id: sessionId, user_id: user.id });
    return json({ verified: true });
  }

  const { data: existing } = await db.from("login_codes").select("sent_at").eq("session_id", sessionId).maybeSingle();
  if (existing) {
    const wait = RESEND_COOLDOWN_SECONDS - Math.floor((Date.now() - new Date(existing.sent_at).getTime()) / 1000);
    if (wait > 0) return json({ sent: true, wait });
  }

  const code = sixDigits();
  const { error: saveErr } = await db.from("login_codes").upsert({
    session_id: sessionId,
    user_id: user.id,
    code_hash: await sha256Hex(code + sessionId),
    expires_at: new Date(Date.now() + CODE_MINUTES * 60_000).toISOString(),
    attempts: 0,
    sent_at: new Date().toISOString(),
  });
  if (saveErr) { console.error(saveErr); return json({ error: "Couldn't create a code. Try again." }, 500); }

  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: FROM,
      to: [user.email],
      subject: `${code} is your Pairpace sign-in code`,
      html: emailHtml(code),
      text: `Your Pairpace sign-in code is ${code}. It expires in ${CODE_MINUTES} minutes. If you didn't try to sign in, change your password.`,
    }),
  });
  if (!r.ok) { console.error(await r.text()); return json({ error: "Couldn't send the email. Try again in a minute." }, 502); }

  return json({ sent: true, wait: RESEND_COOLDOWN_SECONDS });
});
