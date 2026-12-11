import { useEffect, useState } from 'react';
import { invoke, preview } from '../../bridge';
import { buildCopy } from '../../copy/build';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';

/** electron/copilotSignIn.ts TOKEN_PAGE. */
const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new';

export type SignInState = { state: 'reading' } | { state: 'in'; login: string; fromEnvironment: boolean } | { state: 'out' };

/** The Build with Copilot sign-in: shows who is signed in, or how to sign in with a GitHub token. */
export function CopilotSignIn({ highlight, onChange }: { highlight: boolean; onChange: (signedIn: boolean) => void }) {
  const copy = buildCopy.signIn;
  const [status, setStatus] = useState<SignInState>(preview ? { state: 'out' } : { state: 'reading' });
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const apply = (next: SignInState) => {
    setStatus(next);
    onChange(next.state === 'in');
  };

  useEffect(() => {
    if (preview) return;
    invoke<{ signedIn: boolean; login: string; fromEnvironment?: boolean }>('build:signin-status')
      .then((r) => apply(r.signedIn ? { state: 'in', login: r.login, fromEnvironment: r.fromEnvironment === true } : { state: 'out' }))
      .catch(() => apply({ state: 'out' }));
  }, []);

  const submit = async () => {
    if (preview) { setError(buildCopy.previewBlock); return; }
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const r = await invoke<{ ok: boolean; login?: string; error?: string }>('build:signin-save', token);
      if (!r.ok) { setError(r.error ?? copy.failed); return; }
      setToken('');
      apply({ state: 'in', login: r.login ?? '', fromEnvironment: false });
    } catch {
      setError(copy.failed);
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    await invoke('build:signin-clear').catch(() => undefined);
    const r = await invoke<{ signedIn: boolean; login: string; fromEnvironment?: boolean }>('build:signin-status').catch(() => null);
    apply(r?.signedIn ? { state: 'in', login: r.login, fromEnvironment: r.fromEnvironment === true } : { state: 'out' });
    setMsg(copy.signedOut);
  };

  if (status.state === 'reading') return <div className="card wide"><p className="muted">{copy.reading}</p></div>;

  if (status.state === 'in') {
    return (
      <div className="card wide" role="status">
        <h3><Icon name="checkmark" size={16} /> {status.fromEnvironment ? copy.fromEnvironment : copy.signedIn(status.login)}</h3>
        {!status.fromEnvironment && <div className="row"><Button type="button" onClick={() => void signOut()}>{copy.signOut}</Button></div>}
      </div>
    );
  }

  return (
    <div className={`card wide${highlight ? ' notice' : ''}`}>
      <h3>{copy.title}</h3>
      <p>{copy.why}</p>
      <ol className="needs">
        <li>{copy.step1}</li>
        <li>{copy.step2}</li>
        <li>{copy.step3}</li>
      </ol>
      <div className="row">
        <Button type="button" onClick={() => void invoke('shell:openExternal', TOKEN_PAGE).catch(() => undefined)}><Icon name="copilot" size={16} />{copy.openPage}</Button>
      </div>
      <label className="span-2">{copy.paste}
        <input type="password" autoComplete="off" spellCheck={false} placeholder={copy.placeholder} value={token}
          onChange={(e) => setToken(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && token.trim() && !busy) void submit(); }} />
      </label>
      {busy && <p className="muted" role="status">{copy.checking}</p>}
      {error && <p className="warn">{error}</p>}
      {msg && <p className="muted">{msg}</p>}
      <div className="row">
        <Button variant="primary" type="button" loading={busy} disabled={busy || !token.trim()} onClick={() => void submit()}>{copy.submit}</Button>
      </div>
    </div>
  );
}
