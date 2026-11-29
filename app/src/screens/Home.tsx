import { useCallback, useEffect, useState } from 'react';
import { invoke, preview, type Recipe, type Settings } from '../bridge';
import { Button } from '../components/Button';
import { Card, SectionHeader } from '../components/Card';
import { Icon } from '../components/Icon';
import type { Page, RunFn } from '../types';

export function Home({ settings, downloaded, run, go }: { settings: Settings; downloaded: Recipe[]; run: RunFn; go: (p: Page) => void }) {
  const [router, setRouter] = useState<any>(null); const [startup, setStartup] = useState<boolean | null>(null);
  const [voiceHealth, setVoiceHealth] = useState<{ running: boolean; npuReady?: boolean; npuError?: string | null; error?: string } | null>(null);
  const [chat, setChat] = useState<{ role: string; text: string }[]>([]); const [input, setInput] = useState('');
  const [toks, setToks] = useState<string>('—'); const [sending, setSending] = useState(false);
  const refresh = useCallback(() => {
    if (preview) return;
    invoke('router:status').then(setRouter).catch(() => setRouter({ running: false, loaded: [] }));
    invoke<boolean>('startup:status').then(setStartup).catch(() => setStartup(null));
    invoke<any>('services:health').then(setVoiceHealth).catch(() => setVoiceHealth({ running: false }));
  }, []);
  useEffect(() => { refresh(); const t = setInterval(refresh, 8000); return () => clearInterval(t); }, [refresh]);

  const send = async () => {
    if (!input.trim() || sending) return;
    const model = downloaded[0]?.id;
    if (!model) { setChat((c) => [...c, { role: 'app', text: 'Download a model first (Models page).' }]); return; }
    const user = { role: 'you', text: input }; setInput(''); setSending(true); setToks('—');
    setChat((c) => [...c, user, { role: model, text: '' }]);
    const started = performance.now();
    try {
      const res = await fetch(`http://127.0.0.1:${settings.routerPort || 9930}/v1/chat/completions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, stream: true, messages: [...chat.filter((c) => c.role === 'you' || c.role === model).map((c) => ({ role: c.role === 'you' ? 'user' : 'assistant', content: c.text })), { role: 'user', content: user.text }] }),
      });
      if (!res.ok || !res.body) throw new Error(`Router answered ${res.status}`);
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ''; let outTokens = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true });
        for (;;) { const idx = buf.indexOf('\n'); if (idx < 0) break; const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
          if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
          try { const j = JSON.parse(line.slice(5)); const piece: string = j.choices?.[0]?.delta?.content ?? '';
            if (j.timings?.predicted_n) outTokens = j.timings.predicted_n;
            if (j.usage?.completion_tokens) outTokens = j.usage.completion_tokens;
            if (piece) setChat((c) => { const n = [...c]; n[n.length - 1] = { ...n[n.length - 1], text: n[n.length - 1].text + piece }; return n; }); } catch { /* partial line */ } } }
      const secs = (performance.now() - started) / 1000;
      if (outTokens > 0 && secs > 0) setToks(`${(outTokens / secs).toFixed(1)} tok/s`);
    } catch (e) { setChat((c) => { const n = [...c]; n[n.length - 1] = { role: 'app', text: `Could not chat: ${String(e)}. Is the router running?` }; return n; }); }
    finally { setSending(false); }
  };

  return (
    <section>
      <SectionHeader title="Home" desc="Start the router, then chat here or in GitHub Copilot." />
      <div className="grid">
        <Card hover><h3>Model router</h3>
          <p className={router?.running ? 'ok' : 'muted'}>{preview ? 'Unknown in preview' : router === null ? 'Checking…' : router.running ? `Running · ${router.loaded?.length ? `loaded: ${router.loaded.join(', ')}` : 'no model loaded yet'}` : 'Stopped'}</p>
          <div className="row"><Button variant="primary" onClick={() => run('start', async () => { await invoke('script:run', 'Start-Local-Models.ps1', []); refresh(); })}>Start</Button>
            <Button onClick={() => run('stop', async () => { await invoke('script:run', 'Stop-Local-Models.ps1', []); refresh(); })}>Stop</Button></div></Card>
        <Card hover><h3>Start with Windows</h3><p className="muted">{startup === null ? '—' : startup ? 'On — the router starts when you sign in (no model loaded).' : 'Off'}</p>
          <Button variant="primary" onClick={() => run('startup', async () => { await invoke('script:run', 'Install-Startup.ps1', startup ? ['-Remove'] : []); refresh(); })}>{startup ? 'Turn off' : 'Turn on'}</Button></Card>
        <Card hover><h3>GitHub Copilot</h3><p className="muted">Chat with your local models in Copilot.</p>
          <div className="row"><Button variant="primary" onClick={() => run('open', () => invoke('copilot:open'))}>Open Copilot</Button><Button onClick={() => go('copilot')}>Connect models</Button><Button onClick={() => go('build')}>Build with Copilot</Button></div></Card>
        <Card hover><h3><Icon name="voice" size={17} /> Voice &amp; Search</h3>
          <p className={voiceHealth?.running ? 'ok' : 'muted'}>{preview ? 'Unavailable in preview' : voiceHealth === null ? 'Checking…' : voiceHealth.running ? `Running · ${voiceHealth.npuReady ? 'NPU ready' : `NPU not ready${voiceHealth.npuError ? `: ${voiceHealth.npuError}` : ''}`}` : 'Stopped'}</p>
          <p className="muted">Speech and search on the NPU, beside the GPU chat model.</p>
          <div className="row"><Button variant="primary" onClick={() => go('voice')}>Open Voice &amp; Search</Button></div></Card>
      </div>
      <div className="card wide chat"><h3>Try it</h3>
        <div className="chatlog">{chat.length === 0
          ? <p className="muted">Start the router, then ask something. The first reply after a model loads can take about half a minute.</p>
          : chat.map((m, i) => <div key={i} className={`bubble ${m.role === 'you' ? 'you' : ''}`}><b>{m.role}</b><p>{m.text || '…'}</p></div>)}</div>
        <p className="muted">Speed: {toks}</p>
        <div className="row"><input value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} placeholder="Ask something…" />
          <Button variant="primary" loading={sending} onClick={send}><Icon name="send" size={16} />{sending ? 'Thinking…' : 'Send'}</Button></div>
      </div>
    </section>
  );
}
