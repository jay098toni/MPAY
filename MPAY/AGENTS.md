# MPAY repository guidance

- Use fictional users, `.test` email addresses, `DEMO-` references and simulated funds. Keep card numbers, bank credentials and identity document images out of the app and its fixtures.
- Keep all monetary operations in the ledger transaction boundary. Use bigint minor units, balanced postings per currency, immutable journals, stable lock order, and caller-scoped idempotency keys.
- Preserve the difference between pending and available funds. Recheck verification inside financial writes. Restrict verification decisions and settlement to authenticated administrators.
- Keep the wallet usable at mobile widths and support keyboard interaction. Preserve MPAY’s navy and turquoise brand and its Vanuatu sandbox scope.
- Run `npm run typecheck`, `npm test` and `npm run build` from this directory. Use `TEST_DATABASE_URL` for native PostgreSQL integration checks.
- Update README setup and limitations when changing runtime requirements. Keep secrets and local database state out of version control.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
