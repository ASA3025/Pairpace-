// Pairpace: notifications.
//
// GET                         -> { publicKey } for the app to subscribe to push (made on first use)
// POST (Database Webhook)     -> a session or high-five was added: push to the partner's devices
// POST { "task": "weekly" }   -> weekly summary email to every active pair (run by a Monday cron job)
//
// Secrets: NOTIFY_SECRET (any long random text; also put it in the webhook + cron headers
//          as x-notify-secret), RESEND_API_KEY.
// Turn OFF "Verify JWT" for this function.

import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const SECRET = Deno.env.get("NOTIFY_SECRET") ?? "";
const RESEND_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const APP_URL = "https://pairpace.uk/app/";
const FROM = "Pairpace <noreply@pairpace.uk>";
const KINDS: Record<string, string> = { run: "Run", stations: "Station work", strength: "Strength", simulation: "Race simulation", other: "Session" };

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-notify-secret",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

/* ---------- push keys ---------- */
let vapid: { publicKey: string; privateKey: string } | null = null;
async function getVapid() {
  if (vapid) return vapid;
  const { data } = await db.from("app_keys").select("name, value").in("name", ["vapid_public", "vapid_private"]);
  const pub = data?.find((r) => r.name === "vapid_public")?.value;
  const priv = data?.find((r) => r.name === "vapid_private")?.value;
  if (pub && priv) vapid = { publicKey: pub, privateKey: priv };
  else {
    const k = webpush.generateVAPIDKeys();
    // ignoreDuplicates: if two requests race, the first one's keys win.
    await db.from("app_keys").upsert([{ name: "vapid_public", value: k.publicKey }, { name: "vapid_private", value: k.privateKey }], { onConflict: "name", ignoreDuplicates: true });
    const again = await db.from("app_keys").select("name, value").in("name", ["vapid_public", "vapid_private"]);
    vapid = {
      publicKey: again.data?.find((r) => r.name === "vapid_public")?.value ?? k.publicKey,
      privateKey: again.data?.find((r) => r.name === "vapid_private")?.value ?? k.privateKey,
    };
  }
  webpush.setVapidDetails("mailto:hello@pairpace.uk", vapid.publicKey, vapid.privateKey);
  return vapid;
}

async function pushTo(userId: string, payload: Record<string, unknown>) {
  const { data: prof } = await db.from("profiles").select("notify_push").eq("id", userId).maybeSingle();
  if (prof && prof.notify_push === false) return 0;
  const { data: subs } = await db.from("push_subscriptions").select("endpoint, p256dh, auth").eq("user_id", userId);
  if (!subs?.length) return 0;
  await getVapid();
  let sent = 0;
  for (const s of subs) {
    try {
      const d = webpush.generateRequestDetails({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 60 * 60 * 12 });
      const r = await fetch(d.endpoint, { method: d.method, headers: d.headers as Record<string, string>, body: d.body });
      if (r.status === 404 || r.status === 410) await db.from("push_subscriptions").delete().eq("endpoint", s.endpoint); // phone unsubscribed
      else if (r.ok) sent++;
      else console.error("push failed", r.status, await r.text());
    } catch (e) { console.error("push error", e); }
  }
  return sent;
}

async function nameOf(userId: string) {
  const { data } = await db.from("profiles").select("display_name").eq("id", userId).maybeSingle();
  return (data?.display_name || "Your partner").trim();
}
async function partnersOf(pairId: string, exceptUser: string) {
  const { data } = await db.from("pair_members").select("user_id").eq("pair_id", pairId);
  return (data ?? []).map((m) => m.user_id as string).filter((id) => id !== exceptUser);
}

async function onInsert(table: string, rec: any) {
  if (table === "sessions") {
    const who = await nameOf(rec.user_id);
    const what = rec.title || KINDS[rec.kind] || "a session";
    const extra = [rec.minutes ? `${rec.minutes} min` : "", rec.distance_km ? `${Number(rec.distance_km)} km` : ""].filter(Boolean).join(" · ");
    for (const p of await partnersOf(rec.pair_id, rec.user_id)) {
      await pushTo(p, { title: `${who} just trained 🔥`, body: extra ? `${what} · ${extra}` : what, url: APP_URL + "#today", tag: "session-" + rec.id });
    }
  } else if (table === "cheers") {
    const { data: s } = await db.from("sessions").select("user_id, title, kind").eq("id", rec.session_id).maybeSingle();
    if (!s || s.user_id === rec.from_user) return;
    const who = await nameOf(rec.from_user);
    await pushTo(s.user_id, { title: `${who} high-fived you ✋`, body: s.title || KINDS[s.kind] || "Your session", url: APP_URL + "#today", tag: "cheer-" + rec.id });
  }
}

/* ---------- weekly email ---------- */
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
function mondayOf(d: Date) { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x; }
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

function streakWeeks(sessions: any[], members: string[], goal: number, lastMon: Date) {
  let n = 0;
  for (let w = 0; w < 52; w++) {
    const start = new Date(lastMon); start.setUTCDate(start.getUTCDate() - 7 * w);
    const end = new Date(start); end.setUTCDate(end.getUTCDate() + 7);
    const ok = members.every((u) => sessions.filter((s) => s.user_id === u && s.day >= isoDay(start) && s.day < isoDay(end)).length >= goal);
    if (!ok) break;
    n++;
  }
  return n;
}

function weeklyHtml(o: { to: string; partner: string; you: any; them: any; streak: number; goal: number; daysToGo: number | null; planLine: string }) {
  const row = (label: string, color: string, s: any) =>
    `<tr><td style="padding:10px 0;border-top:1px solid #E6E7EA;"><span style="display:inline-block;width:10px;height:10px;border-radius:5px;background:${color};margin-right:8px;"></span><b>${esc(label)}</b></td>
     <td style="padding:10px 0;border-top:1px solid #E6E7EA;text-align:right;">${s.count} session${s.count === 1 ? "" : "s"}${s.mins ? ` · ${Math.floor(s.mins / 60) ? Math.floor(s.mins / 60) + "h " : ""}${s.mins % 60}m` : ""}${s.km ? ` · ${s.km.toFixed(1)} km` : ""}</td></tr>`;
  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#F2F3F5;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F2F3F5;"><tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#FFFFFF;border-radius:16px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;">
<tr><td style="background:#0F1013;padding:22px 28px;font-size:20px;font-weight:bold;color:#F4F5F7;">
<span style="display:inline-block;width:18px;height:18px;border-radius:9px;background:#E4FF3C;vertical-align:middle;"></span><span style="display:inline-block;width:18px;height:18px;border-radius:9px;background:#5AB8FF;margin-left:-6px;margin-right:10px;vertical-align:middle;"></span>Pairpace</td></tr>
<tr><td style="padding:28px 28px 8px;">
<h1 style="margin:0 0 6px;font-size:24px;color:#0F1013;">Your week as a pair</h1>
<p style="margin:0 0 18px;font-size:15px;color:#3D414A;">${o.daysToGo !== null && o.daysToGo >= 0 ? `<b>${o.daysToGo} days</b> to race day. ` : ""}${o.streak ? `🔥 <b>${o.streak}-week streak</b> of you both hitting ${o.goal} sessions.` : `Goal: ${o.goal} sessions each per week.`}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:15px;color:#0F1013;">${row("You", "#C9E000", o.you)}${row(o.partner, "#5AB8FF", o.them)}</table>
${o.planLine ? `<p style="margin:18px 0 0;font-size:15px;color:#3D414A;">${o.planLine}</p>` : ""}
<p style="margin:22px 0 0;"><a href="${APP_URL}#today" style="display:inline-block;background:#0F1013;color:#E4FF3C;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:12px;">Open Pairpace</a></p>
</td></tr>
<tr><td style="padding:22px 28px 26px;font-size:12px;color:#8C919C;">You get this every Monday. Turn it off in the app under You → Notifications.</td></tr>
</table></td></tr></table></body></html>`;
}

async function weekly() {
  const now = new Date();
  const thisMon = mondayOf(now);
  const lastMon = new Date(thisMon); lastMon.setUTCDate(lastMon.getUTCDate() - 7);
  const since = new Date(thisMon); since.setUTCDate(since.getUTCDate() - 7 * 26);

  const { data: pairs } = await db.from("pairs").select("*");
  let sent = 0;
  for (const pair of pairs ?? []) {
    const { data: mem } = await db.from("pair_members").select("user_id").eq("pair_id", pair.id);
    const members = (mem ?? []).map((m) => m.user_id as string);
    if (members.length === 0) continue;
    const { data: sess } = await db.from("sessions").select("user_id, day, minutes, distance_km").eq("pair_id", pair.id).gte("day", isoDay(since));
    const sessions = sess ?? [];
    // Skip pairs nobody has used for 4 weeks.
    const fourAgo = new Date(thisMon); fourAgo.setUTCDate(fourAgo.getUTCDate() - 28);
    if (!sessions.some((s) => s.day >= isoDay(fourAgo))) continue;

    const goal = pair.weekly_goal ?? 3;
    const lastWeek = (u: string) => {
      const l = sessions.filter((s) => s.user_id === u && s.day >= isoDay(lastMon) && s.day < isoDay(thisMon));
      return { count: l.length, mins: l.reduce((a, s) => a + (s.minutes ?? 0), 0), km: l.reduce((a, s) => a + Number(s.distance_km ?? 0), 0) };
    };
    const streak = members.length === 2 ? streakWeeks(sessions, members, goal, lastMon) : 0;
    const daysToGo = pair.race_date ? Math.round((Date.parse(pair.race_date + "T00:00:00Z") - Date.parse(isoDay(now) + "T00:00:00Z")) / 86_400_000) : null;
    let planLine = "";
    if (pair.plan && pair.plan_start) {
      const total = pair.plan === "8wk" ? 8 : 12;
      const wk = Math.floor((thisMon.getTime() - Date.parse(pair.plan_start + "T00:00:00Z")) / (7 * 86_400_000)) + 1;
      if (wk >= 1 && wk <= total) planLine = `This week is <b>week ${wk} of ${total}</b> on your training plan. Open the app to see your sessions.`;
    }

    for (const u of members) {
      const { data: prof } = await db.from("profiles").select("display_name, notify_weekly").eq("id", u).maybeSingle();
      if (prof && prof.notify_weekly === false) continue;
      const { data: au } = await db.auth.admin.getUserById(u);
      const email = au?.user?.email;
      if (!email) continue;
      const partner = members.find((x) => x !== u);
      const partnerName = partner ? await nameOf(partner) : "Partner";
      const you = lastWeek(u), them = partner ? lastWeek(partner) : { count: 0, mins: 0, km: 0 };
      const html = weeklyHtml({ to: email, partner: partnerName, you, them, streak, goal, daysToGo, planLine });
      const subject = streak ? `🔥 ${streak}-week streak. Your week as a pair` : `Your week as a pair: ${you.count + them.count} sessions`;
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: FROM, to: [email], subject, html }),
      });
      if (r.ok) sent++; else console.error("weekly email failed", await r.text());
    }
  }
  return sent;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method === "GET") {
    const k = await getVapid();
    return json({ publicKey: k.publicKey });
  }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!SECRET || req.headers.get("x-notify-secret") !== SECRET) return json({ error: "Forbidden" }, 403);

  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }
  try {
    if (body.task === "weekly") return json({ ok: true, sent: await weekly() });
    if (body.type === "INSERT" && body.record && (body.table === "sessions" || body.table === "cheers")) {
      await onInsert(body.table, body.record);
      return json({ ok: true });
    }
    return json({ ok: true, ignored: true });
  } catch (e) {
    console.error(e);
    return json({ error: "failed" }, 500);
  }
});
