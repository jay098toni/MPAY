import { connect, migrate } from '../lib/db';
import { seedFixtures } from '../lib/demo';

async function main() {
  if (
    process.argv.includes('--seed') &&
    (!process.env.MPAY_FIXTURE_PASSWORD ||
      process.env.MPAY_FIXTURE_PASSWORD.length < 12)
  ) {
    throw new Error(
      'Set MPAY_FIXTURE_PASSWORD to a sandbox-only password of at least 12 characters.',
    );
  }
  const db = await connect(
    process.env.DATABASE_URL,
    process.env.MPAY_PREVIEW_DB,
  );
  try {
    await migrate(db);
    if (process.argv.includes('--seed'))
      await seedFixtures(db, process.env.MPAY_FIXTURE_PASSWORD);
    console.log('MPAY database setup complete.');
  } finally {
    await db.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
