# ZellDaddy — Environment Variables

| Variable | Where Stored | Exposed to Client? | Purpose |
|---|---|---|---|
| `SUPABASE_URL` | Flutter `--dart-define`, Web/Admin `.env`, Edge Functions | Yes (public) | Supabase project URL |
| `SUPABASE_ANON_KEY` | Flutter `--dart-define`, Web/Admin `.env` | Yes (public) | Publishable/anon key (RLS enforced) |
| `SUPABASE_SERVICE_ROLE_KEY` | Edge Function Secrets only | **NO** | Privileged server-side operations |
| `RAZORPAY_KEY_ID` | Edge Function Secrets (returned per order) | Public key only | Razorpay Checkout initialization |
| `RAZORPAY_KEY_SECRET` | Edge Function Secrets only | **NO** | Order creation & HMAC signature verification |
| `RAZORPAY_WEBHOOK_SECRET` | Edge Function Secrets only | **NO** | Webhook raw-body HMAC verification |
| `FCM_PROJECT_ID` | Edge Function Secrets only | **NO** | Firebase Cloud Messaging HTTP v1 |
| `FCM_CLIENT_EMAIL` | Edge Function Secrets only | **NO** | Firebase service account email |
| `FCM_PRIVATE_KEY` | Edge Function Secrets only | **NO** | Firebase service account private key |
| `ALLOWED_ORIGINS` | Edge Function Secrets | N/A | CORS allowlist |
