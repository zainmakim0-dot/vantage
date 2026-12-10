# supabase-hack

Supabase backend starter. Cloud project **hackathon** (`tnehmvpwambdjhxnvpkx`, ca-central-1).
Dashboard: https://supabase.com/dashboard/project/tnehmvpwambdjhxnvpkx

There is no local database (no Docker on this Mac); everything talks to the cloud project.

## Everyday commands

| Command | What it does |
| --- | --- |
| `npm run db:new <name>` | Start a new database change in `supabase/migrations/` |
| `npm run db:push` | Apply new changes to the cloud database |
| `npm run db:types` | Regenerate `lib/database.types.ts` after a change |
| `npm test` | Sign up, write, read and clean up against the live project |

## What's here

- `.env.local` holds the URL and keys. It is ignored by git. `SUPABASE_SECRET_KEY` is server only.
- `lib/supabase.js` is the normal client (browser or signed-in user; row-level security applies).
- `lib/supabase-admin.js` is the server-only client that bypasses row-level security.
- `supabase/migrations/` has the starter tables: `profiles` (made automatically per user) and
  `items` (each user sees only their own rows). Copy the `items` pattern for real tables:
  enable row-level security, add a policy, and `grant` access to `authenticated`.

## Settings changed from Supabase defaults

- Email confirmation is off, so sign-ups work instantly. Turn it back on before real users:
  Dashboard → Authentication → Sign In / Providers → Email → Confirm email.
