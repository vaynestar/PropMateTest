# PropMate

A web-based residential property management system for Malaysian strata housing.

Built as a Final Year Project. One application serves two kinds of user:

- **Management staff** — properties, units, residents, tenancies, billing, the helpdesk,
  facilities and bookings, visitors, announcements and reports.
- **Residents** — view and pay bills, send payment receipts, report repairs, book
  facilities, register visitors and read notices.

There is no separate mobile app. The resident side is a responsive web app that can be
added to a phone's home screen.

---

## Technology

| Layer | Technology |
|---|---|
| Framework | Next.js 16 (App Router, Turbopack) |
| UI | React 19, TypeScript 5, Tailwind CSS 4 |
| Database | PostgreSQL on Neon (serverless), Prisma 6 |
| Authentication | Stateless JWT, signed HS256 with `jose` |
| File storage | Firebase Cloud Storage |
| Charts / PDF / QR | Recharts · pdf-lib · qrcode.react, jsqr, html5-qrcode |
| Hosting | Vercel |
| Runtime | Node.js 24 |

---

## Running it locally

You need Node.js 24, Git, and a PostgreSQL database. Firebase is only needed if you want
file uploads to work; everything else runs without it.

```bash
git clone <repository URL>
cd "PropMate Project"
npm install          # also runs `prisma generate`
```

Create a `.env` file in the project root. It is git-ignored and must never be committed.
**Only the names are listed here** — get the values from the Neon console, the Firebase
console, or the project owner.

| Variable | What it is |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `SESSION_SECRET` | Key used to sign session tokens — a long random string |
| `FIREBASE_PROJECT_ID` | Firebase project identifier |
| `FIREBASE_CLIENT_EMAIL` | Service account email address |
| `FIREBASE_PRIVATE_KEY` | Service account private key (multi-line; keep the `\n` escapes) |
| `FIREBASE_STORAGE_BUCKET` | Storage bucket name |

If `SESSION_SECRET` is unset the app falls back to a built-in development value. That is
fine on a laptop and **unacceptable in production** — without it, session tokens can be
forged. Changing it signs everybody out immediately.

Then:

```bash
npx prisma db push   # create the schema on an empty database
npm run db:seed      # load demonstration data
npm run dev          # http://localhost:3000
```

---

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm run build` | Production build — **the compile gate, run before every commit** |
| `npm start` | Serve a production build |
| `npm run db:seed` | Load demonstration data |
| `npm run db:push` | Sync the schema (see the caveat below) |

Two things that bite:

- **Delete `.next` before building to check a change.** An incremental build reuses cached
  type information and can miss a type error in a file whose dependency changed. Three
  deployments in a row passed locally and failed on CI for exactly this reason. Stop the
  dev server first — on Windows it holds files open inside that folder.
- **`npm run lint` does not work if the project path contains spaces**, which it does in
  the environment this was developed in. Use `npm run build` as the compile check.

---

## How the code is arranged

```
app/          routes — pages, server actions, API handlers
components/   React components, grouped by module
lib/          business logic and data access
prisma/       schema, seed, hand-written migrations
proxy.ts      edge route guard (called middleware.ts before Next.js 16)
```

A page never queries the database directly; it calls a `lib/` function. A `lib/` function
never renders.

**Access control runs in two independent places.** `proxy.ts` decides who may open a
*page*, at the edge. Its matcher deliberately excludes `/api/*`, so **every** route handler
under `app/api/` must call `getSessionUser()` and `requireUser([...])` itself. A new API
route that skips those checks is unprotected.

Two conventions that are easy to get wrong:

- **Money comes back as `Decimal`.** Prisma returns a `Decimal` object for numeric columns,
  which a React Client Component cannot serialise. Wrap it in `Number(...)` first.
- **Dates are Malaysian dates.** A `@db.Date` column holds UTC midnight of the Malaysian
  calendar day, so slicing an ISO string gives the wrong day before 8 a.m. Use the helpers
  in `lib/short-date.ts`.

---

## Changing the database schema

`prisma db push` **does not work on this database.** The `Announcement` model declares two
relations to `User` that Prisma cannot tell apart when synchronising, and the command stops
with an error. Schema changes are made in three steps:

1. Write the SQL by hand into `prisma/manual-migrations/YYYY-MM-DD_description.sql`.
2. Apply it:
   ```bash
   npx prisma db execute --file prisma/manual-migrations/<file>.sql --schema prisma/schema.prisma
   ```
3. Edit `prisma/schema.prisma` to match, then run `npx prisma generate`.

Forgetting step 3 compiles fine and fails at runtime.

---

## Deployment

Hosted on Vercel, connected to the GitHub repository. Pushing to `main` deploys to
production; any other branch gets a preview URL.

Do **not** run `vercel --prod` from the command line — on this project it disconnects the
Vercel project from the repository and automatic deployment stops working.

The environment variables above must also be set in the Vercel project settings. They are
read at build time, so redeploy after changing one.

---

## Further documentation

| Document | What is in it |
|---|---|
| `AGENTS.md` | Engineering rules this project follows, and the collaboration protocol |
| `DESIGN.md` | The "Obsidian PMS" design system |
| `prisma/schema.prisma` | The data model — 21 entities |

A full system manual (installation, database, deployment, maintenance and known
limitations) is submitted separately as **Appendix F** of the project report.

---

## Known limitations

- A property given in the address bar as `?property=` overrides the building switcher, and
  only the pages that read that parameter follow it.
- Invoices are raised in batches per calendar month. There is no pro-rated billing.
- Payment is recorded by a resident sending a transfer receipt and a member of staff
  accepting it. There is no automatic bank reconciliation.
- Notifications appear inside the application only — no email or SMS.
- The resident app is installable to a home screen but is not in any app store and does not
  work offline.
