import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { shellCopy } from '../copy/shell';
import { featureGroups, featuresIn, setupGroup } from '../features/registry';
import type { Page } from '../types';
import { collapse } from '../theme/motion';
import { Icon } from './Icon';
import { SETUP_STEPS } from './Stepper';

export interface RouterState { running: boolean; loaded: string[] }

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

function NavItem({ id, title, icon, page, go, collapsed, done }: {
  id: Page; title: string; icon: Parameters<typeof Icon>[0]['name']; page: Page; go: (p: Page) => void; collapsed: boolean; done?: boolean;
}) {
  const on = page === id;
  return (
    <button type="button" className={`nav${on ? ' on' : ''}`} onClick={() => go(id)} aria-current={on ? 'page' : undefined} title={collapsed ? title : undefined}>
      {on && <motion.span layoutId="nav-active" className="nav-active" transition={{ type: 'spring', stiffness: 520, damping: 42 }} />}
      <Icon name={icon} size={17} />
      <span className="nav-label">{title}</span>
      {done !== undefined && !collapsed && (done
        ? <span className="nav-state ok" aria-label="done"><Icon name="checkmark" size={13} strokeWidth={2.5} /></span>
        : <span className="nav-state" aria-hidden="true" />)}
    </button>
  );
}

export function Sidebar({ page, go, done, router, preview, openGuide, openLogs, onCollapse }: {
  page: Page; go: (p: Page) => void; done: Record<Page, boolean>; router: RouterState | null; preview: boolean;
  openGuide: () => void; openLogs: () => void; onCollapse?: (collapsed: boolean) => void;
}) {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const doneCount = SETUP_STEPS.filter((s) => done[s.id]).length;
  const total = SETUP_STEPS.length;
  const allDone = doneCount === total;
  const onSetupPage = featuresIn(setupGroup).some((f) => f.id === page);
  // The step list opens on a setup page (or when asked), so the daily navigation never has to scroll.
  const [setupOpen, setSetupOpen] = useState(onSetupPage);

  useEffect(() => { onCollapse?.(collapsed); saveCollapsed(collapsed); }, [collapsed, onCollapse]);
  useEffect(() => { setSetupOpen(onSetupPage); }, [onSetupPage]);

  const status = preview ? 'unknown' : router === null ? 'checking' : router.running ? (router.loaded.length ? 'loaded' : 'idle') : 'stopped';
  const statusText = preview ? shellCopy.routerPreview
    : router === null ? shellCopy.routerChecking
      : !router.running ? shellCopy.routerStopped
        : router.loaded.length ? shellCopy.routerLoaded(router.loaded.join(', ')) : shellCopy.routerIdle;

  return (
    <nav className={`side${collapsed ? ' collapsed' : ''}`} aria-label="Main">
      <div className="side-top">
        <button type="button" className="side-search" onClick={openPalette} title={collapsed ? shellCopy.search : undefined}>
          <Icon name="search" size={15} />
          <span className="side-search-label">{shellCopy.search}…</span>
          <kbd>Ctrl K</kbd>
        </button>
      </div>

      <div className="side-scroll">
        <section className={`side-setup${allDone ? ' complete' : ''}`}>
          <button type="button" className="side-setup-head" onClick={() => (collapsed ? go('welcome') : setSetupOpen((v) => !v))}
            aria-expanded={collapsed ? undefined : setupOpen} title={collapsed ? `${shellCopy.groups.setup} · ${shellCopy.setupProgress(doneCount, total)}` : undefined}>
            <span className="setup-ring" style={{ ['--p' as string]: `${(doneCount / total) * 100}%` }} aria-hidden="true">
              {allDone ? <Icon name="checkmark" size={12} strokeWidth={2.75} /> : <span>{doneCount}</span>}
            </span>
            <span className="side-setup-text">
              <span className="side-setup-title">{allDone ? shellCopy.setupComplete : shellCopy.setupFinish}</span>
              <span className="side-setup-sub">{shellCopy.setupProgress(doneCount, total)}</span>
            </span>
            <motion.span className="side-setup-chev" animate={{ rotate: setupOpen ? 180 : 0 }} transition={{ duration: 0.2 }}><Icon name="chevronDown" size={15} /></motion.span>
          </button>
          <AnimatePresence initial={false}>
            {setupOpen && !collapsed && (
              <motion.div className="side-setup-list" {...collapse}>
                {featuresIn(setupGroup).map((f) => (
                  <NavItem key={f.id} id={f.id} title={f.title} icon={f.icon} page={page} go={go} collapsed={collapsed}
                    done={f.id === 'welcome' ? undefined : done[f.id]} />
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </section>

        {featureGroups.map((group) => (
          <div key={group} className="nav-section">
            <div className="nav-group">{shellCopy.groups[group]}</div>
            {featuresIn(group).map((f) => (
              <NavItem key={f.id} id={f.id} title={f.title} icon={f.icon} page={page} go={go} collapsed={collapsed} />
            ))}
          </div>
        ))}
      </div>

      <div className="side-foot">
        <button type="button" className={`router-pill ${status}`} onClick={() => go('home')} title={collapsed ? `${shellCopy.router}: ${statusText}` : undefined}>
          <span className="router-dot" aria-hidden="true" />
          <span className="router-text">
            <span className="router-label">{shellCopy.router}</span>
            <span className="router-state">{statusText}</span>
          </span>
        </button>
        <div className="side-tools">
          <button type="button" className="tool" onClick={openGuide} title={shellCopy.guide} aria-label={shellCopy.guide}><Icon name="guide" size={16} /></button>
          <button type="button" className="tool" onClick={openLogs} title={shellCopy.logs} aria-label={shellCopy.logs}><Icon name="logs" size={16} /></button>
          <span className="tool-spacer" />
          <button type="button" className="tool" onClick={() => setCollapsed((v) => !v)} title={collapsed ? shellCopy.expand : shellCopy.collapse}
            aria-label={collapsed ? shellCopy.expand : shellCopy.collapse}><Icon name={collapsed ? 'panelOpen' : 'panelClose'} size={16} /></button>
        </div>
      </div>
    </nav>
  );
}
