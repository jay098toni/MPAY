import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { GET, POST } from '../app/api/wallet/route';
import { database } from '../lib/db';
import { snapshot } from '../lib/ledger';
import {
  checkTransaction,
  pendingTransaction,
  submitTransaction,
  type TransactionRequest,
} from '../lib/transaction-recovery';

test('wallet API keeps private state session-scoped and exposes demo transactions', async (t) => {
  delete process.env.DATABASE_URL;
  process.env.MPAY_PREVIEW_DB = 'memory://';
  process.env.MPAY_DEMO = 'true';
  const db = await database();
  t.after(() => db.close());
  const url = 'http://localhost:3000/api/wallet';
  let cookie = '';
  const query = (headers: Record<string, string> = {}) =>
    GET(new NextRequest(url, { headers: { cookie, ...headers } }));
  const send = (
    body: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) =>
    POST(
      new NextRequest(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie, ...headers },
        body: JSON.stringify(body),
      }),
    );
  assert.equal(await (await query()).json(), null);
  assert.equal((await send({ action: 'settle' })).status, 401);
  assert.equal(
    (await send({ action: 'demo' }, { 'sec-fetch-site': 'cross-site' })).status,
    403,
  );
  const invalidName = await send({
    action: 'register',
    type: 'personal',
    name: 'Fictional\u0000Name',
    email: 'invalid-name@example.test',
    password: 'sandbox-password-123',
  });
  assert.equal(invalidName.status, 400);
  const signedIn = await send({ action: 'demo' });
  assert.equal(signedIn.status, 200);
  const setCookie = signedIn.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=strict/i);
  cookie = setCookie.split(';')[0];
  const wallet = await (await query()).json();
  assert.equal(wallet.name, 'Malia Tari');
  assert.equal(
    wallet.balances.find((row: { currency: string }) => row.currency === 'VUV')
      .available,
    '82450',
  );
  assert.equal(wallet.activity.length, 8);
  assert.equal(
    (await send({ action: 'settle', expectedWalletId: wallet.id })).status,
    403,
  );
  const deposit = await send({
    action: 'deposit',
    currency: 'EUR',
    amount: '5.00',
    method: 'Mastercard',
    key: 'api-demo-deposit',
    expectedWalletId: wallet.id,
  });
  assert.equal(deposit.status, 200);
  const after = await (await query()).json();
  assert.equal(
    after.balances.find((row: { currency: string }) => row.currency === 'EUR')
      .pending,
    '500',
  );
  const switched = await send({ action: 'demo' });
  assert.equal(switched.status, 200);
  cookie = switched.headers.get('set-cookie')!.split(';')[0];
  const activeWallet = await (await query()).json();
  assert.notEqual(activeWallet.id, wallet.id);
  const draft = {
    action: 'deposit',
    currency: 'EUR',
    amount: '5.00',
    method: 'Mastercard',
    key: 'stale-tab-deposit',
  };
  const stale = await send({ ...draft, expectedWalletId: wallet.id });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, 'WALLET_CHANGED');
  assert.equal((await send(draft)).status, 400);
  assert.deepEqual(await (await query()).json(), activeWallet);
  const original = await snapshot(db, after);
  assert.deepEqual(original.balances, after.balances);
  assert.deepEqual(
    JSON.parse(JSON.stringify(original.activity)),
    after.activity,
  );
  const confirmed = await send({ ...draft, expectedWalletId: activeWallet.id });
  assert.equal(confirmed.status, 200);
  const current = await (await query()).json();
  assert.equal(
    current.balances.find((row: { currency: string }) => row.currency === 'EUR')
      .pending,
    '500',
  );
  await t.test(
    'recovers a committed transaction after a lost response and reload',
    async () => {
      const entries = new Map<string, string>();
      const browserStorage = () => ({
        get length() {
          return entries.size;
        },
        key: (index: number) => [...entries.keys()][index] ?? null,
        getItem: (key: string) => entries.get(key) ?? null,
        setItem: (key: string, value: string) => {
          entries.set(key, value);
        },
        removeItem: (key: string) => {
          entries.delete(key);
        },
      });
      const draft: TransactionRequest = {
        action: 'deposit',
        expectedWalletId: activeWallet.id,
        key: 'lost-response-deposit',
        fields: { currency: 'EUR', amount: '5.00', method: 'Mastercard' },
      };
      const firstTab = browserStorage();
      let committedId: string;
      await assert.rejects(
        submitTransaction(firstTab, draft, async (body) => {
          assert.deepEqual(
            pendingTransaction(firstTab, activeWallet.id),
            draft,
          );
          const committed = await send(body);
          assert.equal(committed.status, 200);
          committedId = (await committed.json()).id;
          throw new TypeError('Simulated connection loss after commit');
        }),
        /connection loss/,
      );
      const reopened = browserStorage();
      assert.equal(pendingTransaction(reopened, wallet.id), null);
      const saved = pendingTransaction(reopened, activeWallet.id);
      assert.deepEqual(saved, draft);
      assert.ok(saved);
      const lookup = (request: TransactionRequest, sessionCookie = cookie) => {
        const statusUrl = new URL(url);
        statusUrl.searchParams.set('transactionKey', request.key);
        statusUrl.searchParams.set(
          'expectedWalletId',
          request.expectedWalletId,
        );
        return GET(
          new NextRequest(statusUrl, { headers: { cookie: sessionCookie } }),
        );
      };
      const wrongWallet = await lookup({
        ...saved,
        expectedWalletId: wallet.id,
      });
      assert.equal(wrongWallet.status, 409);
      assert.equal((await lookup(saved, '')).status, 401);

      const gateway = await submitTransaction(reopened, saved, async () =>
        Response.json({ error: 'Gateway rejected request' }, { status: 413 }),
      );
      assert.equal(gateway.response.status, 413);
      assert.deepEqual(pendingTransaction(reopened, activeWallet.id), draft);

      const status = await checkTransaction(reopened, saved, lookup);
      assert.equal(status.response.headers.get('cache-control'), 'no-store');
      assert.equal(status.result.id, committedId!);
      assert.equal(pendingTransaction(reopened, activeWallet.id), null);

      const retry = await submitTransaction(reopened, saved, send);
      assert.equal(retry.response.status, 200);
      assert.equal(retry.result.id, committedId!);
      assert.equal(pendingTransaction(reopened, activeWallet.id), null);
      const latest = await (await query()).json();
      assert.equal(
        latest.activity.filter(
          (item: { id: string }) => item.id === committedId,
        ).length,
        1,
      );
      assert.equal(
        latest.balances.find(
          (row: { currency: string }) => row.currency === 'EUR',
        ).pending,
        '1000',
      );

      const disconnectedBeforeSend = { ...draft, key: 'did-not-reach-server' };
      await assert.rejects(
        submitTransaction(firstTab, disconnectedBeforeSend, async () => {
          throw new TypeError('Connection unavailable before send');
        }),
        /before send/,
      );
      const beforeRetry = await checkTransaction(
        reopened,
        disconnectedBeforeSend,
        lookup,
      );
      assert.equal(beforeRetry.result.id, null);
      assert.deepEqual(
        pendingTransaction(reopened, activeWallet.id),
        disconnectedBeforeSend,
      );
      await assert.rejects(
        submitTransaction(firstTab, disconnectedBeforeSend, async () =>
          Response.json({ id: '' }),
        ),
        /could not confirm/,
      );
      assert.deepEqual(
        pendingTransaction(reopened, activeWallet.id),
        disconnectedBeforeSend,
      );
      const doubleRetry = await Promise.all([
        submitTransaction(firstTab, disconnectedBeforeSend, send),
        submitTransaction(reopened, disconnectedBeforeSend, send),
      ]);
      assert.equal(doubleRetry[0].response.status, 200);
      assert.equal(doubleRetry[1].response.status, 200);
      assert.equal(doubleRetry[0].result.id, doubleRetry[1].result.id);
      const final = await (await query()).json();
      assert.equal(
        final.balances.find(
          (row: { currency: string }) => row.currency === 'EUR',
        ).pending,
        '1500',
      );
      assert.equal(pendingTransaction(reopened, activeWallet.id), null);

      const rejected = await submitTransaction(
        reopened,
        {
          ...draft,
          key: 'invalid-amount',
          fields: { ...draft.fields, amount: '0' },
        },
        send,
      );
      assert.equal(rejected.response.status, 400);
      assert.equal(pendingTransaction(reopened, activeWallet.id), null);
    },
  );
  assert.equal((await send({ action: 'logout' })).status, 200);
  assert.equal(await (await query()).json(), null);
});
