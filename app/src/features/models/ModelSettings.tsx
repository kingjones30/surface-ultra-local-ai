import { useEffect, useState, type ReactNode } from 'react';
import { invoke, preview, type Recipe } from '../../bridge';
import { gpuBudget, type GpuBudget } from '../../lib/fit';
import {
  USER_SETTINGS,
  contextOptions,
  recommendedLabel,
  recommendedOf,
  thinkingCapability,
  thinkingZeroLimit,
  validateUserSetting,
} from '../../lib/modelSettings';
import { Button } from '../../components/Button';
import { settingsCopy } from './settingsCopy';

interface LoadedSettings {
  overrides: Record<string, unknown>;
  engineVersion: string | null;
  engineBuild: number | null;
}

interface SetResponse {
  ok: boolean;
  detail: string;
  applied: 'model' | 'presets' | 'none';
  engineBuild: number | null;
}

interface TryResponse {
  ok: boolean;
  answer: string;
  thinkingChars: number;
  completionTokens: number | null;
  seconds: number;
  error: string | null;
  status: number | null;
}

function asStored(value: unknown): string | number | undefined {
  return typeof value === 'string' || typeof value === 'number' ? value : undefined;
}

export function ModelSettings({ recipe }: { recipe: Recipe }) {
  const [settings, setSettings] = useState<LoadedSettings | null>(null);
  const [loadError, setLoadError] = useState('');
  const [propsJson, setPropsJson] = useState<unknown | undefined>(undefined);
  const [budget, setBudget] = useState<GpuBudget | null>(null);
  const [notice, setNotice] = useState('');
  const [noticeOk, setNoticeOk] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [trying, setTrying] = useState(false);
  const [tried, setTried] = useState<TryResponse | null>(null);
  const [fieldError, setFieldError] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [budgetCustom, setBudgetCustom] = useState(false);

  useEffect(() => {
    if (preview) return;
    let live = true;
    invoke<{ gpuMem: string | null; totalMemGB: number | null }>('system')
      .then((info) => { if (live) setBudget(gpuBudget(info?.gpuMem, info?.totalMemGB)); })
      .catch(() => undefined);
    invoke<{ ok: boolean; overrides?: Record<string, unknown>; engineVersion?: string | null; engineBuild?: number | null; error?: string }>('models:get-settings', recipe.id)
      .then((res) => {
        if (!live) return;
        if (res.ok) setSettings({ overrides: res.overrides ?? {}, engineVersion: res.engineVersion ?? null, engineBuild: res.engineBuild ?? null });
        else setLoadError(res.error ?? settingsCopy.loadError);
      })
      .catch(() => { if (live) setLoadError(settingsCopy.loadError); });
    invoke<{ ok: boolean; props?: unknown }>('models:thinking-props', recipe.id)
      .then((res) => { if (live) setPropsJson(res.ok ? (res.props ?? null) : null); })
      .catch(() => { if (live) setPropsJson(null); });
    return () => { live = false; };
  }, [recipe.id]);

  if (preview) return null;

  const refresh = async () => {
    const fresh = await invoke<{ ok: boolean; overrides?: Record<string, unknown>; engineVersion?: string | null; engineBuild?: number | null }>('models:get-settings', recipe.id);
    if (fresh.ok) setSettings({ overrides: fresh.overrides ?? {}, engineVersion: fresh.engineVersion ?? null, engineBuild: fresh.engineBuild ?? null });
  };

  const save = async (key: string | null, value: unknown) => {
    setBusy(key ?? 'all');
    setNotice('');
    setFieldError('');
    try {
      const res = await invoke<SetResponse>('models:set-setting', recipe.id, recipe.preset ?? {}, key, value === undefined ? null : value, recipe.thinking ?? null);
      setNotice(res.detail || settingsCopy.saveFailed);
      setNoticeOk(res.ok);
      await refresh();
      if (res.ok) {
        setDrafts((prev) => {
          const next = { ...prev };
          if (key !== null) delete next[key];
          return next;
        });
        if (key === 'reasoning-budget') setBudgetCustom(false);
      }
    } catch {
      setNotice(settingsCopy.saveFailed);
      setNoticeOk(false);
    } finally {
      setBusy(null);
    }
  };

  const saveDraft = (key: string) => {
    const raw = (drafts[key] ?? '').trim();
    if (key === 'reasoning-budget-message') {
      const checked = validateUserSetting(key, raw);
      if (!checked.ok) {
        setFieldError(checked.error);
        return;
      }
      void save(key, checked.value);
      return;
    }
    if (raw === '') {
      setFieldError(`${key} needs a value (or Reset to go back to recommended).`);
      return;
    }
    const checked = validateUserSetting(key, Number(raw));
    if (!checked.ok) {
      setFieldError(checked.error);
      return;
    }
    if (key === 'reasoning-budget' && !thinkingZeroLimit(recipe.thinking)
      && typeof checked.value === 'number' && checked.value >= 0 && checked.value < 32) {
      setFieldError(settingsCopy.zeroLimitSmall);
      return;
    }
    void save(key, checked.value);
  };

  const trySettings = async () => {
    setTrying(true);
    setTried(null);
    try {
      setTried(await invoke<TryResponse>('models:try-settings', recipe.id));
    } catch {
      setTried({ ok: false, answer: '', thinkingChars: 0, completionTokens: null, seconds: 0, error: settingsCopy.saveFailed, status: null });
    } finally {
      setTrying(false);
    }
  };

  if (!settings) {
    return (
      <section className="details-block">
        <h4>{settingsCopy.title}</h4>
        <p className="muted">{loadError || settingsCopy.loading}</p>
      </section>
    );
  }

  const preset = recipe.preset ?? {};
  const capability = thinkingCapability(recipe, propsJson);
  const showThinking = capability.mode !== 'none' && propsJson !== undefined;
  const tooOld = (minBuild: number) => settings.engineBuild !== null && settings.engineBuild < minBuild;
  const current = (key: string) => asStored(settings.overrides[key]);
  const differs = (key: string) => current(key) !== undefined;
  const options = contextOptions({ memoryGB: recipe.memoryGB, preset, fitGB: recipe.fitGB }, budget?.budgetGB ?? null);
  const hasOverrides = Object.keys(settings.overrides).length > 0;

  const capabilityNote = capability.mode === 'none' ? '' : capability.source === 'catalog' ? settingsCopy.fromCatalog : settingsCopy.fromTemplate;

  const field = (key: string, control: ReactNode) => {
    const spec = USER_SETTINGS.find((s) => s.key === key);
    if (!spec) return null;
    const blocked = tooOld(spec.minBuild);
    return (
      <div className="setting-row" key={key}>
        <div className="setting-head">
          <label>{spec.label}</label>
          {differs(key) && <Button size="sm" variant="ghost" onClick={() => void save(key, null)}>{settingsCopy.reset}</Button>}
        </div>
        {blocked
          ? <p className="mcard-err">This engine is too old for {spec.label}; update the engine on the Engine page.</p>
          : control}
        <p className="fine muted">{recommendedLabel(preset, key)} · {spec.help}</p>
      </div>
    );
  };

  const textField = (key: string, mode: 'decimal' | 'numeric' | 'text') => {
    const shown = drafts[key] ?? String(current(key) ?? recommendedOf(preset, key) ?? '');
    return (
      <div className="setting-inline">
        <input
          value={shown}
          inputMode={mode}
          aria-label={key}
          onChange={(e) => setDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
        />
        <Button size="sm" onClick={() => saveDraft(key)}>{busy === key ? '…' : settingsCopy.save}</Button>
      </div>
    );
  };

  const budgetValue = current('reasoning-budget');
  // A stored 0 on a recipe whose zero limit breaks or does nothing is dead weight
  // (the presets writer drops it): show the recommendation until it is reset.
  const storedBudget = !thinkingZeroLimit(recipe.thinking) && budgetValue === 0 ? undefined : budgetValue;
  const effectiveBudget = storedBudget ?? recommendedOf(preset, 'reasoning-budget');
  const showsMessage = effectiveBudget !== undefined && effectiveBudget !== null && effectiveBudget !== -1;
  const zeroLimit = thinkingZeroLimit(recipe.thinking);
  const budgetMode = (() => {
    if (budgetCustom) return 'custom';
    if (storedBudget === undefined) return 'recommended';
    if (storedBudget === -1) return 'unlimited';
    if (storedBudget === 0) return 'at-once';
    return 'custom';
  })();

  return (
    <section className="details-block">
      <div className="setting-head">
        <h4>{settingsCopy.title}</h4>
        {hasOverrides && <Button size="sm" variant="ghost" onClick={() => void save(null, null)}>{settingsCopy.resetAll}</Button>}
      </div>
      <p className="fine muted">{settingsCopy.desc}</p>
      {settings.engineBuild !== null && <p className="fine muted">{settingsCopy.engineBuild(settings.engineBuild)}</p>}

      {capability.mode === 'always' && (
        <div className="setting-row">
          <div className="setting-head"><label>Thinking</label></div>
          <p>{settingsCopy.alwaysOn} <span className="fine muted">({capabilityNote})</span></p>
        </div>
      )}
      {showThinking && capability.mode === 'switchable' && field('reasoning',
        <select
          aria-label="reasoning"
          value={String(current('reasoning') ?? recommendedOf(preset, 'reasoning') ?? 'off')}
          onChange={(e) => void save('reasoning', e.target.value)}
          disabled={busy === 'reasoning'}
        >
          <option value="on">On</option>
          <option value="off">Off</option>
        </select>,
      )}
      {showThinking && capability.mode === 'switchable' && recipe.thinking?.off === 'budget' && (
        <p className="fine muted">{settingsCopy.budgetOff}</p>
      )}
      {showThinking && capability.efforts.length > 0 && field('reasoning-effort',
        <select
          aria-label="reasoning-effort"
          value={String(current('reasoning-effort') ?? recommendedOf(preset, 'reasoning-effort') ?? '')}
          onChange={(e) => void save('reasoning-effort', e.target.value)}
          disabled={busy === 'reasoning-effort'}
        >
          {(current('reasoning-effort') ?? recommendedOf(preset, 'reasoning-effort') ?? '') === '' && <option value="">{settingsCopy.choose}</option>}
          {capability.efforts.map((level) => <option key={level} value={level}>{level}</option>)}
        </select>,
      )}
      {showThinking && field('reasoning-budget',
        <div className="setting-inline">
          <select
            aria-label="reasoning-budget-mode"
            value={budgetMode}
            onChange={(e) => {
              const mode = e.target.value;
              if (mode === 'unlimited') void save('reasoning-budget', -1);
              else if (mode === 'at-once') void save('reasoning-budget', 0);
              else if (mode === 'recommended') void save('reasoning-budget', null);
              else {
                setBudgetCustom(true);
                setDrafts((prev) => ({ ...prev, 'reasoning-budget': typeof budgetValue === 'number' && budgetValue > 0 ? String(budgetValue) : '' }));
              }
            }}
            disabled={busy === 'reasoning-budget'}
          >
            <option value="recommended">{recommendedLabel(preset, 'reasoning-budget')}</option>
            <option value="unlimited">{settingsCopy.unlimited}</option>
            {zeroLimit && <option value="at-once">{settingsCopy.endAtOnce}</option>}
            <option value="custom">{settingsCopy.custom}</option>
          </select>
          {budgetMode === 'custom' && (
            <>
              <input
                value={drafts['reasoning-budget'] ?? (typeof budgetValue === 'number' && budgetValue > 0 ? String(budgetValue) : '')}
                inputMode="numeric"
                aria-label="reasoning-budget"
                onChange={(e) => setDrafts((prev) => ({ ...prev, 'reasoning-budget': e.target.value }))}
              />
              <Button size="sm" onClick={() => saveDraft('reasoning-budget')}>{busy === 'reasoning-budget' ? '…' : settingsCopy.save}</Button>
            </>
          )}
        </div>,
      )}
      {showThinking && showsMessage && field('reasoning-budget-message', textField('reasoning-budget-message', 'text'))}
      {field('temp', textField('temp', 'decimal'))}
      {field('top-p', textField('top-p', 'decimal'))}
      {field('top-k', textField('top-k', 'numeric'))}
      {field('min-p', textField('min-p', 'decimal'))}
      {field('repeat-penalty', textField('repeat-penalty', 'decimal'))}
      {field('ctx-size',
        options.length === 0
          ? <p className="muted">No context size fits this PC.</p>
          : <select
              aria-label="ctx-size"
              value={String(current('ctx-size') ?? recommendedOf(preset, 'ctx-size') ?? '')}
              onChange={(e) => void save('ctx-size', Number(e.target.value))}
              disabled={busy === 'ctx-size'}
            >
              {current('ctx-size') !== undefined && !options.includes(Number(current('ctx-size'))) && (
                <option value={String(current('ctx-size'))}>{Math.round(Number(current('ctx-size')) / 1024)}K tokens (too big for this PC)</option>
              )}
              {options.map((ctx) => <option key={ctx} value={ctx}>{Math.round(ctx / 1024)}K tokens</option>)}
            </select>,
      )}
      {showThinking && capabilityNote && <p className="fine muted">Thinking options {capabilityNote}.</p>}
      {fieldError && <p className="mcard-err">{fieldError}</p>}
      {notice && <p className={noticeOk ? 'state-label ok' : 'mcard-err'}>{notice}</p>}
      <div className="setting-row">
        <Button size="sm" onClick={() => void trySettings()} disabled={trying}>{trying ? settingsCopy.trying : settingsCopy.trySettings}</Button>
        {tried && tried.ok && (
          <p className="fine muted">
            Answer: {tried.answer || settingsCopy.noAnswer} · Thinking: {tried.thinkingChars} characters · {tried.completionTokens ?? '—'} completion tokens in {tried.seconds} s
          </p>
        )}
        {tried && !tried.ok && (
          <p className="mcard-err">{tried.status !== null ? `Router error ${tried.status}: ` : ''}{tried.error ?? settingsCopy.saveFailed}</p>
        )}
      </div>
    </section>
  );
}
