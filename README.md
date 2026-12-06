# Pairpace

A shared training tracker for doubles fitness racing. Two partners log their training, see each other's week, high-five each other's sessions, plan who does what at each station, and turn a target time into race-day splits.

Independent app, not affiliated with or endorsed by any race organiser.

- `index.html`: the landing page, with a race-split calculator
- `app/`: the web app (works on any phone, and can be added to the home screen)
- `supabase/schema.sql`: the database setup (tables and security rules)

No build step: it's plain HTML, CSS and JavaScript, hosted free on GitHub Pages, with Supabase for sign-in and data.

## Setup (about 15 minutes)

### 1. Set up the database
1. In Supabase, open your project, then **SQL Editor → New query**.
2. Paste everything from `supabase/schema.sql` and press **Run**. You should see "Success".

### 2. Connect the app to Supabase
1. In Supabase, go to **Project Settings → API** (it may be called **Data API** or **API Keys**).
2. Copy the **Project URL** and the **anon / publishable** key.
3. On GitHub, open `app/config.js`, click the pencil icon, paste both values between the quotes, and commit.

Never put the `service_role` or secret key in this file. Anyone can read it.

### 3. Turn on hosting
1. On GitHub: **Settings → Pages**.
2. Under **Build and deployment**, choose **Deploy from a branch**, branch **main**, folder **/ (root)**, then **Save**.
3. After a minute or two the site is live at `https://asa3025.github.io/Pairpace-/` and the app at `https://asa3025.github.io/Pairpace-/app/`.

### 4. Tell Supabase where the app lives
In Supabase: **Authentication → URL Configuration**.
- **Site URL:** `https://asa3025.github.io/Pairpace-/app/`
- **Redirect URLs:** add `https://asa3025.github.io/Pairpace-/app/`

This makes the confirmation and password-reset emails send people back to the app.

### 5. Test it
1. Open the app on your phone and create an account. Confirm your email, then sign in.
2. Tap **Start a pair** and copy the code.
3. On a second phone (or a private browser window), create another account and **Join your partner** with the code.
4. Log a session on one phone and check it shows up on the other.

## Before you invite real users
- **Emails:** Supabase's built-in email only sends a few emails an hour. Connect a free email service (for example Resend) under **Authentication → Emails → SMTP settings**.
- **Privacy policy and terms:** you're storing names, emails and training data, so UK GDPR applies.
- **ICO registration:** most UK businesses handling personal data pay a small yearly data protection fee. Check on the ICO website.

## Custom domain (optional)
GitHub: **Settings → Pages → Custom domain**. Then add the DNS records GitHub shows at your domain provider, and update the two URLs in step 4.

## Payments (Stripe)

7-day free trial per pair, then £4.99/month per pair. One payment covers both partners.

1. Stripe: create a product "Pairpace Pro", £4.99 GBP monthly. Create a Payment Link for it with "After payment" set to redirect to `https://pairpace.uk/app/#paid`.
2. Stripe: Settings → Billing → Customer portal → activate, allow cancelling. Copy the login link.
3. Supabase SQL Editor: run `supabase/payments.sql`.
4. Supabase Edge Functions: create `stripe-webhook` with `supabase/functions/stripe-webhook/index.ts`. Turn OFF "Verify JWT".
5. Stripe Webhooks: add endpoint `https://<project>.supabase.co/functions/v1/stripe-webhook` for `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`.
6. Supabase Edge Function secrets: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`.
7. Put the Payment Link and portal link in `app/config.js` (`paymentLink`, `portalLink`). Empty `paymentLink` = paywall off.

## Two-step sign-in (email code)

Every sign-in asks for a 6-digit code emailed to the user. Enforced in the database (restrictive RLS on every table).

1. Supabase Edge Functions: create `login-code` with `supabase/functions/login-code/index.ts`. Turn OFF "Verify JWT".
2. Edge Function secrets: add `RESEND_API_KEY` (your `re_...` key).
3. SQL Editor: run `supabase/two-step-signin.sql` (only after steps 1–2, or everyone gets locked out).

## Plans, streaks, notifications, referrals, account deletion

1. Edge Functions (Verify JWT OFF for all): update `stripe-webhook`, add `account`, add `notify`.
2. Secrets: `NOTIFY_SECRET` (long random text), `RESEND_API_KEY`.
3. SQL Editor: run `supabase/features.sql`.
4. Database → Webhooks: two webhooks (sessions INSERT, cheers INSERT) → POST `https://<project>.supabase.co/functions/v1/notify` with header `x-notify-secret: <NOTIFY_SECRET>`.
5. Integrations → Cron: every Monday `0 8 * * 1`, POST to the `notify` function with body `{"task":"weekly"}` and header `x-notify-secret`.
6. Optional `app/config.js`: `paymentLinkAnnual` (£39/year Payment Link, same redirect), `sentryLoader`, `umamiWebsiteId`.
