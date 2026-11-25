import { randomBytes } from 'node:crypto';
import { register } from './auth';
import { move, settle, type User } from './ledger';
import type { Database } from './db';

const fixtures = [
  {
    id: 'MPAY-DEMO-01',
    name: 'Sandbox Compliance',
    email: 'compliance@example.test',
    admin: true,
  },
  {
    id: 'MPAY-DEMO-02',
    name: 'Port Vila Studio',
    email: 'studio@example.test',
    admin: false,
  },
];

export async function seedFixtures(db: Database, password?: string) {
  const users: User[] = [];
  for (const fixture of fixtures) {
    const existing = async () =>
      (
        await db.query<User>(
          'SELECT id,name,type,status,role FROM users WHERE id=$1',
          [fixture.id],
        )
      ).rows[0];
    let user = await existing();
    if (!user) {
      try {
        user = await register(
          db,
          {
            ...fixture,
            type: fixture.admin ? 'personal' : 'business',
            password: password ?? randomBytes(24).toString('hex'),
          },
          {
            id: fixture.id,
            role: fixture.admin ? 'admin' : undefined,
            verified: true,
          },
        );
      } catch (error) {
        user = await existing();
        if (!user) throw error;
      }
    }
    users.push(user);
  }
  return users;
}

export async function createDemo(db: Database) {
  const [admin, studio] = await seedFixtures(
    db,
    process.env.MPAY_FIXTURE_PASSWORD,
  );
  const user = await register(
    db,
    {
      email: `malia-${randomBytes(8).toString('hex')}@example.test`,
      name: 'Malia Tari',
      type: 'personal',
      password: randomBytes(24).toString('hex'),
    },
    { verified: true },
  );
  const deposit = (
    key: string,
    currency: string,
    amount: string,
    method: string,
  ) => move(db, user, { action: 'deposit', key, currency, amount, method });
  await deposit('sample-vuv', 'VUV', '100000', 'Visa Debit');
  await deposit('sample-aud', 'AUD', '450.00', 'Mastercard');
  await deposit('sample-usd', 'USD', '210.50', 'American Express');
  await deposit('sample-eur', 'EUR', '125.00', 'Cryptocurrency');
  await settle(db, admin, user.id);
  await move(db, user, {
    action: 'send',
    key: 'sample-send',
    currency: 'VUV',
    amount: '11550',
    destination: 'mpay',
    recipient: studio.id,
  });
  await move(db, user, {
    action: 'convert',
    key: 'sample-convert',
    currency: 'VUV',
    amount: '6000',
    target: 'AUD',
  });
  await deposit('sample-bank', 'VUV', '5000', 'Bank transfer');
  return user;
}
