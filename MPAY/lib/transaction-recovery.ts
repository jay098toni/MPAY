export type MoneyAction = 'deposit' | 'send' | 'convert';

export type TransactionRequest = {
  action: MoneyAction;
  expectedWalletId: string;
  key: string;
  fields: Record<string, FormDataEntryValue>;
};

type RecoveryStorage = Pick<
  Storage,
  'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'
>;

export type WalletReply = {
  code?: string;
  error?: string;
  id?: string | null;
  message?: string;
};

const prefix = (walletId: string) => `mpay:transaction:${walletId}:`;

export function isMoneyAction(action: string): action is MoneyAction {
  return action === 'deposit' || action === 'send' || action === 'convert';
}

export function pendingTransaction(storage: RecoveryStorage, walletId: string) {
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(prefix(walletId))) continue;
    const saved = storage.getItem(key);
    if (saved) return JSON.parse(saved) as TransactionRequest;
  }
  return null;
}

export async function submitTransaction(
  storage: RecoveryStorage,
  draft: TransactionRequest,
  send: (body: Record<string, unknown>) => Promise<Response>,
) {
  const { action, expectedWalletId, key, fields } = draft;
  const storageKey = prefix(expectedWalletId) + key;
  const recovering = storage.getItem(storageKey) !== null;
  storage.setItem(storageKey, JSON.stringify(draft));

  const response = await send({ ...fields, action, expectedWalletId, key });
  const result = (await response.json()) as WalletReply;
  if (response.ok && (typeof result.id !== 'string' || !result.id)) {
    throw new Error('MPAY could not confirm the result.');
  }
  if (
    response.ok ||
    result.code === 'TRANSACTION_REJECTED' ||
    (!recovering &&
      (response.status === 401 ||
        response.status === 413 ||
        result.code === 'WALLET_CHANGED'))
  ) {
    storage.removeItem(storageKey);
  }
  return { response, result };
}

export async function checkTransaction(
  storage: RecoveryStorage,
  draft: TransactionRequest,
  check: (draft: TransactionRequest) => Promise<Response>,
) {
  const response = await check(draft);
  const result = (await response.json()) as WalletReply;
  if (response.ok) {
    if (typeof result.id === 'string' && result.id) {
      storage.removeItem(prefix(draft.expectedWalletId) + draft.key);
    } else if (result.id !== null) {
      throw new Error('MPAY could not confirm the result.');
    }
  }
  return { response, result };
}
