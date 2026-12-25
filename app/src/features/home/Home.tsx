import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, preview, type Recipe, type Settings } from '../../bridge';
import { loopbackFetch } from '../../lib/loopback';
import { homeCopy } from '../../copy/home';
import { Button } from '../../components/Button';
import { Card, SectionHeader } from '../../components/Card';
import { Select, Switch, TextInput } from '../../components/Controls';
import { Skeleton } from '../../components/Feedback';
import { Icon } from '../../components/Icon';
import { Sparkline } from '../../components/Sparkline';
import type { Page, RunFn } from '../../types';

export function Home({ settings, downloaded, customRecipes = [], run, go, busy = '' }: { settings: Settings; downloaded: Recipe[]; customRecipes?: Recipe[]; run: RunFn; go: (p: Page) => void; busy?: string }) {
  const routerBusy = busy === 'start' || busy === 'stop' || busy === 'startup';
  const [router, setRouter] = useState<any>(null);
  const [startup, setStartup] = useState<boolean | null>(null);
  // What the last sign-in start did (scripts/Start-At-SignIn.ps1 writes logs/sign-in.json).
  const [lastSignIn, setLastSignIn] = useState<{ at: string; ok: boolean; detail: string } | null>(null);
  const [voiceHealth, setVoiceHealth] = useState<{ running: boolean; npuReady?: boolean; npuError?: string | null; error?: string } | null>(null);
  const [chat, setChat] = useState<{ role: string; text: string }[]>([]);
  const [input, setInput] = useState('');
  const [toks, setToks] = useState<string>('—');
  const [speeds, setSpeeds] = useState<number[]>([]);
  const [sending, setSending] = useState(false);
  const [modelId, setModelId] = useState('');
  const sendAbort = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; sendAbort.current?.abort(); }, []);
  const choices = customRecipes.length > 0
    ? [...downloaded, ...customRecipes.filter((recipe) => !downloaded.some((item) => item.id === recipe.id))]
    : downloaded;
  const choiceKey = choices.map((recipe) => recipe.id).join('\n');
  useEffect(() => {
    const ids = choiceKey.split('\n').filter(Boolean);
    setModelId((current) => (current && ids.includes(current) ? current : (ids[0] ?? '')));
  }, [choiceKey]);
  const refresh = useCallback(() => {
    if (preview) return;
    invoke('router:status').then(setRouter).catch(() => setRouter({ running: false, loaded: [] }));
    invoke<boolean>('startup:status').then(setStartup).catch(() => setStartup(null));
    invoke<{ at: string; ok: boolean; detail: string } | null>('startup:last').then(setLastSignIn).catch(() => setLastSignIn(null));
    invoke<any>('services:health').then(setVoiceHealth).catch(() => setVoiceHealth({ running: false }));
  }, []);
  useEffect(() => { refresh(); const t = setInterval(refresh, 8000); return () => clearInterval(t); }, [refresh]);

  const send = async () => {
    if (!input.trim() || sending) return;
    const model = customRecipes.length > 0 ? (modelId || undefined) : downloaded[0]?.id;
    if (!model) { setChat((c) => [...c, { role: 'app', text: homeCopy.needModel }]); return; }
    const user = { role: 'you', text: input }; setInput(''); setSending(true); setToks('—');
    setChat((c) => [...c, user, { role: model, text: '' }]);
    const started = performance.now();
    const ac = new AbortController();
    sendAbort.current = ac;
    const alive = () => mounted.current;
    try {
      const res = await loopbackFetch(`http://127.0.0.1:${settings.routerPort || 9930}/v1/chat/completions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, stream: true, messages: [...chat.filter((c) => c.role === 'you' || c.role === model).map((c) => ({ role: c.role === 'you' ? 'user' : 'assistant', content: c.text })), { role: 'user', content: user.text }] }),
        signal: ac.signal,
      });
      if (!res.ok || !res.body) throw new Error(`Router answered ${res.status}`);
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ''; let outTokens = 0;
      for (;;) { const { done, value } = await reader.read(); if (done || !alive()) break; buf += dec.decode(value, { stream: true });
        for (;;) { const idx = buf.indexOf('\n'); if (idx < 0) break; const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
          if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
          try { const j = JSON.parse(line.slice(5)); const piece: string = j.choices?.[0]?.delta?.content ?? '';
            if (j.timings?.predicted_n) outTokens = j.timings.predicted_n;
            if (j.usage?.completion_tokens) outTokens = j.usage.completion_tokens;
            const secs = (performance.now() - started) / 1000;
            if (alive() && outTokens > 0 && secs > 0.4) {
              const rate = outTokens / secs;
              setToks(`${rate.toFixed(1)} tok/s`);
              setSpeeds((xs) => xs.length && Math.abs(xs[xs.length - 1] - rate) < 0.05 ? xs : [...xs, rate].slice(-24));
            }
            if (alive() && piece) setChat((c) => { const n = [...c]; n[n.length - 1] = { ...n[n.length - 1], text: n[n.length - 1].text + piece }; return n; }); } catch { /* partial line */ } } }
    } catch (e) {
      if (!alive() || ac.signal.aborted) return;
      setChat((c) => { const n = [...c]; n[n.length - 1] = { role: 'app', text: homeCopy.chatFailed(String(e)) }; return n; });
    }
    finally { if (alive()) setSending(false); }
  };

  const npuLine = voiceHealth?.npuReady ? homeCopy.npuReady : homeCopy.npuNot(voiceHealth?.npuError ?? '');

  const routerState = preview ? 'unknown' : router === null ? 'checking' : router.running ? 'on' : 'off';
  const voiceState = preview ? 'unknown' : voiceHealth === null ? 'checking' : voiceHealth.running ? 'on' : 'off';

  return (
    <section className="home">
      <div className="home-head">
        <SectionHeader eyebrow={homeCopy.eyebrow} title={homeCopy.title} desc={homeCopy.desc} />
        <Button variant="primary" onClick={() => run('open', () => invoke('copilot:open'))}><Icon name="copilot" size={15} />{homeCopy.open}</Button>
      </div>

      <div className="status-row">
        <Card className={`status-tile ${routerState}`}>
          <div className="status-top"><span className="status-dot" aria-hidden="true" /><h3>{homeCopy.router}</h3></div>
          {router === null && !preview ? <Skeleton width="60%" height={16} /> : (
            <p className="status-text">{preview ? homeCopy.preview : router.running ? (router.loaded?.length ? homeCopy.runningLoaded(router.loaded.join(', ')) : homeCopy.runningIdle) : homeCopy.stopped}</p>
          )}
          <div className="status-actions">
            <Button size="sm" variant={router?.running ? 'secondary' : 'primary'} loading={busy === 'start'} disabled={routerBusy} onClick={() => run('start', async () => { await invoke('script:run', 'Start-Local-Models.ps1', []); refresh(); }, { log: true })}>{homeCopy.start}</Button>
            <Button size="sm" variant="ghost" loading={busy === 'stop'} disabled={routerBusy} onClick={() => run('stop', async () => { await invoke('script:run', 'Stop-Local-Models.ps1', []); refresh(); }, { log: true })}>{homeCopy.stop}</Button>
          </div>
        </Card>
        <Card className={`status-tile ${voiceState}`}>
          <div className="status-top"><span className="status-dot" aria-hidden="true" /><h3>{homeCopy.voice}</h3></div>
          <p className="status-text">{preview ? homeCopy.voicePreview : voiceHealth === null ? homeCopy.checking : voiceHealth.running ? homeCopy.voiceRunning(npuLine) : homeCopy.stopped}</p>
          <div className="status-actions"><Button size="sm" onClick={() => go('voice')}>{homeCopy.openVoice}<Icon name="chevron" size={14} /></Button></div>
        </Card>
        <Card className="status-tile">
          <div className="status-top"><Icon name="clock" size={15} /><h3>{homeCopy.startup}</h3>
            <span className="grow" />
            <Switch checked={startup === true} disabled={startup === null || routerBusy} label={homeCopy.startup} onChange={(next) => { void run('startup', async () => { await invoke('script:run', 'Install-Startup.ps1', next ? [] : ['-Remove']); refresh(); }, { log: true }); }} />
          </div>
          <p className="status-text">{startup === null ? homeCopy.startupUnknown : startup ? homeCopy.startupOn : homeCopy.startupOff}</p>
          {startup === true && lastSignIn && (
            <p className={`status-text fine ${lastSignIn.ok ? 'muted' : 'warn'}`}>
              {lastSignIn.ok ? homeCopy.lastSignInOk(new Date(lastSignIn.at).toLocaleString()) : homeCopy.lastSignInFailed(new Date(lastSignIn.at).toLocaleString(), lastSignIn.detail)}
            </p>
          )}
        </Card>
      </div>

      <h4>{homeCopy.quick}</h4>
      <div className="quick-grid">
        {homeCopy.actions.map((a) => (
          <button key={a.page} type="button" className="quick" onClick={() => go(a.page)}>
            <span className="quick-icon"><Icon name={a.icon} size={18} /></span>
            <span className="quick-text"><span className="quick-title">{a.title}</span><span className="quick-sub">{a.text}</span></span>
            <Icon name="arrowUpRight" size={15} className="quick-arrow" />
          </button>
        ))}
      </div>
      <div className="card wide chat"><h3>{homeCopy.tryTitle}</h3>
        {customRecipes.length > 0 && <div className="row"><Select aria-label={homeCopy.model} value={modelId} onChange={(e) => setModelId(e.target.value)}>{choices.map((recipe) => <option key={recipe.id} value={recipe.id}>{recipe.title}</option>)}</Select></div>}
        <div className="chatlog">{chat.length === 0
          ? <p className="muted">{homeCopy.tryEmpty}</p>
          : chat.map((m, i) => <div key={i} className={`bubble ${m.role === 'you' ? 'you' : ''}`}><b>{m.role}</b><p>{m.text || '…'}</p></div>)}</div>
        <div className="row"><p className="muted">{homeCopy.speed}: {toks}</p><Sparkline values={speeds} label={speeds.length < 2 ? homeCopy.speedIdle : `${homeCopy.speed}: ${toks}`} /></div>
        <div className="row"><TextInput value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} placeholder={homeCopy.placeholder} />
          <Button variant="primary" loading={sending} onClick={send}><Icon name="send" size={16} />{sending ? homeCopy.thinking : homeCopy.send}</Button></div>
      </div>
    </section>
  );
}
