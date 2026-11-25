import { NextRequest, NextResponse } from 'next/server';
import { database } from '../../../lib/db';
import {
  authenticate,
  createSession,
  logout,
  register,
  reviewVerification,
  session,
  sessionAge,
  submitVerification,
} from '../../../lib/auth';
import { createDemo } from '../../../lib/demo';
import {
  field,
  InputError,
  move,
  settle,
  snapshot,
  transactionId,
  type Fields,
} from '../../../lib/ledger';

export const runtime = 'nodejs';
const cookie = 'mpay_session';
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const secure =
  process.env.MPAY_SECURE_COOKIE === 'true' ||
  (process.env.NODE_ENV === 'production' &&
    process.env.MPAY_SECURE_COOKIE !== 'false');
const cookieOptions = {
  httpOnly: true,
  secure,
  sameSite: 'strict' as const,
  path: '/',
};

function walletChanged() {
  return reply(
    {
      code: 'WALLET_CHANGED',
      error:
        'This tab was showing a different wallet. Review the active wallet before trying again.',
    },
    409,
  );
}

function failure(error: unknown) {
  if (error instanceof InputError)
    return reply({ error: error.message }, error.status);
  console.error('MPAY request failed', error);
  return reply({ error: 'The sandbox could not complete this request.' }, 500);
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get(cookie)?.value;
    const db = await database();
    const user = await session(db, token);
    const key = request.nextUrl.searchParams.get('transactionKey');
    if (key !== null) {
      if (!user) throw new InputError('Sign in to continue.', 401);
      if (request.nextUrl.searchParams.get('expectedWalletId') !== user.id) {
        return walletChanged();
      }
      return reply({ id: await transactionId(db, user, key) });
    }
    const response = reply(user ? await snapshot(db, user) : null);
    if (process.env.MPAY_DEMO === 'true')
      response.headers.set('X-MPAY-Demo', 'enabled');
    return response;
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    if (
      !['same-origin', 'none', null].includes(
        request.headers.get('sec-fetch-site'),
      ) ||
      request.headers.get('content-type')?.split(';')[0] !== 'application/json'
    )
      return reply({ error: 'Use a same-origin JSON request.' }, 403);
    const raw = await request.text();
    if (raw.length > 4096) throw new InputError('Request is too large.', 413);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new InputError('Invalid JSON.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new InputError('Invalid request fields.');
    const fields = parsed as Fields;
    const action = field(fields, 'action');
    const db = await database();
    const token = request.cookies.get(cookie)?.value;

    if (['register', 'login', 'demo'].includes(action)) {
      if (action === 'demo' && process.env.MPAY_DEMO !== 'true')
        throw new InputError('Demo access is disabled.', 403);
      const user =
        action === 'register'
          ? await register(db, fields)
          : action === 'login'
            ? await authenticate(db, fields)
            : await createDemo(db);
      const response = reply({
        message:
          action === 'register'
            ? 'Account created. Submit your verification to start transacting.'
            : 'Signed in.',
      });
      response.cookies.set(cookie, await createSession(db, user.id, token), {
        ...cookieOptions,
        maxAge: sessionAge,
      });
      return response;
    }
    if (action === 'logout') {
      await logout(db, token);
      const response = reply({ message: 'Signed out.' });
      response.cookies.set(cookie, '', { ...cookieOptions, maxAge: 0 });
      return response;
    }
    const user = await session(db, token);
    if (!user) throw new InputError('Sign in to continue.', 401);
    if (field(fields, 'expectedWalletId', 50) !== user.id) {
      return walletChanged();
    }
    switch (action) {
      case 'verify':
        await submitVerification(db, user, fields);
        return reply({ message: 'Verification submitted for review.' });
      case 'review':
        await reviewVerification(db, user, fields);
        return reply({ message: 'Verification decision recorded.' });
      case 'settle': {
        const count = await settle(db, user);
        return reply({ message: `${count} pending deposits settled.` });
      }
      case 'deposit':
      case 'send':
      case 'convert': {
        let id: string;
        try {
          id = await move(db, user, fields);
        } catch (error) {
          if (error instanceof InputError) {
            return reply(
              { code: 'TRANSACTION_REJECTED', error: error.message },
              error.status,
            );
          }
          throw error;
        }
        return reply({
          id,
          message:
            action === 'deposit'
              ? 'Deposit recorded as pending.'
              : 'Transaction completed.',
        });
      }
      default:
        throw new InputError('Unknown action.');
    }
  } catch (error) {
    return failure(error);
  }
}
