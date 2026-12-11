import { useEffect, useRef, useState } from 'react';
import { invoke, preview } from '../../bridge';
import { buildCopy } from '../../copy/build';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';

type Status = { signedIn: boolean; login: string; fromEnvironment?: boolean; waiting?: { code: string; url: string } };
type LoginEnd = { ok: boolean; login?: string; error?: string; cancelled?: boolean };

export type SignInState =
  | { state: 'reading' }
  | { state: 'in'; login: string; fromEnvironment: boolean }
  | { state: 'out' }
  | { state: 'waiting'; code: string; url: string };

/**
 * The Build with Copilot sign-in: who is signed in, or Sign in with GitHub. That runs the Copilot CLI's own device
 * sign-in (electron/copilotLogin.ts): GitHub opens with the code on the clipboard and the user presses Authorize.
 */
export function CopilotSignIn({ highlight, onChange }: { highlight: boolean; onChange: (signedIn: boolean) => void }) {
  const copy = buildCopy.signIn;
  const [status, setStatus] = useState<SignInState>(preview ? { state: 'out' } : { state: 'reading' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const alive = useRef(true);

  const apply = (next: SignInState) => {
    if (!alive.current) return;
    setStatus(next);
    onChange(next.state === 'in');
  };

  const fromStatus = (r: Status | null): SignInState => {
    if (r?.signedIn) return { state: 'in', login: r.login, fromEnvironment: r.fromEnvironment === true };
    if (r?.waiting) return { state: 'waiting', code: r.waiting.code, url: r.waiting.url };
    return { state: 'out' };
  };

  /** Waits for the user to approve on GitHub; the main process ends the sign-in after 15 minutes. */
  const finish = async () => {
    const end = await invoke<LoginEnd>('build:signin-wait').catch(() => ({ ok: false, error: copy.failed } as LoginEnd));
    if (!alive.current) return;
    if (end.ok) { setError(''); apply({ state: 'in', login: end.login ?? '', fromEnvironment: false }); return; }
    apply({ state: 'out' });
    if (!end.cancelled) setError(end.error || copy.failed);
  };

  useEffect(() => {
    alive.current = true;
    if (!preview) {
      invoke<Status>('build:signin-status')
        .then((r) => {
          const next = fromStatus(r);
          apply(next);
          // A sign-in started before this page was reopened is still waiting for GitHub.
          if (next.state === 'waiting') void finish();
        })
        .catch(() => apply({ state: 'out' }));
    }
    return () => { alive.current = false; };
  }, []);

  const signIn = async () => {
    if (preview) { setError(buildCopy.previewBlock); return; }
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const r = await invoke<{ ok: boolean; code?: string; url?: string; error?: string }>('build:signin-start');
      if (!r.ok || !r.code || !r.url) { setError(r.error ?? copy.failed); return; }
      apply({ state: 'waiting', code: r.code, url: r.url });
      void finish();
    } catch {
      setError(copy.failed);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const copyCode = async (code: string) => {
    try { await navigator.clipboard.writeText(code); setMsg(copy.copied); } catch { /* the code is on the page */ }
  };

  const signOut = async () => {
    await invoke('build:signin-clear').catch(() => undefined);
    const r = await invoke<Status>('build:signin-status').catch(() => null);
    apply(fromStatus(r));
    setMsg(copy.signedOut);
  };

  if (status.state === 'reading') return <div className="card wide"><p className="muted">{copy.reading}</p></div>;

  if (status.state === 'in') {
    return (
      <div className="card wide" role="status">
        <h3><Icon name="checkmark" size={16} /> {status.fromEnvironment ? copy.fromEnvironment : copy.signedIn(status.login)}</h3>
        {msg && <p className="muted">{msg}</p>}
        {!status.fromEnvironment && <div className="row"><Button type="button" onClick={() => void signOut()}>{copy.signOut}</Button></div>}
      </div>
    );
  }

  if (status.state === 'waiting') {
    return (
      <div className="card wide notice" aria-live="polite">
        <h3>{copy.waitTitle}</h3>
        <p className="signin-code"><span className="muted">{copy.codeLabel}</span> <code>{status.code}</code></p>
        <ol className="needs">
          {copy.waitSteps.map((step) => <li key={step}>{step}</li>)}
        </ol>
        <p className="muted" role="status">{copy.waiting}</p>
        {msg && <p className="muted">{msg}</p>}
        <div className="row">
          <Button type="button" onClick={() => void invoke('shell:openExternal', status.url).catch(() => undefined)}><Icon name="copilot" size={16} />{copy.openAgain}</Button>
          <Button type="button" onClick={() => void copyCode(status.code)}>{copy.copyCode}</Button>
          <Button type="button" onClick={() => void invoke('build:signin-cancel').catch(() => undefined)}>{copy.cancel}</Button>
        </div>
      </div>
    );
  }

  return (
    <div className={`card wide${highlight ? ' notice' : ''}`}>
      <h3>{copy.title}</h3>
      <p>{copy.why}</p>
      {busy && <p className="muted" role="status">{copy.starting}</p>}
      {error && <p className="warn">{error}</p>}
      {msg && <p className="muted">{msg}</p>}
      <div className="row">
        <Button variant="primary" type="button" loading={busy} disabled={busy} onClick={() => void signIn()}><Icon name="copilot" size={16} />{copy.submit}</Button>
      </div>
    </div>
  );
}
