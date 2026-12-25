import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { shellCopy } from '../copy/shell';
import { featuresIn } from '../features/registry';
import type { FeatureGroup, FeatureModule } from '../features/types';
import type { Page } from '../types';
import { collapse } from '../theme/motion';
import { Icon, type IconName } from './Icon';
import { SETUP_STEPS } from './Stepper';

export interface RouterState { running: boolean; loaded: string[] }
type GroupId = Exclude<FeatureGroup, 'workspace'>;
const GROUP_ICON: Record<GroupId, IconName> = { setup: 'rocket', build: 'build', system: 'wrench' };

function readCollapsed(): boolean {
  try { return localStorage.getItem('su.side.collapsed') === '1'; } catch { return false; }
}
function saveCollapsed(value: boolean) {
  try { localStorage.setItem('su.side.collapsed', value ? '1' : '0'); } catch { /* per-viewer convenience only */ }
}
/** Opens the command palette, which listens for Ctrl+K on the window. */
function openPalette() {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
}
function groupOf(page: Page): GroupId | null {
  for (const g of ['setup', 'build', 'system'] as GroupId[]) if (featuresIn(g).some((f) => f.id === page)) return g;
  return null;
}

/**
 * The app's navigation. It never scrolls: daily pages sit on top, and Build, System and Setup are submenus that open
 * one at a time (an accordion when expanded, a flyout beside the icon rail when folded).
 */
export function Sidebar({ page, go, done, router, preview, openGuide, openLogs }: {
  page: Page; go: (p: Page) => void; done: Record<Page, boolean>; router: RouterState | null; preview: boolean;
  openGuide: () => void; openLogs: () => void;
}) {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [open, setOpen] = useState<GroupId | null>(groupOf(page));
  const [fly, setFly] = useState<{ id: GroupId; top: number; left: number } | null>(null);
  const [tip, setTip] = useState<{ label: string; top: number; left: number } | null>(null);
  const closeTimer = useRef<number | null>(null);

  const doneCount = SETUP_STEPS.filter((s) => done[s.id]).length;
  const total = SETUP_STEPS.length;
  const setupComplete = doneCount === total;

  useEffect(() => { saveCollapsed(collapsed); setFly(null); setTip(null); }, [collapsed]);
  useEffect(() => { const g = groupOf(page); if (g) setOpen(g); setFly(null); }, [page]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setFly(null); setTip(null); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const cancelClose = () => { if (closeTimer.current) { window.clearTimeout(closeTimer.current); closeTimer.current = null; } };
  const closeSoon = () => { cancelClose(); closeTimer.current = window.setTimeout(() => setFly(null), 160); };
  const showFly = (id: GroupId, el: HTMLElement) => { cancelClose(); const r = el.getBoundingClientRect(); setTip(null); setFly({ id, top: r.top - 6, left: r.right + 8 }); };
  const showTip = (label: string, el: HTMLElement) => { if (!collapsed) return; const r = el.getBoundingClientRect(); setTip({ label, top: r.top + r.height / 2, left: r.right + 10 }); };

  const navTo = (id: Page) => { go(id); setFly(null); setTip(null); };

  const item = (f: FeatureModule, opts: { child?: boolean; stepState?: boolean } = {}) => {
    const on = page === f.id;
    return (
      <button key={f.id} type="button" className={`nav${on ? ' on' : ''}${opts.child ? ' child' : ''}`} onClick={() => navTo(f.id)}
        aria-current={on ? 'page' : undefined} aria-label={collapsed ? f.title : undefined}
        onMouseEnter={(e) => !opts.child && showTip(f.title, e.currentTarget)} onMouseLeave={() => setTip(null)}
        onFocus={(e) => !opts.child && showTip(f.title, e.currentTarget)} onBlur={() => setTip(null)}>
        {on && <motion.span layoutId={opts.child && collapsed ? 'fly-active' : 'nav-active'} className="nav-active" transition={{ type: 'spring', stiffness: 520, damping: 42 }} />}
        <Icon name={f.icon} size={17} />
        <span className="nav-label">{f.title}</span>
        {opts.stepState !== undefined && (opts.stepState
          ? <span className="nav-state ok" aria-label="done"><Icon name="checkmark" size={11} strokeWidth={3} /></span>
          : <span className="nav-state" aria-hidden="true" />)}
      </button>
    );
  };

  const children = (g: GroupId) => featuresIn(g).map((f) => item(f, { child: true, stepState: g === 'setup' && f.id !== 'welcome' ? done[f.id] : undefined }));

  const groupRow = (g: GroupId) => {
    const isOpen = !collapsed && open === g;
    const hasActive = featuresIn(g).some((f) => f.id === page);
    const isSetup = g === 'setup';
    const label = isSetup ? (setupComplete ? shellCopy.setupComplete : shellCopy.setupFinish) : shellCopy.groups[g];
    return (
      <div key={g} className={`group${isOpen ? ' open' : ''}${isSetup && !setupComplete ? ' setup-pending' : ''}`}>
        <button type="button" className={`group-row${hasActive ? ' has-active' : ''}${fly?.id === g ? ' flying' : ''}`}
          aria-expanded={collapsed ? fly?.id === g : isOpen} aria-label={collapsed ? label : undefined}
          onClick={(e) => (collapsed ? (fly?.id === g ? setFly(null) : showFly(g, e.currentTarget)) : setOpen(isOpen ? null : g))}
          onMouseEnter={(e) => collapsed && showFly(g, e.currentTarget)} onMouseLeave={() => collapsed && closeSoon()}>
          {isSetup
            ? <span className="setup-ring" style={{ ['--p' as string]: `${(doneCount / total) * 100}%` }} aria-hidden="true">
                {setupComplete ? <Icon name="checkmark" size={11} strokeWidth={3} /> : <span>{doneCount}</span>}
              </span>
            : <Icon name={GROUP_ICON[g]} size={17} />}
          <span className="nav-label">{label}{isSetup && !setupComplete && <span className="group-sub">{shellCopy.setupProgress(doneCount, total)}</span>}</span>
          <motion.span className="group-chev" animate={{ rotate: isOpen ? 90 : 0 }} transition={{ duration: 0.18 }}><Icon name="chevron" size={14} /></motion.span>
        </button>
        <AnimatePresence initial={false}>
          {isOpen && <motion.div className="group-items" {...collapse}>{children(g)}</motion.div>}
        </AnimatePresence>
      </div>
    );
  };

  const status = preview ? 'unknown' : router === null ? 'checking' : router.running ? (router.loaded.length ? 'loaded' : 'idle') : 'stopped';
  const statusText = preview ? shellCopy.routerPreview
    : router === null ? shellCopy.routerChecking
      : !router.running ? shellCopy.routerStopped
        : router.loaded.length ? shellCopy.routerLoaded(router.loaded.join(', ')) : shellCopy.routerIdle;

  return (
    <nav className={`side${collapsed ? ' collapsed' : ''}`} aria-label="Main">
      <div className="side-head">
        <button type="button" className="side-search" onClick={openPalette} aria-label={shellCopy.search}
          onMouseEnter={(e) => showTip(`${shellCopy.search} (Ctrl K)`, e.currentTarget)} onMouseLeave={() => setTip(null)}>
          <Icon name="search" size={15} />
          <span className="side-search-label">{shellCopy.searchShort}…</span>
          <kbd>Ctrl K</kbd>
        </button>
        <button type="button" className="side-fold" onClick={() => setCollapsed((v) => !v)}
          aria-label={collapsed ? shellCopy.expand : shellCopy.collapse} title={collapsed ? shellCopy.expand : shellCopy.collapse}>
          <Icon name={collapsed ? 'foldRight' : 'foldLeft'} size={16} />
        </button>
      </div>

      <div className="side-body">
        {!setupComplete && groupRow('setup')}
        <div className="nav-list">{featuresIn('workspace').map((f) => item(f))}</div>
        <div className="nav-sep" aria-hidden="true" />
        {groupRow('build')}
        {groupRow('system')}
        {setupComplete && groupRow('setup')}
      </div>

      <div className="side-foot">
        <button type="button" className={`router-pill ${status}`} onClick={() => navTo('home')} aria-label={`${shellCopy.router}: ${statusText}`}
          onMouseEnter={(e) => showTip(`${shellCopy.router}: ${statusText}`, e.currentTarget)} onMouseLeave={() => setTip(null)}>
          <span className="router-dot" aria-hidden="true" />
          <span className="router-text">
            <span className="router-label">{shellCopy.router}</span>
            <span className="router-state">{statusText}</span>
          </span>
        </button>
        <div className="side-tools">
          <button type="button" className="tool" onClick={openGuide} aria-label={shellCopy.guide}
            onMouseEnter={(e) => showTip(shellCopy.guide, e.currentTarget)} onMouseLeave={() => setTip(null)}><Icon name="guide" size={16} /></button>
          <button type="button" className="tool" onClick={openLogs} aria-label={shellCopy.logs}
            onMouseEnter={(e) => showTip(shellCopy.logs, e.currentTarget)} onMouseLeave={() => setTip(null)}><Icon name="logs" size={16} /></button>
        </div>
      </div>

      {createPortal(
        <AnimatePresence>
          {fly && collapsed && (
            <motion.div key={fly.id} className="flyout" role="menu" aria-label={shellCopy.groups[fly.id]}
              style={{ top: Math.min(fly.top, window.innerHeight - 60 - featuresIn(fly.id).length * 34), left: fly.left }}
              initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -4 }} transition={{ duration: 0.14 }}
              onMouseEnter={cancelClose} onMouseLeave={closeSoon}>
              <div className="flyout-title">{fly.id === 'setup' ? `${shellCopy.groups.setup} · ${shellCopy.setupProgress(doneCount, total)}` : shellCopy.groups[fly.id]}</div>
              {children(fly.id)}
            </motion.div>
          )}
          {tip && collapsed && !fly && (
            <motion.div key="tip" className="side-tip" role="tooltip" style={{ top: tip.top, left: tip.left }}
              initial={{ opacity: 0, x: -4 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }}>
              {tip.label}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </nav>
  );
}
