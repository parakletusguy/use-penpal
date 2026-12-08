# PenPal and Etta

A private research workspace for creating a project, discovering real OpenAlex records, saving sources, and inserting a Crossref-verified reference into a literature-review draft. The workflow uses the approved PenPal mark, Lucide outline icons, a desktop Etta panel, and mobile bottom sheets.

## Run locally

1. Use Node.js 22.13 or newer and run `npm ci`.
2. Copy `.env.example` to `.env.local`. Set `APP_URL` to the app origin and configure `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY` from a dedicated development project. The secret key is server-only.
3. Apply the committed migration in `supabase/migrations` to that development project. Enable email sign-in in Supabase Auth and allow the app's `/auth/callback` URL. The callback supports PKCE and email templates that send `token_hash={{ .TokenHash }}&type=email`.
4. Set `OPENALEX_API_KEY` for sustained discovery traffic and `CROSSREF_MAILTO` for the Crossref polite pool.
5. Run `npm run dev` and open http://localhost:3000.

Etta routes the researcher's submitted query to OpenAlex in this slice. Saving a result fetches the provider record on the server, checks DOI, title, first author, and publication year against Crossref, and records the outcome. A metadata match and source access are shown independently of claim support. The APA 7 picker inserts source IDs, and the bibliography and source links follow those IDs. Draft saves are version checked.

## Verify

`npm test` exercises provider metadata and citation formatting, tracking of citation IDs, and owner isolation using the migration in embedded Postgres. Run `npm run lint`, `npm run typecheck`, and `npm run build` for application checks.

## Landing page waitlist

Set `PENPAL_WAITLIST_URL` to the published Google Forms responder link (`forms.gle` or a Google Forms `/viewform` URL). In Google Forms, link **Responses** to the private PenPal waitlist spreadsheet. Confirm a test submission reaches the response tab before enabling collection for visitors. With no responder link configured, the landing page says registration opens soon.
