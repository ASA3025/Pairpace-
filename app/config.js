// Pairpace settings.
// Paste your Supabase project URL and anon (public / publishable) key below.
// Find them in Supabase: Project Settings -> API (or Data API / API Keys).
// These two values are safe to publish. NEVER put the service_role or secret key here.

window.PAIRPACE_CONFIG = {
  supabaseUrl: "https://qbehnrbwxqrnalloqbyk.supabase.co",
  supabaseAnonKey: "sb_publishable_1CSyWhQRJqIGYFlYCiOUqA_H430J5A4",

  // Stripe (safe to publish). Leave paymentLink empty to keep the app free.
  // paymentLink: your Stripe Payment Link for £4.99/month, e.g. "https://buy.stripe.com/..."
  // portalLink:  your Stripe customer portal login link, e.g. "https://billing.stripe.com/p/login/..."
  paymentLink: "https://buy.stripe.com/test_fZu6oIc2O0l54iZ31Rcs801",
  portalLink: "https://billing.stripe.com/p/login/test_9B6fZiff04Bl7vbfODcs800",

  // Optional £39/year Payment Link. Leave empty to only offer monthly.
  paymentLinkAnnual: "",

  // Optional error alerts: the "Loader Script" URL from Sentry, e.g. "https://js.sentry-cdn.com/abc123.min.js"
  sentryLoader: "",

  // Optional cookie-free stats: your Umami website ID, e.g. "a1b2c3d4-..."
  umamiWebsiteId: ""
};
