import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import {
  createAccounts,
  field,
  InputError,
  requireAdmin,
  type Fields,
  type User,
} from './ledger';
import type { Database } from './db';

const derive = promisify(scrypt);
const sessionHash = (token: string) =>
  createHash('sha256').update(token).digest('hex');
const columns = 'id,name,type,status,role';
export const sessionAge = 60 * 60 * 12;
const demoReference = /^DEMO-[A-Z0-9-]{2,40}$/;

export async function passwordHash(
  password: string,
  salt = randomBytes(16).toString('hex'),
) {
  const digest = (await derive(password, salt, 64)) as Buffer;
  return `${salt}:${digest.toString('hex')}`;
}

export async function register(
  db: Database,
  fields: Fields,
  options: { id?: string; role?: 'admin'; verified?: boolean } = {},
) {
  const email = field(fields, 'email', 120).toLowerCase();
  const name = field(fields, 'name', 80);
  const type = field(fields, 'type');
  const password = fields.password;
  if (
    typeof password !== 'string' ||
    password.length < 12 ||
    password.length > 128
  )
    throw new InputError('Use a password with 12–128 characters.');
  if (!/^[^\s@]+@[^\s@]+\.test$/.test(email))
    throw new InputError('Use a fictional email ending in .test.');
  if (type !== 'personal' && type !== 'business')
    throw new InputError('Choose an account type.');
  const id =
    options.id ?? 'MPAY-' + randomBytes(8).toString('hex').toUpperCase();
  const hashed = await passwordHash(password);
  return db.transaction(async (tx) => {
    const {
      rows: [user],
    } = await tx.query<User>(
      `INSERT INTO users(id,email,name,password,type,status,role) VALUES($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT DO NOTHING RETURNING ${columns}`,
      [
        id,
        email,
        name,
        hashed,
        type,
        options.verified ? 'verified' : 'unverified',
        options.role ?? 'customer',
      ],
    );
    if (!user)
      throw new InputError(
        'The account could not be registered with these details.',
        409,
      );
    await createAccounts(tx, id);
    return user;
  });
}

export async function authenticate(db: Database, fields: Fields) {
  const email = field(fields, 'email', 120).toLowerCase();
  const password = fields.password;
  if (typeof password !== 'string' || password.length > 128)
    throw new InputError('Invalid email or password.', 401);
  const {
    rows: [attempt],
  } = await db.query<{ attempts: number }>(
    `INSERT INTO login_attempts(identity,attempts) VALUES($1,1)
     ON CONFLICT(identity) DO UPDATE SET
       attempts=CASE WHEN login_attempts.window_start<now()-interval '15 minutes' THEN 1 ELSE least(login_attempts.attempts+1,9) END,
       window_start=CASE WHEN login_attempts.window_start<now()-interval '15 minutes' THEN now() ELSE login_attempts.window_start END
     RETURNING attempts`,
    [sessionHash(email)],
  );
  if (attempt.attempts > 8)
    throw new InputError('Too many attempts. Try again in 15 minutes.', 429);
  const {
    rows: [user],
  } = await db.query<User & { password: string }>(
    `SELECT ${columns},password FROM users WHERE email=$1`,
    [email],
  );
  const stored = user?.password ?? '0'.repeat(32) + ':' + '0'.repeat(128);
  const [salt, digest] = stored.split(':');
  const [, actual] = (await passwordHash(password, salt)).split(':');
  if (
    !timingSafeEqual(Buffer.from(digest, 'hex'), Buffer.from(actual, 'hex')) ||
    !user
  )
    throw new InputError('Invalid email or password.', 401);
  await db.query('DELETE FROM login_attempts WHERE identity=$1', [
    sessionHash(email),
  ]);
  const { password: _, ...safe } = user;
  return safe;
}

export async function createSession(db: Database, id: string, prior?: string) {
  const token = randomBytes(32).toString('base64url');
  await db.transaction(async (tx) => {
    if (prior)
      await tx.query('DELETE FROM sessions WHERE token_hash=$1', [
        sessionHash(prior),
      ]);
    await tx.query(
      "INSERT INTO sessions VALUES($1,$2,now()+($3::integer*interval '1 second'))",
      [sessionHash(token), id, sessionAge],
    );
  });
  return token;
}

export async function session(db: Database, token?: string) {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const {
    rows: [user],
  } = await db.query<User>(
    `SELECT u.id,u.name,u.type,u.status,u.role FROM users u JOIN sessions s ON s.user_id=u.id
     WHERE s.token_hash=$1 AND s.expires_at>now()`,
    [sessionHash(token)],
  );
  return user ?? null;
}

export async function logout(db: Database, token?: string) {
  if (token)
    await db.query('DELETE FROM sessions WHERE token_hash=$1', [
      sessionHash(token),
    ]);
}

export async function submitVerification(
  db: Database,
  user: User,
  fields: Fields,
) {
  const documents = ['first', 'second'].map((name) =>
    field(fields, name, 50).toUpperCase(),
  );
  if (
    documents[0] === documents[1] ||
    documents.some((value) => !demoReference.test(value))
  ) {
    throw new InputError(
      'Provide two distinct fictional document references beginning with DEMO-.',
    );
  }
  const types =
    user.type === 'business'
      ? ['Business licence', 'Corporate registration document']
      : ['firstType', 'secondType'].map((name) => field(fields, name, 50));
  if (
    user.type === 'personal' &&
    (types[0] === types[1] ||
      types.some(
        (type) => !['Passport', 'National ID', 'Driver licence'].includes(type),
      ))
  ) {
    throw new InputError('Choose two different identification types.');
  }
  await db.transaction(async (tx) => {
    const {
      rows: [updated],
    } = await tx.query(
      "UPDATE users SET status='submitted' WHERE id=$1 AND status IN ('unverified','rejected') RETURNING id",
      [user.id],
    );
    if (!updated)
      throw new InputError(
        'This account already has a verification decision or pending request.',
        409,
      );
    await tx.query(
      'INSERT INTO verification_requests(user_id,documents) VALUES($1,$2)',
      [
        user.id,
        documents.map((reference, index) => `${types[index]} · ${reference}`),
      ],
    );
  });
}

export async function reviewVerification(
  db: Database,
  admin: User,
  fields: Fields,
) {
  const id = field(fields, 'id', 50);
  const decision = field(fields, 'decision');
  const requestId = field(fields, 'requestId', 19);
  if (
    id === admin.id ||
    !/^\d{1,18}$/.test(requestId) ||
    !['verified', 'rejected'].includes(decision)
  )
    throw new InputError('Choose a valid review decision.');
  await db.transaction(async (tx) => {
    await requireAdmin(tx, admin);
    const {
      rows: [updated],
    } = await tx.query(
      `UPDATE users SET status=$2 WHERE id=$1 AND status='submitted'
       AND EXISTS (SELECT 1 FROM verification_requests WHERE id=$3 AND user_id=$1 AND decision IS NULL)
       RETURNING id`,
      [id, decision, requestId],
    );
    if (!updated)
      throw new InputError('Verification request is no longer pending.', 409);
    await tx.query(
      'UPDATE verification_requests SET decision=$2,reviewer=$3,reviewed_at=now() WHERE id=$1',
      [requestId, decision, admin.id],
    );
  });
}
