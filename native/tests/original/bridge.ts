// Runs in the page before its own scripts: window.superUltra with the same shape as the Electron preload bridge.
import { channelAllowed } from '../../../app/electron/features/ids';

interface WebView { postMessage(message: unknown): void; addEventListener(name: 'message', listener: (event: { data: unknown }) => void): void }
const webview = (window as unknown as { chrome?: { webview?: WebView } }).chrome?.webview;

if (webview && window.top === window) {
  const post = webview.postMessage.bind(webview);
  const calls = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const subscribers = new Map<string, Set<(payload: unknown) => void>>();
  let next = 1;
  const check = (channel: string) => { if (!channelAllowed(channel)) throw new Error('Channel not allowed'); };

  webview.addEventListener('message', ({ data }) => {
    const m = data as { t?: string; id?: number; v?: unknown; k?: string; e?: string; ch?: string; p?: unknown };
    if (m.t === 'host') { fromShell(m.k ?? '', String(m.v ?? '')); return; }
    if (m.t === 'reply') {
      const call = calls.get(m.id ?? 0);
      calls.delete(m.id ?? 0);
      if (m.e !== undefined) call?.reject(new Error(m.e)); else call?.resolve(m.v);
    } else if (m.t === 'push' && m.ch) {
      for (const cb of [...(subscribers.get(m.ch) ?? [])]) cb(m.p);
    }
  });

  // The shell around this page is native: it says which page to show, and hears when the page moves on by itself.
  const fromShell = (what: string, value: string) => {
    if (what === 'open' && value === 'palette') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    else if (what === 'go' || what === 'open') window.dispatchEvent(new CustomEvent(`su:${what}`, { detail: value }));
  };
  for (const what of ['ready', 'page', 'checked']) {
    window.addEventListener(`su:${what}`, (event) => post({ t: 'host', k: what, v: String((event as CustomEvent<unknown>).detail ?? '') }));
  }
  // The tour points at the sidebar, so the shell shows it. This page's own copy counts as seen and never opens.
  try { localStorage.setItem('super-ultra.tour.seen', '1'); } catch { /* the tour may then open once */ }
  window.addEventListener('super-ultra-replay-tour', (event) => { event.stopImmediatePropagation(); post({ t: 'host', k: 'tour', v: '' }); }, true);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync('.titlebar,.side{display:none!important}');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  // The page's width rules are written for the whole window. Here the shell's sidebar (252 px) is outside the page.
  const widen = (rules: CSSRuleList) => {
    for (const rule of rules) if (rule instanceof CSSMediaRule) {
      rule.media.mediaText = rule.media.mediaText.replace(/(width\s*(?::|[<>]=?)\s*)(\d+(?:\.\d+)?)px/g, (_, name: string, px: string) => `${name}${Math.max(0, Number(px) - 252)}px`);
      widen(rule.cssRules);
    }
  };
  window.addEventListener('su:ready', () => { for (const one of document.styleSheets) if (one.href) widen(one.cssRules); }, { once: true });

  const api = {
    invoke: (channel: string, payload?: unknown, ...rest: unknown[]) => {
      check(channel);
      const id = next++;
      const args = payload === undefined && rest.length === 0 ? [] : [payload, ...rest];
      return new Promise((resolve, reject) => { calls.set(id, { resolve, reject }); post({ t: 'invoke', id, ch: channel, args }); });
    },
    on: (channel: string, cb: (payload: unknown) => void) => {
      check(channel);
      const set = subscribers.get(channel) ?? new Set();
      subscribers.set(channel, set);
      set.add(cb);
      return () => { set.delete(cb); if (!set.size && subscribers.get(channel) === set) subscribers.delete(channel); };
    },
    onLog: (cb: (line: string) => void) => api.on('log', (line) => cb(String(line))),
    onProgress: (cb: (p: unknown) => void) => api.on('download-progress', cb),
    onUpdate: (cb: (s: unknown) => void) => api.on('update-status', cb),
    onCatalog: (cb: (m: unknown) => void) => api.on('catalog-updated', cb),
    onBuild: (cb: (msg: unknown) => void) => api.on('build-stream', cb),
    window: (action: string) => { check('window'); post({ t: 'send', ch: 'window', args: [action] }); },
  };
  Object.defineProperty(window, 'superUltra', { value: Object.freeze(api), writable: false, configurable: false });
}
