import { createHash, randomUUID } from 'node:crypto';
import { currencies, minor, convert, type Currency } from './money';
import type { Database, Sql } from './db';

export class InputError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export type Fields = Record<string, unknown>;
export type User = {
  id: string;
  name: string;
  type: string;
  status: string;
  role: string;
};
type Entry = { id: string; currency: Currency; amount: bigint };
export const methods = [
  'Visa Debit',
  'Mastercard',
  'American Express',
  'Cryptocurrency',
  'Bank transfer',
];
const system = (purpose: string, currency: Currency) =>
  `system:${purpose}:${currency}`;
const account = (owner: string, currency: Currency, bucket = 'available') =>
  `${owner}:${currency}:${bucket}`;
const hash = (data: unknown) =>
  createHash('sha256').update(JSON.stringify(data)).digest('hex');

export function field(fields: Fields, name: string, max = 100): string {
  const value = fields[name];
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    value.includes('\u0000')
  ) {
    throw new InputError(`Check the ${name} field.`);
  }
  return value.trim();
}

function currencyField(fields: Fields, name: string): Currency {
  const value = field(fields, name);
  if (!currencies.includes(value as Currency))
    throw new InputError('Choose a supported currency.');
  return value as Currency;
}

export async function createAccounts(tx: Sql, id: string) {
  for (const currency of currencies) {
    for (const bucket of ['available', 'pending']) {
      await tx.query(
        'INSERT INTO accounts(id,owner,currency,bucket) VALUES($1,$2,$3,$4)',
        [account(id, currency, bucket), id, currency, bucket],
      );
    }
  }
}

async function post(
  tx: Sql,
  journal: {
    actor: string;
    key: string;
    fingerprint: string;
    kind: string;
    label: string;
    reference?: string;
  },
  entries: Entry[],
) {
  const sorted = [...entries].sort((a, b) => a.id.localeCompare(b.id));
  for (const entry of sorted) {
    if (entry.id.startsWith('system:'))
      await tx.query(
        "INSERT INTO accounts(id,currency,bucket) VALUES ($1,$2,'system') ON CONFLICT DO NOTHING",
        [entry.id, entry.currency],
      );
  }
  const { rows } = await tx.query<{
    id: string;
    balance: string;
    bucket: string;
  }>(
    'SELECT id,balance::text,bucket FROM accounts WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE',
    [sorted.map((entry) => entry.id)],
  );
  for (const entry of sorted) {
    const row = rows.find((row) => row.id === entry.id);
    if (!row) throw new Error('Ledger account missing.');
    if (row.bucket !== 'system' && BigInt(row.balance) + entry.amount < 0n)
      throw new InputError('Insufficient available funds.', 409);
  }
  const id = randomUUID();
  await tx.query(
    'INSERT INTO journals(id,actor,key,fingerprint,kind,label,reference) VALUES($1,$2,$3,$4,$5,$6,$7)',
    [
      id,
      journal.actor,
      journal.key,
      journal.fingerprint,
      journal.kind,
      journal.label,
      journal.reference ?? null,
    ],
  );
  for (const entry of sorted)
    await tx.query(
      'INSERT INTO postings(journal_id,account_id,currency,amount) VALUES($1,$2,$3,$4)',
      [id, entry.id, entry.currency, entry.amount.toString()],
    );
  return id;
}

function validateTransactionKey(key: string) {
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(key)) {
    throw new InputError('Invalid transaction reference.');
  }
}

export async function transactionId(db: Database, user: User, key: string) {
  validateTransactionKey(key);
  const {
    rows: [journal],
  } = await db.query<{ id: string }>(
    "SELECT id FROM journals WHERE actor=$1 AND key=$2 AND kind<>'settlement'",
    [user.id, key],
  );
  return journal?.id ?? null;
}

export async function move(db: Database, user: User, fields: Fields) {
  const action = field(fields, 'action');
  const key = field(fields, 'key', 64);
  validateTransactionKey(key);
  const currency = currencyField(fields, 'currency');
  let amount: bigint;
  try {
    amount = minor(field(fields, 'amount', 20), currency);
  } catch (error) {
    throw new InputError((error as Error).message);
  }

  const method = action === 'deposit' ? field(fields, 'method') : '';
  const destination = action === 'send' ? field(fields, 'destination') : '';
  const recipient =
    action === 'send' ? field(fields, 'recipient', 50).toUpperCase() : '';
  const target =
    action === 'convert' ? currencyField(fields, 'target') : currency;
  const fingerprint = hash([
    action,
    currency,
    amount.toString(),
    method,
    destination,
    recipient,
    target,
  ]);
  return db.transaction(async (tx) => {
    const parties = destination === 'mpay' ? [user.id, recipient] : [user.id];
    const { rows: users } = await tx.query<{ id: string; status: string }>(
      'SELECT id,status FROM users WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE',
      [parties],
    );
    if (users.find((item) => item.id === user.id)?.status !== 'verified') {
      throw new InputError('A verified account is required.', 403);
    }
    const {
      rows: [existing],
    } = await tx.query<{ id: string; fingerprint: string }>(
      'SELECT id,fingerprint FROM journals WHERE actor=$1 AND key=$2',
      [user.id, key],
    );
    if (existing) {
      if (existing.fingerprint !== fingerprint)
        throw new InputError(
          'This request reference has already been used for different details.',
          409,
        );
      return existing.id;
    }
    const debit = { id: account(user.id, currency), currency, amount: -amount };
    const journal = { actor: user.id, key, fingerprint };
    switch (action) {
      case 'deposit':
        if (!methods.includes(method))
          throw new InputError('Choose a sandbox funding method.');
        return post(
          tx,
          { ...journal, kind: 'deposit', label: `${method} deposit` },
          [
            { id: system('funding', currency), currency, amount: -amount },
            { id: account(user.id, currency, 'pending'), currency, amount },
          ],
        );
      case 'send':
        if (destination === 'bank') {
          if (currency !== 'VUV' || !/^DEMO-[A-Z0-9]{3,30}$/.test(recipient))
            throw new InputError(
              'Use VUV and a fictional bank reference such as DEMO-1234.',
            );
          return post(
            tx,
            { ...journal, kind: 'bank', label: `Local bank · ${recipient}` },
            [debit, { id: system('bank', currency), currency, amount }],
          );
        }
        if (
          destination !== 'mpay' ||
          recipient === user.id ||
          users.find((item) => item.id === recipient)?.status !== 'verified'
        ) {
          throw new InputError('Enter a different verified MPAY wallet ID.');
        }
        return post(
          tx,
          { ...journal, kind: 'transfer', label: 'MPAY wallet transfer' },
          [debit, { id: account(recipient, currency), currency, amount }],
        );
      case 'convert': {
        if (currency === target)
          throw new InputError('Choose a different target currency.');
        const credit = convert(amount, currency, target);
        if (credit === 0n)
          throw new InputError('Amount is too small to convert.');
        return post(
          tx,
          { ...journal, kind: 'convert', label: `${currency} to ${target}` },
          [
            debit,
            { id: system('fx', currency), currency, amount },
            { id: system('fx', target), currency: target, amount: -credit },
            { id: account(user.id, target), currency: target, amount: credit },
          ],
        );
      }
      default:
        throw new InputError('Unknown transaction.');
    }
  });
}

export async function requireAdmin(tx: Sql, user: User) {
  const {
    rows: [admin],
  } = await tx.query<{ role: string }>(
    'SELECT role FROM users WHERE id=$1 FOR SHARE',
    [user.id],
  );
  if (admin?.role !== 'admin')
    throw new InputError('Administrator access required.', 403);
}

export async function settle(db: Database, admin: User, onlyOwner?: string) {
  return db.transaction(async (tx) => {
    await requireAdmin(tx, admin);
    await tx.query('SELECT pg_advisory_xact_lock(481029)');
    const { rows: pending } = await tx.query<{
      id: string;
      account_id: string;
      owner: string;
      currency: Currency;
      amount: string;
    }>(
      `SELECT j.id,p.account_id,a.owner,p.currency,p.amount::text
       FROM journals j JOIN postings p ON p.journal_id=j.id JOIN accounts a ON p.account_id=a.id
       JOIN users u ON u.id=a.owner
       WHERE j.kind='deposit' AND a.bucket='pending' AND u.status='verified'
       AND ($1::text IS NULL OR a.owner=$1)
       AND NOT EXISTS (SELECT 1 FROM journals settled WHERE settled.reference=j.id)
       ORDER BY a.owner,p.currency,j.id LIMIT 50`,
      [onlyOwner ?? null],
    );
    // Acquire both buckets in the same stable database order as other transactions.
    const accounts = pending.flatMap((item) => [
      item.account_id,
      account(item.owner, item.currency),
    ]);
    await tx.query(
      'SELECT id FROM accounts WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE',
      [accounts],
    );
    for (const item of pending) {
      const amount = BigInt(item.amount);
      await post(
        tx,
        {
          actor: admin.id,
          // Wallet request keys cannot contain a colon.
          key: `settlement:${item.id}`,
          fingerprint: hash(item.id),
          kind: 'settlement',
          label: 'Deposit settled',
          reference: item.id,
        },
        [
          { id: item.account_id, currency: item.currency, amount: -amount },
          {
            id: account(item.owner, item.currency),
            currency: item.currency,
            amount,
          },
        ],
      );
    }
    return pending.length;
  });
}

export async function snapshot(db: Database, user: User) {
  return db.transaction(async (tx) => {
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const {
      rows: [current],
    } = await tx.query<User>(
      'SELECT id,name,type,status,role FROM users WHERE id=$1',
      [user.id],
    );
    const { rows: balances } = await tx.query(
      `SELECT currency,max(balance) FILTER (WHERE bucket='available')::text AS available,
       max(balance) FILTER (WHERE bucket='pending')::text AS pending FROM accounts WHERE owner=$1 GROUP BY currency`,
      [user.id],
    );
    const { rows: activity } = await tx.query(
      `WITH recent AS (
         SELECT j.id,j.kind,j.label,j.created_at FROM journals j
         WHERE j.kind<>'settlement' AND EXISTS (
           SELECT 1 FROM postings p JOIN accounts a ON a.id=p.account_id
           WHERE p.journal_id=j.id AND a.owner=$1
         )
         ORDER BY j.created_at DESC,j.id LIMIT 200
       )
       SELECT j.id,j.kind,j.label,p.currency,p.amount::text,j.created_at,
       CASE WHEN a.bucket='pending' AND s.id IS NOT NULL THEN 'available' ELSE a.bucket END AS bucket
       FROM recent j JOIN postings p ON p.journal_id=j.id JOIN accounts a ON a.id=p.account_id
       LEFT JOIN journals s ON s.reference=j.id
       WHERE a.owner=$1
       ORDER BY j.created_at DESC,j.id,p.currency`,
      [user.id],
    );
    const reviews =
      current.role === 'admin'
        ? (
            await tx.query(
              `SELECT u.id,u.name,u.type,r.id::text AS request_id,r.documents FROM verification_requests r JOIN users u ON u.id=r.user_id
       WHERE r.decision IS NULL ORDER BY r.created_at`,
            )
          ).rows
        : undefined;
    const pending =
      current.role === 'admin'
        ? (
            await tx.query(
              `SELECT u.name,a.currency,a.balance::text AS amount
       FROM accounts a JOIN users u ON a.owner=u.id WHERE a.bucket='pending' AND a.balance>0
       ORDER BY u.name,u.id,a.currency LIMIT 50`,
            )
          ).rows
        : undefined;
    return { ...current, balances, activity, reviews, pending };
  });
}
