import { useCallback, useEffect, useState } from 'react';
import { invoke, preview, type Brand, type Settings, type UpdateState } from '../../bridge';
import { settingsCopy } from '../../copy/settings';
import { Button } from '../../components/Button';
import { SectionHeader } from '../../components/Card';
import { Field, Segmented, Select, Switch, Tabs, TextInput } from '../../components/Controls';

export function SettingsPage({ settings, setSettings, brand }: { settings: Settings; setSettings: (s: Settings) => void; brand: Brand }) {
  const [msg, setMsg] = useState('');
  const [updates, setUpdates] = useState<UpdateState | null>(null);
  const [checking, setChecking] = useState(false);
  const [tab, setTab] = useState('general');
  const save = async (s: Settings) => {
    setSettings(s);
    if (!preview) {
      const result = await invoke<Settings | { ok: false; error?: string }>('settings:save', s);
      if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
        setMsg(result.error || 'Settings were not valid.');
        return;
      }
      setMsg(settingsCopy.saved);
    } else setMsg(settingsCopy.previewSave);
  };
  const refreshUpdates = useCallback(() => {
    if (preview) return;
    invoke<UpdateState>('updates:get').then(setUpdates).catch(() => undefined);
  }, []);
  useEffect(refreshUpdates, [refreshUpdates]);
  const checkNow = async () => {
    if (preview) { setMsg(settingsCopy.previewCheck); return; }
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
      <SectionHeader eyebrow={settingsCopy.eyebrow} title={settingsCopy.title} />
      <Tabs tabs={[{ id: 'general', label: settingsCopy.general }, { id: 'updates', label: settingsCopy.updates }]} value={tab} onChange={setTab} />
      {tab === 'general' && (
        <div className="card wide form" role="tabpanel" id="panel-general">
          <Field label={settingsCopy.modelsFolder}><TextInput value={settings.modelsDir} onChange={(e) => setSettings({ ...settings, modelsDir: e.target.value })} /></Field>
          <div className="row"><Button onClick={async () => { const d = await invoke<string | null>('dialog:modelsDir'); if (d) setSettings({ ...settings, modelsDir: d }); }}>{settingsCopy.choose}</Button></div>
          <Field label={settingsCopy.routerPort}><TextInput type="number" value={settings.routerPort} onChange={(e) => setSettings({ ...settings, routerPort: Number(e.target.value) || 9930 })} /></Field>
          <Field label={settingsCopy.engineFolder}><TextInput value={settings.engineDir} onChange={(e) => setSettings({ ...settings, engineDir: e.target.value })} /></Field>
          <Field label={settingsCopy.theme}>
            <Segmented label={settingsCopy.theme} value={settings.theme} onChange={(theme) => save({ ...settings, theme })} options={[{ value: 'dark', label: settingsCopy.dark }, { value: 'light', label: settingsCopy.light }]} />
          </Field>
          <Field label={settingsCopy.keepInTray} note={settingsCopy.keepInTrayNote}>
            <Switch label={settingsCopy.keepInTray} checked={settings.keepInTray} onChange={(keepInTray) => save({ ...settings, keepInTray })} />
          </Field>
          <div><Button variant="primary" onClick={() => save(settings)}>{settingsCopy.save}</Button></div>
          {msg && <p>{msg}</p>}
          <p className="fine">{settingsCopy.privacy.replace('Super Ultra', brand.productName)}</p>
        </div>
      )}
      {tab === 'updates' && (
        <div className="card wide form" role="tabpanel" id="panel-updates">
          <h3>{settingsCopy.updates}</h3>
          <p className="muted">{settingsCopy.current}: {updates?.currentVersion ?? settingsCopy.unknown}</p>
          <p className="muted">{settingsCopy.auto.replace('Super Ultra', brand.productName)}</p>
          <Field label={settingsCopy.channel}>
            <Select value={settings.updateChannel} onChange={(e) => setChannel(e.target.value as Settings['updateChannel'])}>
              <option value="stable">{settingsCopy.stable}</option>
              <option value="nightly">{settingsCopy.nightly}</option>
            </Select>
          </Field>
          <p className="muted">{settingsCopy.lastChecked}: {lastChecked ? new Date(lastChecked).toLocaleString() : settingsCopy.never}</p>
          {updates && updates.signed !== true && <p className="warn">{settingsCopy.unsigned}</p>}
          {updates?.signed === true && <p className="muted">{settingsCopy.signed(updates.publisherName)}</p>}
          {(updates?.status === 'available' || updates?.status === 'downloading') && <p role="status">{settingsCopy.downloading(updates.availableVersion, updates.percent)}</p>}
          {updates?.status === 'downloaded' && <p>{settingsCopy.ready(updates.availableVersion)}</p>}
          {updates?.error && <p className="warn">{updates.error}</p>}
          <div className="row">
            <Button variant="primary" loading={checking} onClick={checkNow}>{settingsCopy.check}</Button>
            {updates?.status === 'downloaded' && <Button onClick={() => invoke('updates:install')}>{settingsCopy.restart}</Button>}
          </div>
        </div>
      )}
      <div id="tour-replay-slot" />
    </section>
  );
}
