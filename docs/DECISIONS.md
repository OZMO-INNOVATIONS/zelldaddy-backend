# ZellDaddy Backend v2 — Architectural Decisions

1. **Missing `docs/01-architecture.md` & `docs/02-blueprint.md`:** Those files were not present in the repository at rebuild start; this implementation follows the rebuild prompt directly as the authoritative specification.
2. **Database migrations kept additive:** Existing migrations `20261229000001..20261230000010` are preserved intact to avoid breaking any remote migration history. Migration `20261230000011_hono_v2_extensions.sql` adds `locations`, `recent_searches`, `free_listing_phone_hashes`, 3-unique-reporter auto `pending_review`, free listing renewal (`renew_listing`), 60-day `pg_cron` expiry, and Realtime private Broadcast triggers.
3. **Standalone Super Admin preserved:** `/Users/jijin/Projects/zelldaddy-super-admin` was not modified. `POST /auth/login` (email + password) is retained alongside Phone OTP so Super Admin login continues working seamlessly.
4. **Supabase keys:** Strictly uses `SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_...`) and `SUPABASE_SECRET_KEY` (`sb_secret_...`). Never exposes secret keys to clients.
5. **No custom WebSocket server:** Realtime chat (`new_message`, `offer_update`) uses Supabase Realtime private Broadcast triggers; typing indicators are ephemeral client broadcasts.
6. **CamelCase API contract:** Every REST response maps PostgreSQL `snake_case` columns to `camelCase` and wraps responses in `{ success, message, data }` or `{ success, errorCode, message, requestId, details }`.
