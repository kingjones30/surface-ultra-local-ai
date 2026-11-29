import { useCallback, useEffect, useState } from 'react';
import { invoke, preview, type Brand, type Settings, type UpdateState } from '../bridge';
import { Button } from '../components/Button';
import { SectionHeader } from '../components/Card';

export function SettingsPage({ settings, setSettings, brand }: { settings: Settings; setSettings: (s: Settings) => void; brand: Brand }) {
  const [msg, setMsg] = useState('');
  const [updates, setUpdates] = useState<UpdateState | null>(null);
  const [checking, setChecking] = useState(false);
  const save = async (s: Settings) => {
    setSettings(s);
    if (!preview) { await invoke('settings:save', s); setMsg('Saved.'); } else setMsg('Preview: settings are not saved here.');
  };
  const refreshUpdates = useCallback(() => {
    if (preview) return;
    invoke<UpdateState>('updates:get').then(setUpdates).catch(() => undefined);
  }, []);
  useEffect(refreshUpdates, [refreshUpdates]);
  const checkNow = async () => {
    if (preview) { setMsg('Preview: update checks run in the installed app.'); return; }
    setChecking(true);
    try {
      const result = await invoke<{ state: UpdateState }>('updates:check');
      setUpdates(result.state);
      setSettings({ ...settings, lastUpdateCheckAt: result.state.lastCheckedAt });
    } finally { setChecking(false); }
  };
  const setChannel = async (channel: 'stable' | 'nightly') => {
    const next = { ...settings, updateChannel: channel };
    await save(next);
    if (!preview) invoke<UpdateState>('updates:setChannel', channel).then(setUpdates).catch(() => undefined);
  };
  const lastChecked = updates?.lastCheckedAt ?? settings.lastUpdateCheckAt;
  return (
    <section>
      <SectionHeader title="Settings" />
      <div className="card wide form">
        <label>Models folder<input value={settings.modelsDir} onChange={(e) => setSettings({ ...settings, modelsDir: e.target.value })} /></label>
        <div className="row"><Button onClick={async () => { const d = await invoke<string | null>('dialog:modelsDir'); if (d) setSettings({ ...settings, modelsDir: d }); }}>Choose folder…</Button></div>
        <label>Router port<input type="number" value={settings.routerPort} onChange={(e) => setSettings({ ...settings, routerPort: Number(e.target.value) || 9930 })} /></label>
        <label>Engine folder<input value={settings.engineDir} onChange={(e) => setSettings({ ...settings, engineDir: e.target.value })} /></label>
        <label>Theme<select value={settings.theme} onChange={(e) => save({ ...settings, theme: e.target.value as Settings['theme'] })}><option value="dark">Dark</option><option value="light">Light</option></select></label>
        <div><Button variant="primary" onClick={() => save(settings)}>Save settings</Button></div>
        {msg && <p>{msg}</p>}
        <p className="fine">{brand.productName} stores no tokens or keys, sends no telemetry, and only talks to GitHub, Hugging Face and winget sources.</p>
      </div>
      <div className="card wide form">
        <h3>Updates</h3>
        <p className="muted">Current version: {updates?.currentVersion ?? '—'}</p>
        <label>Channel
          <select value={settings.updateChannel} onChange={(e) => setChannel(e.target.value as Settings['updateChannel'])}>
            <option value="stable">Stable (weekly)</option>
            <option value="nightly">Nightly</option>
          </select>
        </label>
        <p className="muted">Last checked: {lastChecked ? new Date(lastChecked).toLocaleString() : 'Never'}</p>
        {updates?.signed === false && <p className="warn">Updates are unsigned — Windows may warn when installing.</p>}
        {updates?.signed === true && <p className="muted">Signed by {updates.publisherName}. Only updates signed by {updates.publisherName} are accepted.</p>}
        {updates?.status === 'downloaded' && <p>Update {updates.availableVersion} is ready — use the “Update ready” prompt to restart and install.</p>}
        {updates?.error && <p className="warn">{updates.error}</p>}
        <div className="row">
          <Button variant="primary" loading={checking} onClick={checkNow}>Check now</Button>
          {updates?.status === 'downloaded' && <Button onClick={() => invoke('updates:install')}>Restart to install</Button>}
        </div>
      </div>
    </section>
  );
}
