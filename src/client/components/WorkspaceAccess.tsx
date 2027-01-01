import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Eye,
  EyeOff,
  LockKeyhole,
  MailPlus,
  RefreshCw,
  UserMinus,
  X,
} from 'lucide-react';
import { ClientWorkspace, type Client } from './ClientWorkspace';
import './workspace-access.css';

type Session = {
  authenticated: boolean;
  configured: boolean;
  role: 'client' | 'admin' | null;
  client: Client | null;
};
type Member = {
  id: number;
  email: string;
  state: 'active' | 'invited' | 'expired';
  lastLogin: string | null;
  expiresAt: number | null;
};
type Invitation = { token: string; expiresAt: number };
type Mode = 'admin' | 'client' | 'activate';

async function request<T>(path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Request failed. Please try again.');
  return result;
}

export function LedgerMark() {
  return (
    <span className="ledger-mark">
      <svg viewBox="0 0 28 28" width="28" height="28" fill="none" aria-hidden="true">
        <path
          d="M5 6h18M5 13h12M5 20h6m4-1 3 3 6-7"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      Ledger
    </span>
  );
}

function EntryArt() {
  return (
    <aside className="entry-art">
      <LedgerMark />
      <div className="entry-copy">
        <p>Revenue recovery for service businesses</p>
        <h2>
          Make the enquiries
          <br />
          you already have <em>count.</em>
        </h2>
      </div>
      <svg viewBox="0 0 600 310" preserveAspectRatio="xMidYMax slice" fill="none" aria-hidden="true">
        {Array.from({ length: 25 }, (_, i) => (
          <path
            key={i}
            d={`M-20 ${82 + i * 8} C165 ${-20 + i * 9} 278 ${325 + i * 6} 620 ${8 + i * 12}`}
            stroke="#72c399"
            opacity={0.7 - i * 0.019}
          />
        ))}
        <path d="M-20 106C165 7 278 343 620 44" stroke="#daffc3" strokeWidth="2.5" />
        {[
          [85, 87],
          [296, 165],
          [473, 141],
        ].map(([x, y], i) => (
          <g key={x} transform={`translate(${x} ${y})`}>
            <circle r="24" fill="#114335" stroke="#7fbb98" />
            <circle r="17" fill={i === 2 ? '#daf6ba' : '#2a6751'} />
            {i === 2 ? (
              <path d="m-7 0 5 5 9-10" stroke="#123c31" strokeWidth="3" strokeLinecap="round" />
            ) : (
              <circle r="5" fill="#daf6ba" />
            )}
          </g>
        ))}
      </svg>
    </aside>
  );
}

const getSession = () => request<Session>('/api/pilot/session');
export function WorkspaceAccess({ children, logout }: { children: ReactNode; logout: ReactNode }) {
  const [token, setToken] = useState(() => new URLSearchParams(location.hash.slice(1)).get('activate') || '');
  const [mode, setMode] = useState<Mode>(
    token ? 'activate' : localStorage.getItem('ledger.role') === 'client' ? 'client' : 'admin'
  );
  const [session, setSession] = useState<Session | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (token) history.replaceState(null, '', location.pathname + location.search);
    let active = true;
    getSession()
      .then((s) => {
        if (active) setSession(s);
      })
      .catch(() => {
        if (active) setError('Could not connect to Ledger. Refresh to try again.');
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!session?.authenticated || token) return;
    let active = true;
    async function check() {
      if (document.hidden) return;
      try {
        const fresh = await getSession();
        if (!active) return;
        if (!fresh.authenticated) {
          setSession(fresh);
          setError('Your session ended. Sign in to continue.');
        } else if (fresh.role !== session?.role || fresh.client?.id !== session?.client?.id) {
          window.location.reload();
        } else if (fresh.client) setSession(fresh);
      } catch {
        /* The next focus or timer will retry. */
      }
    }
    const timer = window.setInterval(check, 30_000);
    window.addEventListener('focus', check);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [session?.role, session?.client?.id, token]);

  function switchMode(next: Mode) {
    setToken('');
    setPassword('');
    setConfirm('');
    setShow(false);
    setError('');
    setMode(next);
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mode === 'activate' && password !== confirm) return setError('Passwords do not match.');
    setBusy(true);
    setError('');
    try {
      if (mode === 'admin') await request('/api/pilot/login', 'POST', { password });
      else if (mode === 'activate') await request('/api/client/activate', 'POST', { token, password, email });
      else await request('/api/client/login', 'POST', { email, password });
      const next = await getSession();
      if (!next.authenticated)
        throw Error('Session cookie unavailable. Check your connection and cookie settings.');
      localStorage.setItem('ledger.role', next.role!);
      switchMode(next.role === 'admin' ? 'admin' : 'client');
      setEmail('');
      setSession(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setBusy(false);
    }
  }

  if (session?.authenticated && !token) {
    return session.client ? (
      <ClientWorkspace
        brand={<LedgerMark />}
        key={session.client.id}
        client={session.client}
        logout={logout}
      />
    ) : (
      <>{children}</>
    );
  }
  const activation = mode === 'activate';
  return (
    <main className="entry-shell">
      <EntryArt />
      <div className="entry-main">
        <section className="entry-form">
          <div className="lead-kicker">{activation ? 'Private invitation' : 'Workspace access'}</div>
          <h1>{activation ? 'Set up your account' : 'Sign in to Ledger'}</h1>
          {!session && !error && <p role="status">Checking your session…</p>}
          {session && !session.configured && (
            <p role="alert">An administrator needs to run the pilot setup command and restart Ledger.</p>
          )}
          {session?.configured && (
            <>
              {activation ? (
                <p>Enter the address your administrator invited and choose a password.</p>
              ) : (
                <div className="entry-toggle" role="group" aria-label="Sign in as">
                  {(['admin', 'client'] as const).map((role) => (
                    <button
                      type="button"
                      key={role}
                      disabled={busy}
                      aria-pressed={role === mode}
                      onClick={() => switchMode(role)}
                    >
                      {role === 'admin' ? 'Administrator' : 'Client'}
                    </button>
                  ))}
                </div>
              )}
              <form onSubmit={submit} className="grid gap-5">
                {mode !== 'admin' && (
                  <label>
                    Email address
                    <input
                      className="lead-field"
                      type="email"
                      autoComplete="username"
                      required
                      maxLength={254}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </label>
                )}
                <label>
                  {activation ? 'New password' : 'Password'}
                  <div className="relative">
                    <input
                      className="lead-field !pr-12"
                      type={show ? 'text' : 'password'}
                      autoComplete={activation ? 'new-password' : 'current-password'}
                      required
                      minLength={activation ? 12 : undefined}
                      maxLength={mode === 'admin' ? 1024 : 256}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      aria-label={show ? 'Hide password' : 'Show password'}
                      className="absolute inset-y-0 right-0 grid w-12 place-items-center text-[var(--muted)]"
                      onClick={() => setShow((v) => !v)}
                    >
                      {show ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </label>
                {activation && (
                  <label>
                    Confirm password
                    <input
                      className="lead-field"
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={12}
                      maxLength={256}
                      value={confirm}
                      onChange={(e) => setConfirm(e.target.value)}
                    />
                    <small>Use at least 12 characters.</small>
                  </label>
                )}
                <button className="lead-primary" disabled={busy}>
                  {busy ? 'Please wait…' : activation ? 'Activate account' : 'Sign in'}
                  <ArrowRight size={17} />
                </button>
              </form>
              {activation ? (
                <button
                  className="mt-5 text-[var(--brand)]"
                  disabled={busy}
                  onClick={() => switchMode('client')}
                >
                  Back to sign in
                </button>
              ) : (
                <p className="entry-hint">
                  <LockKeyhole size={15} />
                  {mode === 'client'
                    ? 'For a new or forgotten password, ask your administrator for a private setup link.'
                    : 'Use the administrator password for this installation.'}
                </p>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="lead-error mt-4">
              {error}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}

export function ClientAccessPanel({ businessId, name }: { businessId: number; name: string }) {
  const base = '/api/pilot/businesses/' + businessId + '/members';
  const [members, setMembers] = useState<Member[] | null>(null);
  const [email, setEmail] = useState('');
  const [invite, setInvite] = useState<(Invitation & { email: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);
  const link = invite ? location.origin + '/#activate=' + invite.token : '';
  useEffect(() => {
    let active = true;
    request<Member[]>(base)
      .then((list) => {
        if (active) setMembers(list);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [base, revision]);

  async function update(member?: Member, revoke = false) {
    if (
      member &&
      !window.confirm(
        (revoke ? 'Remove access for ' : 'Sign out and replace the password and any previous link for ') +
          member.email +
          '?'
      )
    )
      return;
    setInvite(null);
    setCopied(false);
    setError('');
    setBusy(true);
    setNotice('');
    try {
      if (member && revoke) {
        await request(base + '/' + member.id, 'DELETE');
        setNotice('Access removed for ' + member.email + '.');
      } else {
        const result = await request<Invitation>(
          member ? base + '/' + member.id + '/reset' : base,
          'POST',
          member ? {} : { email }
        );
        setInvite({ ...result, email: member?.email || email.trim().toLowerCase() });
        setEmail('');
      }
      setRevision((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to change access.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="saas-card member-panel">
      <div className="lead-kicker">{name}</div>
      <h1>Client access</h1>
      <p>
        Invite a person to manage this business’s enquiries, quotes and reports. Only the administrator can
        approve emails, change delivery settings or manage integrations.
      </p>
      <form
        className="member-form"
        onSubmit={(e) => {
          e.preventDefault();
          void update();
        }}
      >
        <label>
          Client email
          <input
            type="email"
            className="lead-field"
            required
            maxLength={254}
            placeholder="name@business.co.uk"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <button className="lead-primary" disabled={busy}>
          <MailPlus size={17} />
          Create invitation
        </button>
      </form>
      {error && (
        <div className="lead-error" role="alert">
          {error}
          <button
            type="button"
            className="underline"
            onClick={() => {
              setError('');
              setRevision((v) => v + 1);
            }}
          >
            Reload list
          </button>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {invite && (
        <div className="member-link" role="status">
          <div className="flex items-center justify-between gap-2">
            <strong>Private setup link for {invite.email}</strong>
            <button aria-label="Hide setup link" onClick={() => setInvite(null)}>
              <X size={18} />
            </button>
          </div>
          <p>
            Share this link privately. No email was sent. It works once and expires{' '}
            {new Date(invite.expiresAt).toLocaleString()}.
          </p>
          {['localhost', '127.0.0.1'].includes(location.hostname) && (
            <p>
              <strong>
                This link only works on this computer. Use a hosted HTTPS workspace for external clients.
              </strong>
            </p>
          )}
          <div className="member-form">
            <input
              aria-label="Private setup link"
              className="lead-field"
              readOnly
              value={link}
              onFocus={(e) => e.target.select()}
            />
            <button
              className="lead-secondary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(link);
                  setCopied(true);
                } catch {
                  setError('Select and copy the link manually.');
                }
              }}
            >
              {copied ? <Check size={16} /> : <Copy size={16} />}
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
        </div>
      )}
      <h2>People with access</h2>
      {!members && !error && <p>Loading members…</p>}
      {members?.length === 0 && <p>Only the administrator can sign in to this business.</p>}
      {members?.map((member) => (
        <article key={member.id} className="member-row">
          <div>
            <strong>{member.email}</strong>
            <p className="text-sm">
              {member.state === 'active'
                ? 'Active · Last login ' + new Date(member.lastLogin!).toLocaleString()
                : member.state === 'expired'
                  ? 'Invitation expired'
                  : 'Invited · Expires ' + new Date(member.expiresAt!).toLocaleString()}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="lead-secondary" disabled={busy} onClick={() => void update(member)}>
              <RefreshCw size={14} />
              {member.state === 'active' ? 'Reset access' : 'Replace link'}
            </button>
            <button className="lead-secondary" disabled={busy} onClick={() => void update(member, true)}>
              <UserMinus size={14} />
              Remove
            </button>
          </div>
        </article>
      ))}
    </section>
  );
}
