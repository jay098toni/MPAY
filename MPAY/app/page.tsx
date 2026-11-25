'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowDownLeft,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpRight,
  Bell,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Eye,
  EyeOff,
  Fingerprint,
  Globe2,
  History,
  House,
  LogOut,
  Plus,
  ShieldCheck,
  Wallet,
  X,
  Copy,
} from 'lucide-react';
import { currencies, display, type Currency } from '../lib/money';
import {
  checkTransaction,
  isMoneyAction,
  pendingTransaction,
  submitTransaction,
  type TransactionRequest,
  type WalletReply,
} from '../lib/transaction-recovery';

type Activity = {
  id: string;
  kind: string;
  label: string;
  currency: Currency;
  amount: string;
  bucket: string;
  created_at: string;
};
type WalletData = {
  id: string;
  name: string;
  type: string;
  status: string;
  role: string;
  balances: { currency: Currency; available: string; pending: string }[];
  activity: Activity[];
  reviews?: {
    id: string;
    name: string;
    type: string;
    request_id: string;
    documents: string[];
  }[];
  pending?: { name: string; currency: Currency; amount: string }[];
};
const flags = { VUV: '🇻🇺', AUD: '🇦🇺', USD: '🇺🇸', EUR: '🇪🇺' };
const names = {
  VUV: 'Vanuatu Vatu',
  AUD: 'Australian Dollar',
  USD: 'US Dollar',
  EUR: 'Euro',
};
const actions = [
  { title: 'Add money', icon: Plus, mode: 'deposit' },
  { title: 'Send money', icon: ArrowUpRight, mode: 'send' },
  { title: 'Receive', icon: ArrowDownLeft, mode: 'receive' },
  { title: 'Convert', icon: ArrowLeftRight, mode: 'convert' },
];
const navigation = [
  { title: 'Overview', icon: House },
  { title: 'Activity', icon: History },
  { title: 'Verification', icon: Fingerprint },
];

const walletRequestTimeout = 15_000;

function checkWalletTransaction({ key, expectedWalletId }: TransactionRequest) {
  const query = new URLSearchParams({ transactionKey: key, expectedWalletId });
  return fetch(`/api/wallet?${query}`, {
    signal: AbortSignal.timeout(walletRequestTimeout),
  });
}

function postWalletRequest(body: Record<string, unknown>) {
  return fetch('/api/wallet', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(walletRequestTimeout),
  });
}

export default function Dashboard() {
  const [data, setData] = useState<WalletData | null>(null);
  const [loading, setLoading] = useState(true);
  const [demoEnabled, setDemoEnabled] = useState(false);
  const initialized = useRef(false);
  const [currency, setCurrency] = useState<Currency>('VUV');
  const [mode, setMode] = useState('');
  const [section, setSection] = useState('Overview');
  const [hidden, setHidden] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const requestInFlight = useRef(false);
  const [recovery, setRecovery] = useState<TransactionRequest | null>(null);
  const walletId = data?.id;
  const [formWalletId, setFormWalletId] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Activity | null>(null);
  const [destination, setDestination] = useState('mpay');
  const [accountType, setAccountType] = useState('personal');

  async function refresh(bootstrap = false) {
    const response = await fetch('/api/wallet', {
      signal: AbortSignal.timeout(walletRequestTimeout),
    });
    if (!response.ok) throw new Error('The sandbox database is unavailable.');
    const wallet = await response.json();
    const demo = response.headers.get('X-MPAY-Demo') === 'enabled';
    setDemoEnabled(demo);
    if (
      bootstrap &&
      !wallet &&
      demo &&
      !sessionStorage.getItem('mpay-signed-out')
    ) {
      const created = await postWalletRequest({ action: 'demo' });
      if (!created.ok) throw new Error('Could not start the sandbox session.');
      const next = await fetch('/api/wallet', {
        signal: AbortSignal.timeout(walletRequestTimeout),
      });
      if (!next.ok) throw new Error('Could not load the sandbox wallet.');
      setData(await next.json());
      return;
    }
    setData(wallet);
  }

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    refresh(true)
      .catch((e) => setNotice(e.message))
      .finally(() => setLoading(false));
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }, []);

  useEffect(() => {
    function syncRecovery() {
      try {
        setRecovery(
          walletId ? pendingTransaction(localStorage, walletId) : null,
        );
      } catch {
        setRecovery(null);
      }
    }
    syncRecovery();
    window.addEventListener('storage', syncRecovery);
    return () => window.removeEventListener('storage', syncRecovery);
  }, [walletId, busy]);

  function open(next: string) {
    setFormWalletId(data?.id ?? null);
    setError('');
    setNotice('');
    setDestination('mpay');
    setAccountType('personal');
    if (isMoneyAction(next) && recovery?.expectedWalletId === walletId) return;
    setMode(!data && isMoneyAction(next) ? 'login' : next);
  }
  async function request(
    action: string,
    fields: Record<string, unknown>,
    expectedWalletId = data?.id ?? null,
    transaction?: TransactionRequest,
    checkOnly = false,
  ) {
    if (loading || requestInFlight.current) return;
    requestInFlight.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      let response: Response;
      let result: WalletReply;
      if (transaction) {
        ({ response, result } = checkOnly
          ? await checkTransaction(
              localStorage,
              transaction,
              checkWalletTransaction,
            )
          : await submitTransaction(
              localStorage,
              transaction,
              postWalletRequest,
            ));
      } else {
        response = await postWalletRequest({
          action,
          ...fields,
          expectedWalletId,
        });
        result = await response.json();
      }
      if (response.status === 409 && result.code === 'WALLET_CHANGED') {
        setData(null);
        setMode('');
        setSection('Overview');
        setNotice(
          result.error || 'Review the active wallet before trying again.',
        );
        try {
          await refresh();
        } catch {
          setNotice(`${result.error} Reload the page to refresh your wallet.`);
        }
        return;
      }
      if (!response.ok) throw new Error(result.error || 'The request failed.');
      if (checkOnly && result.id === null) {
        setNotice(
          'MPAY has no confirmation yet. You can safely retry the original request.',
        );
        return;
      }
      const message = checkOnly
        ? 'MPAY confirmed the original transaction.'
        : result.message || 'Saved.';
      if (['login', 'register', 'demo', 'logout'].includes(action)) {
        setData(null);
        setSection('Overview');
        if (action === 'logout') sessionStorage.setItem('mpay-signed-out', '1');
      }
      setMode('');
      setNotice(message);
      try {
        await refresh();
      } catch {
        setNotice(`${message} Reload the page to refresh your wallet.`);
      }
    } catch (e) {
      let message = e instanceof Error ? e.message : 'Something went wrong.';
      if (transaction) {
        try {
          if (pendingTransaction(localStorage, transaction.expectedWalletId)) {
            setMode('');
            message =
              'MPAY could not confirm the transaction. Check its status or retry the original request below.';
          }
        } catch {
          message =
            'Enable browser storage before submitting wallet transactions.';
        }
      }
      setError(message);
      setNotice(message);
    } finally {
      requestInFlight.current = false;
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    if (!isMoneyAction(mode) || !formWalletId) {
      void request(mode, fields, formWalletId);
      return;
    }
    try {
      const pending = pendingTransaction(localStorage, formWalletId);
      if (pending) {
        setRecovery(pending);
        setMode('');
        setNotice('Resolve the previous transaction before starting another.');
        return;
      }
    } catch {
      setError('Enable browser storage before submitting wallet transactions.');
      return;
    }
    const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    void request(mode, {}, formWalletId, {
      action: mode,
      expectedWalletId: formWalletId,
      key,
      fields,
    });
  }

  const balance = data?.balances.find((item) => item.currency === currency);
  const activity = data?.activity ?? [];
  const receiptAmounts =
    receipt?.kind === 'convert'
      ? activity
          .filter((item) => item.id === receipt.id)
          .sort(
            (first, second) =>
              Number(second.amount.startsWith('-')) -
              Number(first.amount.startsWith('-')),
          )
          .map((item) => {
            const debit = item.amount.startsWith('-');
            const amount = debit ? item.amount.slice(1) : item.amount;
            return `${debit ? 'Debited' : 'Credited'}: ${display(amount, item.currency)} ${item.currency}`;
          })
      : receipt
        ? [`${display(receipt.amount, receipt.currency)} ${receipt.currency}`]
        : [];
  const receiptStatus = receipt?.bucket === 'pending' ? 'Pending' : 'Completed';
  const initials =
    data?.name
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => word[0])
      .join('') || 'MP';
  const title =
    section === 'Overview'
      ? data
        ? `Welcome back, ${data.name.split(' ')[0]}!`
        : 'Welcome to MPAY'
      : section;
  const heading =
    actions.find((action) => action.mode === mode)?.title ||
    (
      {
        login: 'Sign in',
        register: 'Create an account',
        verify: 'Submit verification',
        receipt: 'Transaction receipt',
        help: 'Sandbox help',
      } as Record<string, string>
    )[mode];

  return (
    <div className="shell">
      <aside className="sidebar" inert={!!mode}>
        <button className="brand" onClick={() => setSection('Overview')}>
          <span className="brandmark">
            <Wallet size={22} />
          </span>
          <span>
            MPAY<small>Global Money. Local Access.</small>
          </span>
        </button>
        <div className="navlabel">WORKSPACE</div>
        <nav>
          {navigation.map(({ title, icon: Icon }) => (
            <button
              className={section === title ? 'selected' : ''}
              key={title}
              onClick={() => setSection(title)}
            >
              <Icon size={19} />
              {title}
            </button>
          ))}
          {data?.role === 'admin' && (
            <button
              className={section === 'Compliance' ? 'selected' : ''}
              onClick={() => setSection('Compliance')}
            >
              <ShieldCheck size={19} />
              Compliance
            </button>
          )}
        </nav>
        <div className="aside-bottom">
          <button className="help" onClick={() => open('help')}>
            <CircleHelp size={19} /> Help & support
          </button>
          <div className="profile">
            <span className="avatar">{initials}</span>
            <div>
              <strong>{data?.name || 'MPAY Sandbox'}</strong>
              <small>{data ? 'Sandbox account' : 'Guest access'}</small>
            </div>
            {data && (
              <button
                aria-label="Sign out"
                disabled={busy}
                onClick={() => void request('logout', {})}
              >
                <LogOut size={17} />
              </button>
            )}
          </div>
        </div>
      </aside>
      <main inert={!!mode}>
        <header className="topbar">
          <div className="mobile-logo">
            <Wallet size={21} /> MPAY
          </div>
          <span className="breadcrumb">
            My workspace <ChevronRight size={14} /> <b>{section}</b>
          </span>
          <div className="top-actions">
            <span className="sandbox">
              <i /> Sandbox mode
            </span>
            {!data && (
              <button className="small-button" onClick={() => open('login')}>
                Sign in
              </button>
            )}
            <button
              className="icon-button"
              aria-label="Help and updates"
              onClick={() => open('help')}
            >
              <Bell size={18} />
            </button>
          </div>
        </header>
        <div className="content">
          <div className="intro">
            <div>
              <h1>{title}</h1>
              <p>
                {section === 'Overview'
                  ? 'Here’s what’s happening with your wallet today.'
                  : section === 'Activity'
                    ? 'Review your wallet transactions and receipts.'
                    : 'Manage sandbox account verification.'}
              </p>
            </div>
            {section === 'Overview' && (
              <button
                className="primary"
                aria-label={data ? 'Add money' : 'Create account'}
                onClick={() => open(data ? 'deposit' : 'register')}
              >
                <Plus size={18} /> {data ? 'Add money' : 'Create account'}
              </button>
            )}
          </div>
          {notice && (
            <div className="notice" role="status">
              {notice}
              <button
                aria-label="Dismiss message"
                onClick={() => setNotice('')}
              >
                <X size={16} />
              </button>
            </div>
          )}
          {recovery && recovery.expectedWalletId === walletId && (
            <div className="notice">
              <span>
                Transaction awaiting confirmation
                {' · '}
                {String(recovery.fields.amount)}{' '}
                {String(recovery.fields.currency)}
                {recovery.fields.recipient && ` · ${recovery.fields.recipient}`}
                {recovery.fields.target && ` to ${recovery.fields.target}`}
                {recovery.fields.method && ` · ${recovery.fields.method}`}
              </span>
              <span className="recovery-actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void request(
                      recovery.action,
                      {},
                      recovery.expectedWalletId,
                      recovery,
                      true,
                    )
                  }
                >
                  Check status
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void request(
                      recovery.action,
                      {},
                      recovery.expectedWalletId,
                      recovery,
                    )
                  }
                >
                  Retry original request
                </button>
              </span>
            </div>
          )}
          {section === 'Overview' && (
            <>
              {!data && !loading && demoEnabled && (
                <div className="notice">
                  <span>
                    Explore MPAY with a fictional wallet and simulated funds.
                  </span>
                  <button
                    disabled={busy}
                    onClick={() => void request('demo', {})}
                  >
                    Open demo wallet
                  </button>
                </div>
              )}
              <div className="overview-grid">
                <div className="wallet-stack">
                  <section className="balance-card" aria-label="Wallet balance">
                    <div className="rings" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                      <i />
                      <i />
                      <i />
                    </div>
                    <div className="card-top">
                      <span>
                        <Wallet size={18} /> TOTAL AVAILABLE BALANCE
                      </span>
                      <label className="currency-select">
                        <span>{flags[currency]}</span>
                        <select
                          aria-label="Balance currency"
                          value={currency}
                          onChange={(e) =>
                            setCurrency(e.target.value as Currency)
                          }
                        >
                          {currencies.map((code) => (
                            <option key={code}>{code}</option>
                          ))}
                        </select>
                        <ChevronDown size={13} />
                      </label>
                    </div>
                    <div className="amount">
                      {hidden
                        ? '••••••'
                        : display(balance?.available || '0', currency)}{' '}
                      <span>{currency}</span>{' '}
                      <button
                        aria-label={hidden ? 'Show balance' : 'Hide balance'}
                        onClick={() => setHidden(!hidden)}
                      >
                        {hidden ? <EyeOff size={18} /> : <Eye size={18} />}
                      </button>
                    </div>
                    <div className="card-bottom">
                      <div>
                        <span>MPAY WALLET ID</span>
                        <strong>{data?.id || '—'}</strong>
                      </div>
                      <div>
                        <span>PENDING BALANCE</span>
                        <strong>
                          {hidden
                            ? '••••'
                            : display(balance?.pending || '0', currency)}{' '}
                          {currency}
                        </strong>
                      </div>
                    </div>
                  </section>
                  <div className="quick-actions">
                    {actions.map(({ title, icon: Icon, mode }) => (
                      <button key={mode} onClick={() => open(mode)}>
                        <span>
                          <Icon size={22} />
                        </span>
                        {title}
                      </button>
                    ))}
                  </div>
                </div>
                <section className="panel currencies">
                  <div className="panel-head">
                    <div>
                      <h2>Currency wallets</h2>
                      <p>Hold and manage four currencies</p>
                    </div>
                    <div className="panel-icon">
                      <Globe2 size={19} />
                    </div>
                  </div>
                  {currencies.map((code) => (
                    <button
                      className={
                        'currency-row ' +
                        (currency === code ? 'currency-active' : '')
                      }
                      key={code}
                      onClick={() => setCurrency(code)}
                    >
                      <span className="flag">{flags[code]}</span>
                      <span className="currency-name">
                        <strong>{code}</strong>
                        <small>{names[code]}</small>
                      </span>
                      <span className="currency-value">
                        {hidden
                          ? '••••'
                          : display(
                              data?.balances.find(
                                (row) => row.currency === code,
                              )?.available || '0',
                              code,
                            )}
                      </span>
                      <ChevronRight size={15} />
                    </button>
                  ))}
                </section>
              </div>
              {data && data.status !== 'verified' && (
                <div className="notice">
                  <span>Complete verification to unlock transactions.</span>
                  <button onClick={() => setSection('Verification')}>
                    Verify account
                  </button>
                </div>
              )}
            </>
          )}
          {(section === 'Overview' || section === 'Activity') && (
            <section className="panel transactions">
              <div className="panel-head">
                <div>
                  <h2>
                    {section === 'Overview'
                      ? 'Recent activity'
                      : 'Transaction history'}
                  </h2>
                  <p>Track money in and out of your wallet</p>
                </div>
                {section === 'Overview' && (
                  <button
                    className="small-button"
                    onClick={() => setSection('Activity')}
                  >
                    View all <ChevronRight size={15} />
                  </button>
                )}
              </div>
              <div className="table-head">
                <span>Transaction</span>
                <span>Date</span>
                <span>Status</span>
                <span>Amount</span>
              </div>
              {(section === 'Overview' ? activity.slice(0, 5) : activity).map(
                (item, index) => {
                  const Icon =
                    item.kind === 'convert'
                      ? ArrowLeftRight
                      : item.kind === 'deposit'
                        ? ArrowDownToLine
                        : BigInt(item.amount) > 0n
                          ? ArrowDownLeft
                          : ArrowUpRight;
                  return (
                    <button
                      className="transaction-row"
                      key={item.id + item.currency + item.bucket + index}
                      onClick={() => {
                        setReceipt(item);
                        open('receipt');
                      }}
                    >
                      <div className="transaction-name">
                        <span className="transaction-icon">
                          <Icon size={19} />
                        </span>
                        <span>
                          <strong>{item.label}</strong>
                          <small>
                            {item.kind === 'bank'
                              ? 'Local bank transfer'
                              : item.kind === 'transfer'
                                ? 'MPAY transfer'
                                : item.kind === 'convert'
                                  ? 'Currency conversion'
                                  : 'Sandbox deposit'}
                          </small>
                        </span>
                      </div>
                      <span className="transaction-date">
                        {new Date(item.created_at).toLocaleDateString('en-GB', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </span>
                      <span
                        className={
                          'status ' +
                          (item.bucket === 'pending' ? 'pending' : '')
                        }
                      >
                        {item.bucket === 'pending' ? 'Pending' : 'Completed'}
                      </span>
                      <strong
                        className={
                          'transaction-amount ' +
                          (BigInt(item.amount) > 0n ? 'positive' : '')
                        }
                      >
                        {BigInt(item.amount) > 0n ? '+' : ''}
                        {display(item.amount, item.currency)}{' '}
                        <small>{item.currency}</small>
                      </strong>
                    </button>
                  );
                },
              )}
              {!activity.length && (
                <p className="empty">
                  {loading ? 'Loading wallet…' : 'No transactions yet.'}
                </p>
              )}
            </section>
          )}
          {section === 'Verification' && (
            <section className="panel simple">
              <ShieldCheck size={30} />
              <h2>Account verification</h2>
              <p>
                Current status: {data?.status || 'Sign in required'}. Use
                fictional references for your sandbox documents.
              </p>
              {data?.status !== 'verified' && data?.status !== 'submitted' && (
                <button
                  className="primary"
                  onClick={() => open(data ? 'verify' : 'login')}
                >
                  {data ? 'Submit documents' : 'Sign in'}
                </button>
              )}
            </section>
          )}
          {section === 'Compliance' && data?.role === 'admin' && (
            <section className="panel simple">
              <ShieldCheck size={30} />
              <h2>Compliance queue</h2>
              <p>
                Review pending sandbox deposits and fictional verification
                references.
              </p>
              <button
                className="small-button"
                disabled={busy || !data.pending?.length}
                onClick={() => void request('settle', {})}
              >
                Settle pending deposits
              </button>
              {data.pending?.length ? (
                <ul className="pending-list">
                  {data.pending.map((row, index) => (
                    <li key={index}>
                      {row.name}
                      <strong>
                        {display(row.amount, row.currency)} {row.currency}
                      </strong>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No deposits awaiting settlement.</p>
              )}
              <h2>Verification requests</h2>
              {data.reviews?.length ? (
                data.reviews.map((review) => (
                  <div className="review" key={review.id}>
                    <strong>
                      {review.name} · {review.type}
                    </strong>
                    <p>{review.documents.join(' · ')}</p>
                    <button
                      className="small-button"
                      disabled={busy}
                      onClick={() =>
                        void request('review', {
                          id: review.id,
                          requestId: review.request_id,
                          decision: 'verified',
                        })
                      }
                    >
                      Approve
                    </button>{' '}
                    <button
                      className="small-button"
                      disabled={busy}
                      onClick={() =>
                        void request('review', {
                          id: review.id,
                          requestId: review.request_id,
                          decision: 'rejected',
                        })
                      }
                    >
                      Reject
                    </button>
                  </div>
                ))
              ) : (
                <p>No verification requests awaiting review.</p>
              )}
            </section>
          )}
          <footer>
            <span>
              MPAY Vanuatu{' '}
              <span className="footer-tagline">
                · Global Money. Local Access.
              </span>
            </span>
            <span>
              Simulated funds only <span className="footer-dot">·</span> Sandbox
              environment
            </span>
          </footer>
        </div>
      </main>
      <nav className="mobile-nav" inert={!!mode}>
        {navigation.map(({ title, icon: Icon }) => (
          <button
            className={section === title ? 'selected' : ''}
            key={title}
            onClick={() => setSection(title)}
          >
            <Icon size={20} />
            {title}
          </button>
        ))}
        {data?.role === 'admin' && (
          <button onClick={() => setSection('Compliance')}>
            <ShieldCheck size={20} />
            Compliance
          </button>
        )}
        {data && (
          <button disabled={busy} onClick={() => void request('logout', {})}>
            <LogOut size={20} />
            Sign out
          </button>
        )}
      </nav>
      {mode && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !busy) setMode('');
          }}
        >
          <section
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-label={heading}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !busy) setMode('');
            }}
          >
            <div className="dialog-head">
              <h2>{heading}</h2>
              <button
                autoFocus
                aria-label="Close"
                disabled={busy}
                onClick={() => setMode('')}
              >
                <X size={21} />
              </button>
            </div>
            {mode === 'help' && (
              <p>
                MPAY is a sandbox wallet for Vanuatu. Use fictional details and
                simulated funds.{' '}
                {data
                  ? 'Sign out from your profile to switch accounts.'
                  : 'You can sign in or register from the workspace.'}
              </p>
            )}
            {mode === 'receive' && (
              <>
                <p>Share your wallet ID with another MPAY user.</p>
                <div className="wallet-id">
                  {data?.id || 'Sign in to get a wallet ID'}
                  {data && (
                    <button
                      className="small-button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(data.id);
                          setError('Wallet ID copied.');
                        } catch {
                          setError('Select and copy the wallet ID above.');
                        }
                      }}
                    >
                      <Copy size={16} /> Copy
                    </button>
                  )}
                </div>
              </>
            )}
            {mode === 'receipt' && receipt && (
              <div className="receipt">
                <p>
                  <strong>{receipt.label}</strong>
                </p>
                {receiptAmounts.map((line) => (
                  <p key={line}>{line}</p>
                ))}
                <p>
                  {new Date(receipt.created_at).toLocaleString()} ·{' '}
                  {receiptStatus}
                </p>
                <p>Reference {receipt.id}</p>
                <button
                  className="small-button"
                  onClick={() => {
                    const link = document.createElement('a');
                    const url = URL.createObjectURL(
                      new Blob(
                        [
                          `MPAY sandbox receipt\n${receipt.label}\n${receiptAmounts.join('\n')}\n${receipt.created_at}\n${receiptStatus}\nReference ${receipt.id}\n`,
                        ],
                        { type: 'text/plain' },
                      ),
                    );
                    link.href = url;
                    link.download = `mpay-${receipt.id}.txt`;
                    link.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  }}
                >
                  Download receipt
                </button>
              </div>
            )}
            {[
              'login',
              'register',
              'verify',
              'deposit',
              'send',
              'convert',
            ].includes(mode) && (
              <form onSubmit={submit}>
                {['login', 'register'].includes(mode) && (
                  <>
                    {mode === 'register' && (
                      <>
                        <label>
                          Account type
                          <select
                            name="type"
                            value={accountType}
                            onChange={(e) => setAccountType(e.target.value)}
                          >
                            <option value="personal">Personal</option>
                            <option value="business">Business</option>
                          </select>
                        </label>
                        <label>
                          {accountType === 'business'
                            ? 'Fictional business name'
                            : 'Fictional name'}
                          <input name="name" required maxLength={80} />
                        </label>
                      </>
                    )}
                    <label>
                      Email
                      <input
                        type="email"
                        name="email"
                        required
                        autoComplete="username"
                        placeholder="name@example.test"
                      />
                    </label>
                    <label>
                      Password
                      <input
                        type="password"
                        name="password"
                        required
                        minLength={mode === 'register' ? 12 : undefined}
                        maxLength={128}
                        autoComplete={
                          mode === 'register'
                            ? 'new-password'
                            : 'current-password'
                        }
                      />
                    </label>
                    {mode === 'login' && (
                      <p className="form-note">
                        New to MPAY?{' '}
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => open('register')}
                        >
                          Create an account
                        </button>
                      </p>
                    )}
                  </>
                )}
                {mode === 'verify' && (
                  <>
                    <p className="form-note">
                      Use fictional references beginning with DEMO-.
                    </p>
                    {data?.type === 'business' ? (
                      <>
                        <label>
                          Business licence reference
                          <input
                            name="first"
                            required
                            placeholder="DEMO-LICENCE"
                            maxLength={50}
                          />
                        </label>
                        <label>
                          Corporate registration document reference
                          <input
                            name="second"
                            required
                            placeholder="DEMO-CERTIFICATE"
                            maxLength={50}
                          />
                        </label>
                      </>
                    ) : (
                      <>
                        <label>
                          First identification type
                          <select name="firstType">
                            <option>Passport</option>
                            <option>National ID</option>
                            <option>Driver licence</option>
                          </select>
                        </label>
                        <label>
                          First identification reference
                          <input
                            name="first"
                            required
                            placeholder="DEMO-001"
                            maxLength={50}
                          />
                        </label>
                        <label>
                          Second identification type
                          <select name="secondType" defaultValue="National ID">
                            <option>Passport</option>
                            <option>National ID</option>
                            <option>Driver licence</option>
                          </select>
                        </label>
                        <label>
                          Second identification reference
                          <input
                            name="second"
                            required
                            placeholder="DEMO-002"
                            maxLength={50}
                          />
                        </label>
                      </>
                    )}
                  </>
                )}
                {['deposit', 'send', 'convert'].includes(mode) && (
                  <>
                    <label>
                      Currency
                      <select name="currency" defaultValue={currency}>
                        {currencies.map((code) => (
                          <option key={code}>{code}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Amount
                      <input
                        name="amount"
                        inputMode="decimal"
                        required
                        placeholder="0.00"
                      />
                    </label>
                    {mode === 'deposit' && (
                      <label>
                        Simulated funding method
                        <select name="method">
                          {[
                            'Visa Debit',
                            'Mastercard',
                            'American Express',
                            'Cryptocurrency',
                            'Bank transfer',
                          ].map((method) => (
                            <option key={method}>{method}</option>
                          ))}
                        </select>
                      </label>
                    )}
                    {mode === 'send' && (
                      <>
                        <label>
                          Destination
                          <select
                            name="destination"
                            value={destination}
                            onChange={(e) => setDestination(e.target.value)}
                          >
                            <option value="mpay">MPAY wallet</option>
                            <option value="bank">
                              Local bank account (VUV)
                            </option>
                          </select>
                        </label>
                        <label>
                          {destination === 'bank'
                            ? 'Fictional bank account reference'
                            : 'Recipient wallet ID'}
                          <input
                            name="recipient"
                            required
                            placeholder={
                              destination === 'bank'
                                ? 'DEMO-1234'
                                : 'MPAY-DEMO-02'
                            }
                            maxLength={50}
                          />
                        </label>
                      </>
                    )}
                    {mode === 'convert' && (
                      <label>
                        Convert to
                        <select
                          name="target"
                          defaultValue={currency === 'VUV' ? 'AUD' : 'VUV'}
                        >
                          {currencies.map((code) => (
                            <option key={code}>{code}</option>
                          ))}
                        </select>
                      </label>
                    )}
                  </>
                )}
                <button
                  className="primary submit"
                  disabled={busy || loading}
                  type="submit"
                >
                  {busy
                    ? 'Working…'
                    : mode === 'verify'
                      ? 'Submit for review'
                      : heading}
                </button>
              </form>
            )}
            {error && (
              <p className="form-note" role="status">
                {error}
              </p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
