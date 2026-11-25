import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { connect, migrate } from '../lib/db';
import {
  authenticate,
  createSession,
  logout,
  register,
  reviewVerification,
  session,
  submitVerification,
} from '../lib/auth';
import { move, settle, snapshot, type User } from '../lib/ledger';

test('persistent wallet operations, verification and ledger invariants', async (t) => {
  const db = await connect(process.env.TEST_DATABASE_URL, 'memory://');
  t.after(() => db.close());
  await migrate(db);

  const suffix = randomBytes(6).toString('hex');
  const password = 'fictional-password-123';
  const fields = (name: string, type = 'personal') => ({
    name,
    type,
    email: `${name}-${suffix}@example.test`,
    password,
  });
  const admin = await register(db, fields('compliance'), {
    verified: true,
    role: 'admin',
  });
  const customer = await register(db, fields('malia'));
  const business = await register(db, fields('studio', 'business'));
  const deposit = {
    action: 'deposit',
    key: 'initial-deposit',
    currency: 'VUV',
    amount: '5000',
    method: 'Visa Debit',
  };
  const verify = {
    first: 'DEMO-PASSPORT',
    second: 'DEMO-LICENCE',
    firstType: 'Passport',
    secondType: 'Driver licence',
  };
  const view = async (user: User) =>
    (await snapshot(db, user)).balances.find((line) => line.currency === 'VUV');
  const approval = async (user: User, decision = 'verified') => ({
    id: user.id,
    decision,
    requestId: (await snapshot(db, admin)).reviews?.find(
      (row) => row.id === user.id,
    )?.request_id,
  });
  const simulateDeposit = (overrides: Record<string, string> = {}) =>
    move(db, customer, { ...deposit, ...overrides });

  await t.test(
    'authenticates, rotates and revokes a stored session',
    async () => {
      await assert.rejects(
        authenticate(db, { ...fields('malia'), password: 'incorrect' }),
        /Invalid email or password/,
      );
      const signedIn = await authenticate(db, fields('malia'));
      assert.equal(signedIn.id, customer.id);
      assert.equal('password' in signedIn, false);
      const token = await createSession(db, customer.id);
      assert.equal((await session(db, token))?.id, customer.id);
      const rotated = await createSession(db, customer.id, token);
      assert.equal(await session(db, token), null);
      await logout(db, rotated);
      assert.equal(await session(db, rotated), null);
    },
  );

  await t.test(
    'restricts unverified accounts and admin-only actions, and records both verification types',
    async () => {
      await assert.rejects(simulateDeposit(), /verified account/);
      await assert.rejects(
        submitVerification(db, customer, { ...verify, second: verify.first }),
        /two distinct/,
      );
      await assert.rejects(
        submitVerification(db, customer, {
          ...verify,
          secondType: verify.firstType,
        }),
        /different identification types/,
      );
      await submitVerification(db, customer, verify);
      await submitVerification(db, business, {
        first: 'DEMO-BUSINESS',
        second: 'DEMO-CORPORATE',
      });
      assert.ok(
        (await snapshot(db, admin)).reviews?.some(
          (row) => row.id === business.id,
        ),
      );
      assert.equal((await snapshot(db, customer)).reviews, undefined);
      const firstRequest = await approval(business, 'rejected');
      await assert.rejects(
        reviewVerification(db, customer, firstRequest),
        /Administrator access/,
      );
      await assert.rejects(settle(db, customer), /Administrator access/);
      await reviewVerification(db, admin, await approval(customer));
      await reviewVerification(db, admin, firstRequest);
      assert.equal((await snapshot(db, business)).status, 'rejected');
      await submitVerification(db, business, {
        first: 'DEMO-BUSINESS',
        second: 'DEMO-CORPORATE',
      });
      await assert.rejects(
        reviewVerification(db, admin, firstRequest),
        /no longer pending/,
      );
      await reviewVerification(db, admin, await approval(business));
    },
  );

  let depositId: string;
  await t.test(
    'handles concurrent idempotent deposits and single settlement',
    async () => {
      const ids = await Promise.all([simulateDeposit(), simulateDeposit()]);
      assert.equal(ids[0], ids[1]);
      depositId = ids[0];
      await assert.rejects(
        simulateDeposit({ amount: '5001' }),
        /different details/,
      );
      assert.deepEqual(await view(customer), {
        currency: 'VUV',
        available: '0',
        pending: '5000',
      });
      await move(db, admin, {
        ...deposit,
        key: `settlement-${depositId}`,
        amount: '1',
      });
      const counts = await Promise.all([
        settle(db, admin, customer.id),
        settle(db, admin, customer.id),
      ]);
      assert.deepEqual(counts.sort(), [0, 1]);
      assert.deepEqual(await view(customer), {
        currency: 'VUV',
        available: '5000',
        pending: '0',
      });
      assert.equal(
        (await snapshot(db, customer)).activity.find(
          (item) => item.id === depositId,
        )?.bucket,
        'available',
      );
    },
  );

  await t.test(
    'transfers to verified wallets and banks, converts FX, and rejects concurrent overdrafts',
    async () => {
      const send = {
        action: 'send',
        currency: 'VUV',
        amount: '4000',
        destination: 'mpay',
        recipient: business.id,
      };
      const outcomes = await Promise.allSettled([
        move(db, customer, { ...send, key: 'send-001' }),
        move(db, customer, { ...send, key: 'send-002' }),
      ]);
      assert.equal(
        outcomes.filter((outcome) => outcome.status === 'fulfilled').length,
        1,
      );
      const invalid = outcomes.find((outcome) => outcome.status === 'rejected');
      assert.match(invalid?.reason.message, /Insufficient/);
      assert.deepEqual(await view(business), {
        currency: 'VUV',
        available: '4000',
        pending: '0',
      });
      await move(db, customer, {
        action: 'send',
        key: 'send-bank',
        currency: 'VUV',
        amount: '500',
        destination: 'bank',
        recipient: 'DEMO-1234',
      });
      const converted = await move(db, customer, {
        action: 'convert',
        key: 'convert-1',
        currency: 'VUV',
        amount: '500',
        target: 'AUD',
      });
      assert.deepEqual(await view(customer), {
        currency: 'VUV',
        available: '0',
        pending: '0',
      });
      const records = (await snapshot(db, customer)).activity.filter(
        (item) => item.id === converted,
      );
      assert.deepEqual(
        records.map((item) => [item.currency, item.amount]),
        [
          ['AUD', '641'],
          ['VUV', '-500'],
        ],
      );
      const { rows } = await db.query(
        'SELECT journal_id,currency FROM postings GROUP BY journal_id,currency HAVING sum(amount)<>0',
      );
      assert.deepEqual(rows, []);
    },
  );

  await t.test(
    'blocks editing, late postings, and commits of unbalanced journals',
    async () => {
      await assert.rejects(
        db.query('UPDATE journals SET label=$2 WHERE id=$1', [
          depositId,
          'tampered',
        ]),
        /immutable/,
      );
      await assert.rejects(
        db.query('DELETE FROM postings WHERE journal_id=$1', [depositId]),
        /immutable/,
      );
      await assert.rejects(
        db.query('INSERT INTO postings VALUES($1,$2,$3,$4)', [
          depositId,
          `${customer.id}:VUV:available`,
          'VUV',
          '1',
        ]),
        /with their journal/,
      );
      const id = randomUUID();
      await assert.rejects(
        db.transaction(async (tx) => {
          await tx.query(
            "INSERT INTO journals(id,actor,key,fingerprint,kind,label) VALUES($1,$2,$1,$1,'deposit','bad')",
            [id, customer.id],
          );
          await tx.query('INSERT INTO postings VALUES($1,$2,$3,$4)', [
            id,
            `${customer.id}:VUV:available`,
            'VUV',
            '1',
          ]);
        }),
        /Unbalanced/,
      );
      assert.deepEqual(await view(customer), {
        currency: 'VUV',
        available: '0',
        pending: '0',
      });
    },
  );
  await t.test(
    'preserves both conversion postings at the history cutoff',
    async () => {
      const { activity } = await snapshot(db, customer);
      const conversion = activity.find((entry) => entry.kind === 'convert');
      assert.ok(conversion);
      for (let index = 0; index < 199; index++) {
        await move(db, customer, {
          ...deposit,
          key: `history-deposit-${index}`,
          amount: '1',
        });
      }
      const recent = (await snapshot(db, customer)).activity;
      assert.equal(new Set(recent.map((entry) => entry.id)).size, 200);
      assert.deepEqual(
        recent
          .filter((entry) => entry.id === conversion.id)
          .map(({ currency, amount }) => [currency, amount]),
        [
          ['AUD', '641'],
          ['VUV', '-500'],
        ],
      );
    },
  );
});
