/* Pairpace web app: a shared training tracker for doubles fitness racing. */
(() => {
  "use strict";

  const cfg = window.PAIRPACE_CONFIG || {};
  const view = document.getElementById("view");
  const tabs = document.getElementById("tabs");
  const toastEl = document.getElementById("toast");

  /* ---------- small helpers ---------- */
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pad = (n) => String(n).padStart(2, "0");
  const iso = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const parseDay = (s) => { const [y, m, d] = String(s).split("-").map(Number); return new Date(y, m - 1, d); };
  const todayIso = () => iso(new Date());
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const fmtTime = (s) => {
    s = Math.max(0, Math.round(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + ":" + pad(m) : m) + ":" + pad(x);
  };
  const fmtDay = (s) => parseDay(s).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const fmtLong = (s) => parseDay(s).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const initial = (name) => (String(name || "?").trim()[0] || "?").toUpperCase();

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { toastEl.hidden = true; }, 2600);
  }
  function friendly(err) {
    const m = (err && (err.message || err.error_description)) || String(err || "Something went wrong");
    if (/Invalid login credentials/i.test(m)) return "Wrong email or password.";
    if (/Email not confirmed/i.test(m)) return "Please confirm your email first. Check your inbox.";
    if (/rate limit/i.test(m)) return "Too many emails sent for now. Please try again in a while.";
    if (/Failed to fetch|NetworkError/i.test(m)) return "No connection. Check your internet and try again.";
    if (/row-level security/i.test(m) && S.pair && !isActive()) return "Your free trial has ended. Go Pro to keep logging.";
    return m;
  }

  /* ---------- race data ---------- */
  const CATS = { mixed: "Doubles · Mixed", men: "Doubles · Men", women: "Doubles · Women" };
  const WEIGHTS = {
    mixed: { push: "152 kg", pull: "103 kg", carry: "2×24 kg", lunge: "20 kg", wb: "6 kg" },
    men: { push: "152 kg", pull: "103 kg", carry: "2×24 kg", lunge: "20 kg", wb: "6 kg" },
    women: { push: "102 kg", pull: "78 kg", carry: "2×16 kg", lunge: "10 kg", wb: "4 kg" }
  };
  const STATIONS = [
    { id: "ski", name: "SkiErg", tot: 1000, u: "m", t: 280 },
    { id: "push", name: "Sled push", tot: 50, u: "m", t: 210 },
    { id: "pull", name: "Sled pull", tot: 50, u: "m", t: 270 },
    { id: "bbj", name: "Burpee broad jumps", tot: 80, u: "m", t: 330 },
    { id: "row", name: "Row", tot: 1000, u: "m", t: 280 },
    { id: "carry", name: "Farmers carry", tot: 200, u: "m", t: 120 },
    { id: "lunge", name: "Sandbag lunges", tot: 100, u: "m", t: 270 },
    { id: "wb", name: "Wall balls", tot: 100, u: "reps", t: 300 }
  ];
  const ST_SUM = STATIONS.reduce((a, s) => a + s.t, 0);
  const KINDS = { run: "Run", stations: "Station work", strength: "Strength", simulation: "Race simulation", other: "Other" };

  /* ---------- setup check ---------- */
  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey || !window.supabase) {
    view.innerHTML =
      '<div class="logo">' + logoSvg(34) + "Pairpace</div>" +
      '<div class="card"><h2>Almost ready</h2><p class="muted">' +
      (window.supabase ? "Add your Supabase project URL and anon key to <b>app/config.js</b>, then reload." : "Couldn't load the sign-in library. Check your connection and reload.") +
      "</p></div>";
    return;
  }

  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });

  const S = {
    user: null, profile: null, pair: null, members: [], names: {}, partnerId: null,
    sessions: [], cheers: [], splits: {}, recovery: false, loaded: false, channel: null, needCode: false, codeSentFor: null
  };

  function logoSvg(w) {
    return '<svg width="' + w + '" height="' + Math.round(w * 0.65) + '" viewBox="0 0 34 22" aria-hidden="true"><circle cx="11" cy="11" r="10" fill="#E4FF3C"/><circle cx="23" cy="11" r="10" fill="#5AB8FF" fill-opacity=".85"/></svg>';
  }
  const myName = () => (S.profile && S.profile.display_name) || "You";
  const partnerName = () => (S.partnerId && S.names[S.partnerId]) || "Partner";
  const isCreator = () => S.pair && S.user && S.pair.created_by === S.user.id;

  /* ---------- plan: 7-day trial per pair, then Pro (one payment covers both) ---------- */
  const PRICE = "£4.99";
  const payOn = () => !!cfg.paymentLink;
  const isPaid = () => !!(S.pair && S.pair.paid_until && new Date(S.pair.paid_until).getTime() + 2 * 86400000 > Date.now());
  const trialMs = () => (S.pair && S.pair.trial_ends_at ? new Date(S.pair.trial_ends_at).getTime() - Date.now() : Infinity);
  const isActive = () => !payOn() || !S.pair || !("trial_ends_at" in S.pair) || isPaid() || trialMs() > 0;
  const trialDaysLeft = () => Math.max(0, Math.ceil(trialMs() / 86400000));
  function checkoutUrl() {
    const u = new URL(cfg.paymentLink);
    u.searchParams.set("client_reference_id", S.pair.id);
    if (S.user && S.user.email) u.searchParams.set("prefilled_email", S.user.email);
    return u.toString();
  }
  function trialBanner() {
    if (!payOn() || isPaid() || !("trial_ends_at" in S.pair) || !isActive()) return "";
    const d = trialDaysLeft();
    return '<a class="trial" href="' + esc(checkoutUrl()) + '"><span><b>Free trial:</b> ' + (d <= 1 ? "last day" : d + " days left") + '</span><span class="go">Go Pro →</span></a>';
  }

  /* ---------- data ---------- */
  async function loadAll() {
    const { data: { user } } = await sb.auth.getUser();
    S.user = user || null;
    S.pair = null; S.members = []; S.partnerId = null; S.sessions = []; S.cheers = []; S.splits = {};
    S.needCode = false;
    if (!S.user) { S.loaded = true; return; }

    // Two-step sign-in: this session must have entered an emailed code.
    // (If the database part isn't installed yet, the check errors and we skip it.)
    const v = await sb.rpc("session_verified");
    if (!v.error && v.data === false) { S.needCode = true; S.loaded = true; return; }

    let { data: prof } = await sb.from("profiles").select("*").eq("id", S.user.id).maybeSingle();
    if (!prof) {
      const name = (S.user.user_metadata && S.user.user_metadata.display_name) || "";
      const r = await sb.from("profiles").upsert({ id: S.user.id, display_name: name.slice(0, 40) }, { ignoreDuplicates: true }).select().maybeSingle();
      prof = r.data || { id: S.user.id, display_name: name };
    }
    S.profile = prof;

    const { data: mem, error: memErr } = await sb.from("pair_members").select("pair_id").eq("user_id", S.user.id).maybeSingle();
    if (memErr) throw memErr;
    if (!mem) { S.loaded = true; return; }

    const pairId = mem.pair_id;
    const since = iso(addDays(new Date(), -84));
    const [pairR, memsR, sessR, cheerR, splitR] = await Promise.all([
      sb.from("pairs").select("*").eq("id", pairId).single(),
      sb.from("pair_members").select("user_id, joined_at").eq("pair_id", pairId),
      sb.from("sessions").select("*").eq("pair_id", pairId).gte("day", since).order("day", { ascending: false }).order("created_at", { ascending: false }),
      sb.from("cheers").select("session_id, from_user").eq("pair_id", pairId),
      sb.from("splits").select("station, creator_pct").eq("pair_id", pairId)
    ]);
    for (const r of [pairR, memsR, sessR, cheerR, splitR]) if (r.error) throw r.error;

    S.pair = pairR.data;
    S.members = memsR.data || [];
    const ids = S.members.map((m) => m.user_id);
    S.partnerId = ids.find((id) => id !== S.user.id) || null;
    S.names = {};
    if (ids.length) {
      const { data: profs } = await sb.from("profiles").select("id, display_name").in("id", ids);
      for (const p of profs || []) S.names[p.id] = p.display_name || "";
    }
    S.sessions = sessR.data || [];
    S.cheers = cheerR.data || [];
    for (const r of splitR.data || []) S.splits[r.station] = r.creator_pct;
    S.loaded = true;
    subscribe(pairId);
  }

  function subscribe(pairId) {
    if (S.channel && S.channel.pairId === pairId) return;
    if (S.channel) sb.removeChannel(S.channel);
    const ch = sb.channel("pair-" + pairId)
      .on("postgres_changes", { event: "*", schema: "public", table: "sessions", filter: "pair_id=eq." + pairId }, softRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "cheers", filter: "pair_id=eq." + pairId }, softRefresh)
      .subscribe();
    ch.pairId = pairId;
    S.channel = ch;
  }

  let refreshing = false;
  async function softRefresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      await loadAll();
      const r = route();
      if (r === "today" || r === "splits" || r === "pacer") render();
    } catch (e) { /* stay quiet on background refresh */ }
    refreshing = false;
  }

  /* ---------- routing ---------- */
  const ROUTES = ["today", "log", "splits", "pacer", "settings"];
  const route = () => { const h = location.hash.replace("#", ""); return ROUTES.includes(h) ? h : "today"; };
  window.addEventListener("hashchange", () => render());
  document.addEventListener("visibilitychange", () => { if (!document.hidden && S.pair) softRefresh(); });

  function render() {
    window.scrollTo(0, 0);
    if (!S.loaded) { view.innerHTML = '<div class="loading">Loading…</div>'; tabs.hidden = true; return; }
    if (S.recovery) { tabs.hidden = true; return renderNewPassword(); }
    if (!S.user) { tabs.hidden = true; return renderAuth(); }
    if (S.needCode) { tabs.hidden = true; return renderCode(); }
    if (!S.pair) { tabs.hidden = true; return renderOnboard(); }
    const r = route();
    if (!isActive() && r !== "settings") { tabs.hidden = true; return renderPaywall(); }
    tabs.hidden = false;
    for (const a of tabs.querySelectorAll("a")) {
      if (a.dataset.tab === r) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    }
    ({ today: renderToday, log: renderLog, splits: renderSplits, pacer: renderPacer, settings: renderSettings })[r]();
  }

  /* ---------- password strength ---------- */
  const COMMON = ["password", "12345678", "123456789", "1234567890", "qwerty", "qwertyuiop", "iloveyou", "letmein", "football", "welcome", "abc12345", "password1", "admin", "11111111", "hyrox", "pairpace", "monkey", "dragon", "sunshine"];
  function pwScore(pw) {
    if (!pw) return 0;
    const low = pw.toLowerCase();
    if (pw.length < 8 || COMMON.some((c) => low.includes(c)) || /^(.)\1+$/.test(pw)) return 1;
    let kinds = 0;
    if (/[a-z]/.test(pw)) kinds++;
    if (/[A-Z]/.test(pw)) kinds++;
    if (/[0-9]/.test(pw)) kinds++;
    if (/[^A-Za-z0-9]/.test(pw)) kinds++;
    let sc = 1;
    if (kinds >= 2) sc++;
    if (kinds >= 3 && pw.length >= 10) sc++;
    if (kinds >= 3 && pw.length >= 12) sc++;
    if (pw.length >= 16 && kinds >= 2) sc = Math.max(sc, 4);
    return Math.min(sc, 4);
  }
  const PW_LABELS = ["", "Weak", "Fair", "Good", "Strong"];
  const PW_TIPS = ["At least 8 characters.", "Too easy to guess. Make it longer and mix in capitals, numbers or symbols.", "Okay. Add a number or symbol, or make it longer.", "A few more characters would make it strong.", "Nice one."];
  function meterHtml() {
    return '<div class="pwm" id="pwm" data-s="0" aria-live="polite"><div class="bars"><i></i><i></i><i></i><i></i></div><span class="small" id="pwt">' + PW_TIPS[0] + "</span></div>";
  }
  function wireMeter(input) {
    const m = view.querySelector("#pwm"), t = view.querySelector("#pwt");
    input.addEventListener("input", () => {
      const sc = pwScore(input.value);
      m.dataset.s = String(sc);
      t.textContent = sc ? PW_LABELS[sc] + ". " + PW_TIPS[sc] : PW_TIPS[0];
    });
  }

  /* ---------- two-step sign-in: emailed code ---------- */
  async function requestCode() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw new Error("Please sign in again.");
    const r = await fetch(cfg.supabaseUrl + "/functions/v1/login-code", {
      method: "POST",
      headers: { Authorization: "Bearer " + session.access_token, apikey: cfg.supabaseAnonKey, "Content-Type": "application/json" },
      body: "{}"
    });
    let body = {};
    try { body = await r.json(); } catch (e) { /* not json */ }
    if (!r.ok) throw new Error(body.error || "Couldn't send your code. Try again in a minute.");
    return body;
  }

  function renderCode() {
    const email = S.user && S.user.email ? S.user.email : "your email";
    view.innerHTML =
      '<div class="logo">' + logoSvg(34) + "Pairpace</div>" +
      "<h1>Check your email</h1>" +
      '<p class="muted">To keep your account safe, enter the 6-digit code we sent to <b>' + esc(email) + "</b>.</p>" +
      '<form id="cf" novalidate>' +
      '<div class="field"><label for="cd">Sign-in code</label><input id="cd" class="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123456" required></div>' +
      '<p class="err" id="ce" hidden></p>' +
      '<button class="btn" type="submit">Continue</button></form>' +
      '<button class="btn ghost" type="button" id="rs" disabled>Sending code…</button>' +
      '<p class="small" style="text-align:center">Can\'t see it? Check spam. It comes from noreply@pairpace.uk.</p>' +
      '<button class="btn ghost sm" style="align-self:center" type="button" id="so">Sign out</button>';

    const errEl = view.querySelector("#ce"), rs = view.querySelector("#rs"), input = view.querySelector("#cd");
    const showErr = (m) => { errEl.textContent = m; errEl.hidden = false; };
    let timer = null;
    const cooldown = (secs) => {
      clearInterval(timer);
      let n = Math.max(1, secs | 0);
      rs.disabled = true; rs.textContent = "Send a new code (" + n + "s)";
      timer = setInterval(() => {
        n--;
        if (n <= 0) { clearInterval(timer); rs.disabled = false; rs.textContent = "Send a new code"; }
        else rs.textContent = "Send a new code (" + n + "s)";
      }, 1000);
    };
    const send = async (manual) => {
      rs.disabled = true; rs.textContent = "Sending code…"; errEl.hidden = true;
      try {
        const res = await requestCode();
        if (res.verified) { await loadAll(); render(); return; }
        if (manual) toast("New code sent.");
        cooldown(res.wait || 30);
      } catch (e) { showErr(friendly(e)); rs.disabled = false; rs.textContent = "Send a new code"; }
    };
    rs.addEventListener("click", () => send(true));
    view.querySelector("#so").addEventListener("click", () => { clearInterval(timer); sb.auth.signOut(); });

    view.querySelector("#cf").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button[type=submit]");
      const code = input.value.replace(/\s/g, "");
      errEl.hidden = true;
      if (!/^\d{6}$/.test(code)) return showErr("Enter the 6 numbers from the email.");
      btn.disabled = true;
      const { data, error } = await sb.rpc("verify_login_code", { p_code: code });
      if (error) { btn.disabled = false; return showErr(friendly(error)); }
      if (!data) { btn.disabled = false; input.select(); return showErr("That code isn't right. Check the latest email and try again."); }
      clearInterval(timer);
      toast("You're signed in.");
      await loadAll(); render();
    });
    input.addEventListener("input", () => { if (/^\d{6}$/.test(input.value.replace(/\s/g, ""))) view.querySelector("#cf").requestSubmit(); });

    // Send automatically once per session.
    sb.auth.getSession().then(({ data: { session } }) => {
      const key = session ? session.access_token.slice(-16) : "";
      if (S.codeSentFor === key) { rs.disabled = false; rs.textContent = "Send a new code"; return; }
      S.codeSentFor = key;
      send(false);
    });
    input.focus();
  }

  /* ---------- sign in ---------- */
  let authMode = location.hash === "#signup" ? "signup" : "signin";
  if (location.hash === "#signup" || location.hash === "#signin") history.replaceState(null, "", location.pathname);
  function renderAuth() {
    const up = authMode === "signup";
    const reset = authMode === "reset";
    view.innerHTML =
      '<div class="logo">' + logoSvg(34) + "Pairpace</div>" +
      "<h1>" + (reset ? "Reset your password" : up ? "Create your account" : "Welcome back") + "</h1>" +
      '<p class="muted">' + (reset ? "We'll email you a link to set a new password." : "Train as two. Race as one.") + "</p>" +
      (reset ? "" :
        '<div class="seg" role="group" aria-label="Sign in or create account">' +
        '<button type="button" data-mode="signin" aria-pressed="' + !up + '">Sign in</button>' +
        '<button type="button" data-mode="signup" aria-pressed="' + up + '">Create account</button></div>') +
      '<form id="af" novalidate>' +
      (up ? '<div class="field"><label for="nm">Your first name</label><input id="nm" autocomplete="given-name" maxlength="40" required></div>' : "") +
      '<div class="field"><label for="em">Email</label><input id="em" type="email" autocomplete="email" inputmode="email" required></div>' +
      (reset ? "" : '<div class="field"><label for="pw">Password</label><input id="pw" type="password" autocomplete="' + (up ? "new-password" : "current-password") + '" minlength="8" required>' + (up ? meterHtml() : "") + "</div>") +
      '<p class="err" id="ae" hidden></p>' +
      '<button class="btn" type="submit">' + (reset ? "Send reset link" : up ? "Create account" : "Sign in") + "</button>" +
      "</form>" +
      (reset
        ? '<button class="btn ghost" type="button" data-mode="signin">Back to sign in</button>'
        : up ? "" : '<button class="btn ghost sm" style="align-self:center" type="button" data-mode="reset">Forgot password?</button>') +
      '<p class="small" style="text-align:center">' + (up ? 'By creating an account you agree to the <a href="../terms.html">Terms</a> and <a href="../privacy.html">Privacy policy</a>. ' : "") + 'Independent app, not affiliated with any race organiser.</p>';

    for (const b of view.querySelectorAll("[data-mode]")) b.addEventListener("click", () => { authMode = b.dataset.mode; renderAuth(); });
    if (up) wireMeter(view.querySelector("#pw"));

    view.querySelector("#af").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = view.querySelector("#ae");
      const btn = e.target.querySelector("button[type=submit]");
      const email = view.querySelector("#em").value.trim();
      const pw = view.querySelector("#pw") ? view.querySelector("#pw").value : "";
      errEl.hidden = true;
      const fail = (m) => { errEl.textContent = m; errEl.hidden = false; btn.disabled = false; };
      if (!/^\S+@\S+\.\S+$/.test(email)) return fail("Please enter a valid email.");
      btn.disabled = true;
      const back = location.origin + location.pathname;
      try {
        if (reset) {
          const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: back });
          if (error) throw error;
          toast("Check your email for the reset link.");
          authMode = "signin"; renderAuth();
        } else if (up) {
          const name = view.querySelector("#nm").value.trim();
          if (!name) return fail("Please add your first name.");
          if (pw.length < 8) return fail("Your password needs at least 8 characters.");
          if (pwScore(pw) < 2) return fail("That password is too easy to guess. Make it longer and mix in capitals, numbers or symbols.");
          const { data, error } = await sb.auth.signUp({ email, password: pw, options: { data: { display_name: name }, emailRedirectTo: back } });
          if (error) throw error;
          if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
            return fail("This email already has an account. Sign in, or tap “Forgot password?” if you can't remember it.");
          }
          if (!data.session) showCheckEmail(email, back);
        } else {
          if (!pw) return fail("Please enter your password.");
          const { error } = await sb.auth.signInWithPassword({ email, password: pw });
          if (error) throw error;
        }
      } catch (err) {
        fail(friendly(err));
        if (!up && !reset && /Email not confirmed/i.test(err && err.message || "")) {
          const rb = document.createElement("button");
          rb.type = "button"; rb.className = "btn ghost sm"; rb.style.alignSelf = "flex-start"; rb.textContent = "Resend confirmation email";
          rb.addEventListener("click", () => resendConfirm(email, back, rb));
          errEl.after(rb);
        }
      }
    });
  }

  async function resendConfirm(email, back, btn) {
    btn.disabled = true;
    const { error } = await sb.auth.resend({ type: "signup", email, options: { emailRedirectTo: back } });
    if (error) { toast(friendly(error)); btn.disabled = false; return; }
    toast("Sent. Check your inbox and spam folder.");
    let n = 60;
    const label = btn.textContent;
    const tick = setInterval(() => {
      n--; btn.textContent = "Resend again in " + n + "s";
      if (n <= 0) { clearInterval(tick); btn.textContent = label; btn.disabled = false; }
    }, 1000);
  }

  function showCheckEmail(email, back) {
    view.innerHTML = '<div class="logo">' + logoSvg(34) + 'Pairpace</div>' +
      '<div class="card"><h2>Check your email</h2><p class="muted">We sent a confirmation link to <b>' + esc(email) + '</b>. Tap it to finish creating your account.</p>' +
      '<p class="small">Can\'t see it? Check your spam or promotions folder. It comes from noreply@pairpace.uk.</p>' +
      '<button class="btn dark sm" type="button" id="rs" style="align-self:flex-start">Resend email</button></div>' +
      '<button class="btn ghost" type="button" id="bk">Back to sign in</button>';
    view.querySelector("#rs").addEventListener("click", (e) => resendConfirm(email, back, e.currentTarget));
    view.querySelector("#bk").addEventListener("click", () => { authMode = "signin"; renderAuth(); });
  }

  function renderNewPassword() {
    view.innerHTML =
      '<div class="logo">' + logoSvg(34) + "Pairpace</div><h1>Set a new password</h1>" +
      '<form id="npf"><div class="field"><label for="np">New password</label><input id="np" type="password" autocomplete="new-password" minlength="8" required>' + meterHtml() + '</div>' +
      '<p class="err" id="ne" hidden></p><button class="btn" type="submit">Save password</button></form>';
    wireMeter(view.querySelector("#np"));
    view.querySelector("#npf").addEventListener("submit", async (e) => {
      e.preventDefault();
      const pw = view.querySelector("#np").value;
      const errEl = view.querySelector("#ne");
      if (pw.length < 8) { errEl.textContent = "At least 8 characters, please."; errEl.hidden = false; return; }
      if (pwScore(pw) < 2) { errEl.textContent = "That password is too easy to guess. Make it longer and mix in capitals, numbers or symbols."; errEl.hidden = false; return; }
      const { error } = await sb.auth.updateUser({ password: pw });
      if (error) { errEl.textContent = friendly(error); errEl.hidden = false; return; }
      S.recovery = false;
      toast("Password saved.");
      await loadAll(); render();
    });
  }

  /* ---------- start or join a pair ---------- */
  function renderOnboard() {
    const nextSat = (() => { const d = addDays(new Date(), 70); while (d.getDay() !== 6) d.setDate(d.getDate() + 1); return iso(d); })();
    view.innerHTML =
      '<div class="logo">' + logoSvg(34) + "Pairpace</div>" +
      "<h1>Hi " + esc(myName()) + ", let's set up your pair</h1>" +
      '<div class="card"><h2>Start a pair</h2><p class="muted">Add your race, then share the code with your partner.</p>' +
      '<form id="cf">' +
      '<div class="field"><label for="rn">Race</label><input id="rn" maxlength="80" placeholder="e.g. London, March"></div>' +
      '<div class="field"><label for="rd">Race date</label><input id="rd" type="date" value="' + nextSat + '"></div>' +
      '<div class="field"><label for="rc">Category</label><select id="rc">' +
      Object.entries(CATS).map(([k, v]) => '<option value="' + k + '">' + v + "</option>").join("") + "</select></div>" +
      '<div class="field"><label for="th">Target finish time</label><div class="time"><input id="th" type="number" inputmode="numeric" min="0" max="3" value="1" aria-label="Hours"><span>h</span><input id="tm" type="number" inputmode="numeric" min="0" max="59" value="30" aria-label="Minutes"><span>min</span></div></div>' +
      '<p class="err" id="ce" hidden></p><button class="btn" type="submit">Start a pair</button></form></div>' +
      '<div class="card"><h2>Join your partner</h2><p class="muted">Got a code from your partner? Enter it here.</p>' +
      '<form id="jf"><div class="field"><label for="jc">Partner code</label><input id="jc" placeholder="PAIR-XXXXX" autocapitalize="characters" autocomplete="off" maxlength="12"></div>' +
      '<p class="err" id="je" hidden></p><button class="btn blue" type="submit">Join pair</button></form></div>' +
      '<button class="btn ghost sm" style="align-self:center" type="button" id="so">Sign out</button>';

    view.querySelector("#so").addEventListener("click", () => sb.auth.signOut());

    view.querySelector("#cf").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button");
      const errEl = view.querySelector("#ce");
      const h = Math.max(0, Math.min(3, parseInt(view.querySelector("#th").value, 10) || 0));
      const m = Math.max(0, Math.min(59, parseInt(view.querySelector("#tm").value, 10) || 0));
      const secs = Math.max(2400, Math.min(14400, h * 3600 + m * 60));
      btn.disabled = true; errEl.hidden = true;
      const { error } = await sb.rpc("create_pair", {
        p_race_name: view.querySelector("#rn").value.trim(),
        p_race_date: view.querySelector("#rd").value || null,
        p_category: view.querySelector("#rc").value,
        p_target_seconds: secs
      });
      if (error) { errEl.textContent = friendly(error); errEl.hidden = false; btn.disabled = false; return; }
      await loadAll(); location.hash = "#today"; render();
      toast("Pair created. Share your code with your partner.");
    });

    view.querySelector("#jf").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button");
      const errEl = view.querySelector("#je");
      const code = view.querySelector("#jc").value.trim().toUpperCase();
      if (!code) { errEl.textContent = "Enter the code your partner sent you."; errEl.hidden = false; return; }
      btn.disabled = true; errEl.hidden = true;
      const { error } = await sb.rpc("join_pair", { p_code: code });
      if (error) { errEl.textContent = friendly(error); errEl.hidden = false; btn.disabled = false; return; }
      await loadAll(); location.hash = "#today"; render();
      toast("You're paired up.");
    });
  }

  /* ---------- today ---------- */
  function codeCard() {
    return '<div class="card"><span class="label">Waiting for your partner</span><p class="muted">Send them this code. They create an account and tap “Join your partner”.</p>' +
      '<div class="between"><span class="code">' + esc(S.pair.code) + '</span><button class="btn sm dark" type="button" data-copy>Copy</button></div></div>';
  }
  function bindCopy() {
    const b = view.querySelector("[data-copy]");
    if (!b) return;
    b.addEventListener("click", async () => {
      const text = "Join me on Pairpace for our race. My partner code is " + S.pair.code + " " + location.origin + location.pathname;
      try { await navigator.clipboard.writeText(text); toast("Invite copied. Paste it to your partner."); }
      catch (e) { toast("Your code is " + S.pair.code); }
    });
  }

  function renderToday() {
    const me = S.user.id, pid = S.partnerId;
    const t = todayIso();
    let head;
    if (S.pair.race_date) {
      const days = Math.round((parseDay(S.pair.race_date) - parseDay(t)) / 86400000);
      head = days > 1 ? days + " days to go" : days === 1 ? "Race day is tomorrow" : days === 0 ? "It's race day" : "Race done";
    } else head = "Your race";
    const sub = [S.pair.race_name, S.pair.race_date ? fmtLong(S.pair.race_date) : "", CATS[S.pair.category]].filter(Boolean).map(esc).join(" · ");

    const todayOf = (uid) => S.sessions.filter((s) => s.user_id === uid && s.day === t);
    const personCard = (uid, name, color, mine) => {
      const list = uid ? todayOf(uid) : [];
      return '<div class="card" style="gap:6px"><span class="row" style="gap:6px;font-size:13px;font-weight:600"><span class="dot" style="background:' + color + '"></span>' + esc(name) + "</span>" +
        (list.length
          ? list.map((s) => '<span style="font:700 17px \'Space Grotesk\',sans-serif">' + esc(s.title || KINDS[s.kind]) + '</span><span class="small">' + esc(KINDS[s.kind]) + (s.minutes ? " · " + s.minutes + " min" : "") + "</span>").join("") +
            '<span class="chip" style="color:' + color + ";border:1px solid " + color + '">Done</span>'
          : '<span class="muted">' + (uid ? "Nothing logged yet" : "Not joined yet") + "</span>" +
            (mine ? '<a class="btn sm" href="#log" style="margin-top:4px">Log today</a>' : "")) +
        "</div>";
    };

    // week view, Monday to Sunday
    const now = new Date();
    const mon = addDays(now, -((now.getDay() + 6) % 7));
    const did = (uid, d) => uid && S.sessions.some((s) => s.user_id === uid && s.day === d);
    let week = "";
    for (let i = 0; i < 7; i++) {
      const d = iso(addDays(mon, i));
      const lab = "MTWTFSS"[i];
      const y = did(me, d), p = did(pid, d);
      week += '<div class="' + (d === t ? "today" : "") + '"><span>' + lab + "</span>" +
        '<span class="wd" style="' + (y ? "background:#E4FF3C;border-color:#E4FF3C" : "") + '" aria-label="' + esc(myName()) + (y ? " trained" : " no session") + '"></span>' +
        '<span class="wd" style="' + (p ? "background:#5AB8FF;border-color:#5AB8FF" : "") + '" aria-label="' + esc(partnerName()) + (p ? " trained" : " no session") + '"></span></div>';
    }
    const weekCount = (uid) => uid ? S.sessions.filter((s) => s.user_id === uid && s.day >= iso(mon)).length : 0;

    // feed
    const recent = S.sessions.slice(0, 12);
    const feed = recent.length ? recent.map((s) => {
      const mine = s.user_id === me;
      const nm = mine ? "You" : partnerName();
      const color = mine ? "#E4FF3C" : "#5AB8FF";
      const cheered = S.cheers.some((c) => c.session_id === s.id && c.from_user === me);
      const gotCheer = mine && S.cheers.some((c) => c.session_id === s.id && c.from_user !== me);
      const detail = [KINDS[s.kind], s.minutes ? s.minutes + " min" : "", s.distance_km ? Number(s.distance_km) + " km" : "", fmtDay(s.day)].filter(Boolean).join(" · ");
      let action = "";
      if (!mine) action = cheered
        ? '<span class="chip b" style="border:1px solid #5AB8FF">High-fived</span>'
        : '<button class="btn sm blue" type="button" data-cheer="' + esc(s.id) + '">High-five</button>';
      else action = '<button class="btn sm ghost" type="button" data-del="' + esc(s.id) + '" aria-label="Delete this session">Delete</button>';
      return '<div class="item"><div class="av" style="background:' + color + '">' + esc(initial(mine ? myName() : partnerName())) + "</div>" +
        '<div class="txt"><span class="t">' + esc(nm) + ": " + esc(s.title || KINDS[s.kind]) + "</span>" +
        '<span class="small">' + esc(detail) + (gotCheer ? ' · <span class="b">' + esc(partnerName()) + " high-fived this</span>" : "") + "</span>" +
        (s.notes ? '<span class="small" style="color:#C4C8D0">' + esc(s.notes) + "</span>" : "") + "</div>" + action + "</div>";
    }).join("") : '<p class="muted">No sessions yet. Log your first one and your partner will see it here.</p>';

    view.innerHTML = trialBanner() +
      '<div class="between"><span class="muted">' + esc(new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })) + "</span>" + logoSvg(34) + "</div>" +
      '<div><h1>' + esc(head) + '</h1><p class="muted" style="margin-top:4px">' + sub + "</p></div>" +
      (pid ? "" : codeCard()) +
      '<span class="label">Today</span>' +
      '<div class="grid2">' + personCard(me, myName(), "#E4FF3C", true) + personCard(pid, pid ? partnerName() : "Partner", "#5AB8FF", false) + "</div>" +
      '<div class="card"><div class="between"><span class="label">This week</span><span class="small"><span class="y">' + weekCount(me) + "</span> · <span class=\"b\">" + weekCount(pid) + "</span> sessions</span></div>" +
      '<div class="week">' + week + "</div></div>" +
      '<div class="between"><span class="label">Recent</span><button class="btn sm ghost" type="button" id="rf">Refresh</button></div>' +
      '<div class="card feed" style="padding:4px 16px">' + feed + "</div>" +
      '<a class="btn" href="#log">Log a session</a>';

    bindCopy();
    view.querySelector("#rf").addEventListener("click", async () => { await softRefresh(); toast("Up to date."); });
    for (const b of view.querySelectorAll("[data-cheer]")) b.addEventListener("click", async () => {
      b.disabled = true;
      const { error } = await sb.from("cheers").insert({ pair_id: S.pair.id, session_id: b.dataset.cheer, from_user: S.user.id });
      if (error && !/duplicate/i.test(error.message)) { toast(friendly(error)); b.disabled = false; return; }
      S.cheers.push({ session_id: b.dataset.cheer, from_user: S.user.id });
      toast("High-five sent.");
      renderToday();
    });
    for (const b of view.querySelectorAll("[data-del]")) b.addEventListener("click", async () => {
      if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "Tap to confirm"; setTimeout(() => { if (b.isConnected) { b.dataset.armed = ""; b.textContent = "Delete"; } }, 3000); return; }
      b.disabled = true;
      const { error } = await sb.from("sessions").delete().eq("id", b.dataset.del).eq("user_id", S.user.id);
      if (error) { toast(friendly(error)); b.disabled = false; return; }
      S.sessions = S.sessions.filter((s) => s.id !== b.dataset.del);
      toast("Session deleted.");
      renderToday();
    });
  }

  /* ---------- log a session ---------- */
  function renderLog() {
    view.innerHTML =
      "<h1>Log a session</h1><p class=\"muted\">" + esc(partnerName()) + " will see it on their Today screen.</p>" +
      '<form id="lf" class="card">' +
      '<div class="grid2"><div class="field"><label for="ld">Date</label><input id="ld" type="date" value="' + todayIso() + '" max="' + iso(addDays(new Date(), 1)) + '"></div>' +
      '<div class="field"><label for="lk">Type</label><select id="lk">' + Object.entries(KINDS).map(([k, v]) => '<option value="' + k + '">' + v + "</option>").join("") + "</select></div></div>" +
      '<div class="field"><label for="lt">What did you do?</label><input id="lt" maxlength="80" placeholder="e.g. 6 × 400 m intervals"></div>' +
      '<div class="grid2"><div class="field"><label for="lm">Minutes</label><input id="lm" type="number" inputmode="numeric" min="1" max="600" placeholder="45"></div>' +
      '<div class="field"><label for="lx">Distance (km)</label><input id="lx" type="number" inputmode="decimal" min="0" max="200" step="0.1" placeholder="Optional"></div></div>' +
      '<div class="field"><label for="ln">Notes</label><textarea id="ln" maxlength="500" placeholder="How did it feel? Optional"></textarea></div>' +
      '<p class="err" id="le" hidden></p><button class="btn" type="submit">Save session</button></form>';

    view.querySelector("#lf").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector("button[type=submit]");
      const errEl = view.querySelector("#le");
      const day = view.querySelector("#ld").value || todayIso();
      const kind = view.querySelector("#lk").value;
      const title = view.querySelector("#lt").value.trim();
      const mins = parseInt(view.querySelector("#lm").value, 10);
      const dist = parseFloat(view.querySelector("#lx").value);
      const notes = view.querySelector("#ln").value.trim();
      if (!title && !mins) { errEl.textContent = "Add what you did or how long it took."; errEl.hidden = false; return; }
      btn.disabled = true; errEl.hidden = true;
      const row = {
        pair_id: S.pair.id, user_id: S.user.id, day, kind, title, notes,
        minutes: Number.isFinite(mins) && mins > 0 ? Math.min(600, mins) : null,
        distance_km: Number.isFinite(dist) && dist >= 0 ? Math.min(200, Math.round(dist * 100) / 100) : null
      };
      const { data, error } = await sb.from("sessions").insert(row).select().single();
      if (error) { errEl.textContent = friendly(error); errEl.hidden = false; btn.disabled = false; return; }
      S.sessions.unshift(data);
      S.sessions.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
      toast("Session saved.");
      location.hash = "#today";
    });
  }

  /* ---------- rep splits ---------- */
  const myPct = (id) => { const c = S.splits[id] == null ? 50 : S.splits[id]; return isCreator() ? c : 100 - c; };
  const chev = (dir) => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + (dir === "l" ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7") + '"/></svg>';

  function renderSplits() {
    const w = WEIGHTS[S.pair.category] || WEIGHTS.mixed;
    const pn = partnerName();
    const rows = STATIONS.map((s) => {
      const p = myPct(s.id);
      const you = Math.round((s.tot * p) / 100);
      const wt = w[s.id] ? ' <span class="w">· ' + w[s.id] + "</span>" : "";
      return '<div class="st"><div class="top"><span class="nm">' + s.name + wt + "</span>" +
        '<span style="font-size:13px"><span class="y">You ' + you.toLocaleString("en-GB") + " " + s.u + '</span> · <span class="b">' + esc(pn) + " " + (s.tot - you).toLocaleString("en-GB") + " " + s.u + "</span></span></div>" +
        '<div class="ctl"><button type="button" class="arrow b" data-st="' + s.id + '" data-d="-10" aria-label="Give ' + esc(pn) + " more of the " + s.name + '">' + chev("l") + "</button>" +
        '<div class="bar" aria-hidden="true"><i style="width:' + p + '%"></i><u></u></div>' +
        '<button type="button" class="arrow y" data-st="' + s.id + '" data-d="10" aria-label="Take more of the ' + s.name + ' yourself">' + chev("r") + "</button></div></div>";
    }).join("");
    const note = S.pair.category === "women" ? "Doubles women: both use women's Open weights."
      : S.pair.category === "men" ? "Doubles men: both use men's Open weights."
      : "Mixed doubles: you both use men's Open weights. On wall balls, women throw to the lower target.";
    view.innerHTML =
      '<div class="between"><h1>Race splits</h1><button class="btn sm ghost" type="button" id="sh">Copy plan</button></div>' +
      '<p class="muted">' + esc(note) + " Use the arrows to move work between you. " + esc(pn) + " sees changes too.</p>" +
      '<div class="card" style="gap:2px">' + rows + "</div>";

    for (const b of view.querySelectorAll("[data-st]")) b.addEventListener("click", async () => {
      const id = b.dataset.st;
      const mine = Math.max(0, Math.min(100, myPct(id) + Number(b.dataset.d)));
      const creatorPct = isCreator() ? mine : 100 - mine;
      const prev = S.splits[id];
      S.splits[id] = creatorPct;
      renderSplits();
      const { error } = await sb.from("splits").upsert({ pair_id: S.pair.id, station: id, creator_pct: creatorPct, updated_at: new Date().toISOString() });
      if (error) { S.splits[id] = prev; renderSplits(); toast(friendly(error)); }
    });
    view.querySelector("#sh").addEventListener("click", async () => {
      const lines = STATIONS.map((s) => { const y = Math.round((s.tot * myPct(s.id)) / 100); return s.name + ": " + myName() + " " + y + " " + s.u + ", " + pn + " " + (s.tot - y) + " " + s.u; });
      const text = "Our race splits (Pairpace)\n" + lines.join("\n");
      try { await navigator.clipboard.writeText(text); toast("Plan copied."); } catch (e) { toast("Couldn't copy on this device."); }
    });
  }

  /* ---------- pacer ---------- */
  function renderPacer() {
    const total = S.pair.target_seconds || 5280;
    const runs = total * 0.5, stations = total * 0.39, trans = total - runs - stations;
    const h = Math.floor(total / 3600), m = Math.round((total % 3600) / 60);
    const w = WEIGHTS[S.pair.category] || WEIGHTS.mixed;
    const rows = STATIONS.map((s, i) => {
      const p = myPct(s.id);
      const lead = p > 55 ? '<span class="y">You lead</span>' : p < 45 ? '<span class="b">' + esc(partnerName()) + " leads</span>" : '<span class="muted">Even</span>';
      return "<tr><td>" + (i + 1) + ". " + s.name + (w[s.id] ? '<span class="w">' + w[s.id] + "</span>" : "") + '</td><td style="font-size:13px">' + lead + '</td><td class="n">' + fmtTime((stations * s.t) / ST_SUM) + "</td></tr>";
    }).join("");
    view.innerHTML =
      "<h1>Race-day pacer</h1>" +
      '<div class="card"><span class="label">Pair target</span><div class="big">' + fmtTime(total) + "</div>" +
      '<form id="pf" style="flex-direction:row;gap:8px;align-items:center;flex-wrap:wrap"><div class="time"><input id="ph" type="number" inputmode="numeric" min="0" max="3" value="' + h + '" aria-label="Hours"><span>h</span><input id="pm" type="number" inputmode="numeric" min="0" max="59" value="' + m + '" aria-label="Minutes"><span>min</span></div>' +
      '<button class="btn sm dark" type="submit">Update</button></form>' +
      '<p class="small">Each 1 km run <b class="y">' + fmtTime(runs / 8) + "</b> · stations <b>" + fmtTime(stations) + "</b> · transitions <b>" + fmtTime(trans) + "</b></p></div>" +
      '<div class="card"><table><thead><tr><th>Station</th><th>Who leads</th><th class="n">Target</th></tr></thead><tbody>' + rows + "</tbody></table>" +
      '<p class="small">A rough guide from typical doubles pacing, not a coaching plan. You run together; station times include both of you. Who leads comes from your race splits.</p></div>';

    view.querySelector("#pf").addEventListener("submit", async (e) => {
      e.preventDefault();
      const hh = Math.max(0, Math.min(3, parseInt(view.querySelector("#ph").value, 10) || 0));
      const mm = Math.max(0, Math.min(59, parseInt(view.querySelector("#pm").value, 10) || 0));
      const secs = Math.max(2400, Math.min(14400, hh * 3600 + mm * 60));
      const { error } = await sb.from("pairs").update({ target_seconds: secs }).eq("id", S.pair.id);
      if (error) return toast(friendly(error));
      S.pair.target_seconds = secs;
      toast("Target updated for both of you.");
      renderPacer();
    });
  }

  /* ---------- settings ---------- */
  function renderPaywall() {
    const ended = !isPaid() && S.pair.paid_until;
    view.innerHTML =
      '<div class="logo">' + logoSvg(34) + "Pairpace</div>" +
      '<div class="card pay"><span class="label">' + (ended ? "Your Pro plan has ended" : "Your free week is up") + '</span>' +
      "<h1>Keep training as two.</h1>" +
      '<p class="muted">One plan covers you <b>and</b> your partner. Either of you can pay.</p>' +
      '<div class="price"><b>' + PRICE + '</b><span>/month per pair</span></div>' +
      '<ul class="ticks"><li>Log every session, both of you</li><li>Live partner feed and high-fives</li><li>Station splits and race pacer</li><li>Cancel any time</li></ul>' +
      '<a class="btn" href="' + esc(checkoutUrl()) + '">Go Pro · ' + PRICE + '/month</a>' +
      '<button class="btn ghost" type="button" id="chk">I\'ve paid, refresh</button>' +
      '<p class="small">Your training history is safe and comes straight back when you go Pro. Secure payment by Stripe.</p></div>' +
      '<a class="btn ghost sm" style="align-self:center" href="#settings">Account settings</a>';
    view.querySelector("#chk").addEventListener("click", () => waitForPayment(true));
  }

  async function waitForPayment(manual) {
    toast(manual ? "Checking your payment…" : "Payment received. Unlocking Pro…");
    for (let i = 0; i < 15; i++) {
      try { await loadAll(); } catch (e) { /* retry */ }
      if (isPaid()) { toast("You're on Pro. Train hard!"); history.replaceState(null, "", location.pathname + "#today"); render(); return; }
      await new Promise((r) => setTimeout(r, 2000));
    }
    toast("Still waiting for the payment to come through. Try again in a minute.");
    render();
  }

  function planCard() {
    if (!payOn() || !("trial_ends_at" in S.pair)) return "";
    let body;
    if (isPaid()) {
      body = '<p><b>Pairpace Pro</b> · ' + PRICE + '/month, covers both of you.</p><p class="small">Paid through ' + new Date(S.pair.paid_until).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) + ".</p>" +
        (cfg.portalLink ? '<a class="btn sm dark" style="align-self:flex-start" href="' + esc(cfg.portalLink) + '" target="_blank" rel="noopener">Manage or cancel</a>' : "");
    } else {
      body = '<p>' + (isActive() ? "<b>Free trial</b> · " + trialDaysLeft() + " day" + (trialDaysLeft() === 1 ? "" : "s") + " left" : "<b>Trial ended</b>") + '</p><p class="small">Pro is ' + PRICE + '/month per pair. One payment covers you and your partner.</p>' +
        '<a class="btn sm" style="align-self:flex-start" href="' + esc(checkoutUrl()) + '">Go Pro</a>';
    }
    return '<div class="card"><span class="label">Plan</span>' + body + "</div>";
  }

  function renderSettings() {
    view.innerHTML =
      "<h1>You and your pair</h1>" + planCard() +
      '<form id="nf" class="card"><div class="field"><label for="dn">Your name</label><input id="dn" maxlength="40" value="' + esc(myName() === "You" ? "" : myName()) + '"></div><button class="btn sm dark" type="submit" style="align-self:flex-start">Save name</button></form>' +
      '<form id="rf2" class="card"><span class="label">Race</span>' +
      '<div class="field"><label for="srn">Race</label><input id="srn" maxlength="80" value="' + esc(S.pair.race_name) + '"></div>' +
      '<div class="grid2"><div class="field"><label for="srd">Date</label><input id="srd" type="date" value="' + esc(S.pair.race_date || "") + '"></div>' +
      '<div class="field"><label for="src">Category</label><select id="src">' + Object.entries(CATS).map(([k, v]) => '<option value="' + k + '"' + (k === S.pair.category ? " selected" : "") + ">" + v + "</option>").join("") + "</select></div></div>" +
      '<button class="btn sm dark" type="submit" style="align-self:flex-start">Save race</button></form>' +
      '<div class="card"><span class="label">Partner</span>' +
      (S.partnerId
        ? '<div class="row"><div class="av" style="background:#5AB8FF">' + esc(initial(partnerName())) + "</div><span>" + esc(partnerName()) + "</span></div>"
        : '<p class="muted">Not joined yet.</p>') +
      '<div class="between"><span>Pair code <b>' + esc(S.pair.code) + '</b></span><button class="btn sm dark" type="button" data-copy>Copy invite</button></div></div>' +
      '<div class="card"><span class="label">Install</span><p class="muted">On iPhone, tap Share then “Add to Home Screen”. On Android, open the browser menu and tap “Install app”.</p></div>' +
      '<button class="btn ghost" type="button" id="so">Sign out</button>' +
      '<button class="btn danger" type="button" id="lv">Leave this pair</button>' +
      '<p class="small" style="text-align:center">Pairpace is an independent app, not affiliated with any race organiser. Training info is general guidance, not medical advice.<br><a href="../privacy.html">Privacy</a> · <a href="../terms.html">Terms</a> · <a href="mailto:hello@pairpace.uk?subject=Delete%20my%20account">Delete my account</a></p>';

    bindCopy();
    view.querySelector("#nf").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = view.querySelector("#dn").value.trim().slice(0, 40);
      const { error } = await sb.from("profiles").update({ display_name: name }).eq("id", S.user.id);
      if (error) return toast(friendly(error));
      S.profile.display_name = name; S.names[S.user.id] = name;
      toast("Name saved.");
    });
    view.querySelector("#rf2").addEventListener("submit", async (e) => {
      e.preventDefault();
      const upd = { race_name: view.querySelector("#srn").value.trim().slice(0, 80), race_date: view.querySelector("#srd").value || null, category: view.querySelector("#src").value };
      const { error } = await sb.from("pairs").update(upd).eq("id", S.pair.id);
      if (error) return toast(friendly(error));
      Object.assign(S.pair, upd);
      toast("Race saved for both of you.");
    });
    view.querySelector("#so").addEventListener("click", () => sb.auth.signOut());
    const lv = view.querySelector("#lv");
    lv.addEventListener("click", async () => {
      if (lv.dataset.armed !== "1") { lv.dataset.armed = "1"; lv.textContent = "Tap again to leave the pair"; return; }
      lv.disabled = true;
      const { error } = await sb.from("pair_members").delete().eq("pair_id", S.pair.id).eq("user_id", S.user.id);
      if (error) { toast(friendly(error)); lv.disabled = false; return; }
      await loadAll(); location.hash = ""; render();
    });
  }

  /* ---------- start ---------- */
  const returnedFromCheckout = location.hash === "#paid";
  sb.auth.onAuthStateChange((event) => {
    if (event === "PASSWORD_RECOVERY") { S.recovery = true; S.loaded = true; render(); return; }
    if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "USER_UPDATED") {
      setTimeout(async () => {
        if (event === "SIGNED_OUT" && S.channel) { sb.removeChannel(S.channel); S.channel = null; }
        try { await loadAll(); } catch (e) { toast(friendly(e)); }
        render();
      }, 0);
    }
  });

  (async () => {
    try { await loadAll(); } catch (e) { S.loaded = true; toast(friendly(e)); }
    render();
    if (returnedFromCheckout && S.pair) waitForPayment(false);
  })();
})();
