# MPAY

**Global Money. Local Access.** A mobile-first Vanuatu digital wallet sandbox built with TypeScript, Next.js and PostgreSQL. All balances, identities, funding and bank transfers are simulated.

## Start the sandbox

Use Node.js 24 and PostgreSQL 17. From this directory:

```sh
npm ci
docker compose up -d --wait db
cp .env.example .env.local
export DATABASE_URL=postgresql://mpay:mpay-local-only@127.0.0.1:5432/mpay
export MPAY_FIXTURE_PASSWORD='choose-a-fictional-sandbox-password'
npm run db:setup -- --seed
MPAY_DEMO=true npm run dev
```

Open [the wallet](http://localhost:3000). The optional demo session creates a verified fictional wallet with seeded balances and activity. Use `MPAY-DEMO-02` to test a wallet transfer and `DEMO-1234` to simulate sending VUV to a local bank. Select an activity row to view or download its receipt. Currency conversion uses fixed sandbox rates. If a transaction response is interrupted, the same browser retains the original request. After a reload, use **Check status** to look up the original request. If its result is still unconfirmed, **Retry original request** resends it with the same reference. Recovery relies on that browser’s site storage.

Sign out to register a personal or business account with an email ending in `.test`. A personal account needs two different types of identification. A business account needs a licence and a corporate registration document. Enter distinct fictional references such as `DEMO-LICENCE` and `DEMO-CERTIFICATE`. The sandbox stores only these references and document types.

Use `compliance@example.test` and the fixture password you supplied to open **Compliance**. Approve or reject submitted verification requests and settle up to 50 pending deposits at a time. Sign back into the customer account to see the updated balances. The second fixture, `studio@example.test`, uses the same sandbox password. Seed setup is idempotent and preserves existing credentials.

### Single-process browser preview

The preview command uses a separate embedded PostgreSQL database and seeds a fictional wallet on first visit. Run it from the project directory:

```sh
npm ci
npm run preview
```

The preview stores records in `.mpay-preview/`. Set `MPAY_FIXTURE_PASSWORD` before the first visit if you want to sign in as the preview administrator.

Open [the mobile-friendly preview](http://localhost:3000) and use your browser’s responsive view to check narrow layouts. Run one server process per preview database. The web manifest and offline fallback are available on localhost and HTTPS. Balances and financial actions require a connection.

## Architecture

- `app/` contains the responsive PWA and same-origin wallet API. The browser receives amounts as decimal strings representing integer minor units.
- `lib/auth.ts` hashes passwords with scrypt, stores hashed session tokens with expiry, throttles failed sign-ins and manages verification. Session cookies are HTTP-only and SameSite Strict. The API rechecks roles for compliance operations.
- `lib/ledger.ts` locks wallet and ledger accounts in stable order and posts each operation within one database transaction. The operation reference is scoped to the actor. Replaying the same details returns the original journal ID. Reusing the reference with changed details returns a conflict.
- `lib/schema.sql` enforces non-negative customer balances and requires every journal to balance independently for each currency. Triggers update balance totals and prevent edits to journals and postings. A deposit credits pending funds. Settlement posts a new journal that moves the amount from pending to available and references the original deposit.
- VUV uses zero decimal places. AUD, USD and EUR use two. FX uses integer arithmetic with downward rounding to the target minor unit.

## Tests

```sh
npm run typecheck
npm test
npm run build
```

The default integration suite uses embedded PostgreSQL in memory. Set `TEST_DATABASE_URL` to a dedicated PostgreSQL 17 database to exercise independent connections and row locking. The suite creates fictional records and leaves them in that test database. GitHub Actions provisions PostgreSQL and runs all three checks on push and pull request.

## Deploy a private sandbox

Provision a dedicated PostgreSQL 17 database and give the Next.js Node service its `DATABASE_URL` via your secret manager. Use a trusted TLS connection when the database is remote. Install dependencies, run `npm run db:setup`, then build and start the service with `npm run build` and `npm start`. Use `--seed` and a private sandbox-only `MPAY_FIXTURE_PASSWORD` if you need to provision the initial admin. Serve the app behind HTTPS so Secure session cookies work. Keep `MPAY_DEMO` disabled by default and restrict the sandbox to its intended testers. Migration setup requires DDL privileges. Use a separately managed migration role and tightly scoped database and infrastructure access when hosting the sandbox.

## Known limitations

- Funding has no payment rails, blockchain integration or automatic reconciliation. Settlement is an administrative simulation. Bank sends are simulated, VUV-only and use fictional references. FX rates are fixed.
- Verification is a manual review of fictional references. There are no document uploads, identity checks, sanctions screening, transaction monitoring or regulatory assessment.
- The sandbox has no MFA, credential recovery, customer notifications, chargebacks, reversals or administrative role-management UI. Session and login-attempt records have no scheduled cleanup.
- History shows the latest 200 transactions. FX appears with separate debit and credit rows that open the same complete receipt. Receipts are plain text.
- Database owners and infrastructure administrators can alter the schema. Operational audit storage, backups, disaster recovery, secrets rotation and deployment monitoring are outside this MVP.
