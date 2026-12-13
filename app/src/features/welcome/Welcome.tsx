import { useState, type ComponentProps } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { Brand } from '../../bridge';
import { welcomeCopy as copy } from '../../copy/welcome';
import { Button } from '../../components/Button';
import { Icon, type IconName } from '../../components/Icon';
import { SETUP_STEPS } from '../../components/Stepper';
import type { Page } from '../../types';
import { stagger } from '../../theme/motion';
import { LocalSetup } from './LocalSetup';

type Path = 'copilot' | 'local' | 'guided' | 'manual' | 'existing';
const PATHS: { id: Path; icon: IconName }[] = [
  { id: 'copilot', icon: 'bot' },
  { id: 'local', icon: 'lock' },
  { id: 'guided', icon: 'list' },
  { id: 'manual', icon: 'terminal' },
  { id: 'existing', icon: 'library' },
];
const PATH_IDS = new Set<string>(PATHS.map((p) => p.id));

function readPath(): Path | null {
  try { const v = localStorage.getItem('su.setup.path'); return v && PATH_IDS.has(v) ? v as Path : null; } catch { return null; }
}
function savePath(p: Path | null) {
  try { if (p) localStorage.setItem('su.setup.path', p); else localStorage.removeItem('su.setup.path'); } catch { /* convenience only */ }
}

function CopyLine({ cmd }: { cmd: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyIt = async () => {
    try { await navigator.clipboard.writeText(cmd); setState('copied'); }
    catch { setState('failed'); }
    window.setTimeout(() => setState('idle'), 1800);
  };
  return (
    <div className="cmd">
      <code>{cmd}</code>
      <button type="button" className="cmd-copy" onClick={copyIt} aria-label={`${copy.manualPath.copy}: ${cmd}`}>
        <Icon name={state === 'copied' ? 'checkmark' : 'copy'} size={14} />
        <span>{state === 'copied' ? copy.manualPath.copied : state === 'failed' ? copy.manualPath.copyFailed : copy.manualPath.copy}</span>
      </button>
    </div>
  );
}

/** What the local-model path needs from the shell; without it (tests, preview) that path says it needs the app. */
export type LocalSetupProps = Omit<ComponentProps<typeof LocalSetup>, 'go'>;

export function Welcome({ brand, go, guide, done, local }: { brand: Brand; go: (p: Page) => void; guide: () => void; done: Record<Page, boolean>; local?: LocalSetupProps }) {
  const [path, setPath] = useState<Path | null>(readPath);
  const [view, setView] = useState<'choose' | 'path'>(readPath() ? 'path' : 'choose');
  const pick = (p: Path) => { setPath(p); savePath(p); };
  const doneCount = SETUP_STEPS.filter((s) => done[s.id]).length;
  const nextStep = SETUP_STEPS.find((s) => !done[s.id]);

  return (
    <section className="wizard">
      <header className="wizard-head">
        <img src="./logo.svg" alt={`${brand.productName} logo`} className="wizard-logo" />
        <div>
          <p className="eyebrow">{copy.eyebrow}</p>
          <h1>{copy.title}</h1>
          <p className="page-desc">{copy.intro}</p>
        </div>
      </header>

      <div className="wizard-status" aria-label={copy.status}>
        {SETUP_STEPS.map((s) => (
          <span key={s.id} className={`status-chip${done[s.id] ? ' ok' : ''}`}>
            <Icon name={done[s.id] ? 'circleCheck' : 'circle'} size={14} />{copy.statusItems[s.id as keyof typeof copy.statusItems]}
          </span>
        ))}
        <span className="status-count">{doneCount}/{SETUP_STEPS.length}</span>
      </div>

      <AnimatePresence mode="wait">
        {view === 'choose' && (
          <motion.div key="choose" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.2 }}>
            <h2 className="wizard-q">{copy.choose}</h2>
            <div className="option-grid" role="radiogroup" aria-label={copy.choose}>
              {PATHS.map((p, i) => {
                const o = copy.options[p.id];
                const on = path === p.id;
                return (
                  <motion.button key={p.id} type="button" role="radio" aria-checked={on} className={`option${on ? ' on' : ''}`} onClick={() => pick(p.id)}
                    onDoubleClick={() => { pick(p.id); setView('path'); }} {...stagger(i)} whileHover={{ y: -2 }}>
                    <span className="option-icon"><Icon name={p.icon} size={20} /></span>
                    <span className="option-radio" aria-hidden="true">{on && <motion.span layoutId="option-dot" className="option-dot" />}</span>
                    <span className="option-title">{o.title}{p.id === 'copilot' && <span className="badge-soft">{copy.recommended}</span>}{p.id === 'local' && <span className="badge-soft">{copy.noSignIn}</span>}</span>
                    <span className="option-body">{o.body}</span>
                    <span className="option-meta">{o.meta.map((m) => <span key={m}>{m}</span>)}</span>
                  </motion.button>
                );
              })}
            </div>
            <div className="wizard-foot">
              <button type="button" className="link-btn" onClick={() => go('home')}>{copy.explore}</button>
              <span className="grow" />
              <Button variant="ghost" onClick={guide}><Icon name="guide" size={15} />{copy.guide}</Button>
              <Button variant="primary" disabled={!path} onClick={() => setView('path')}>{copy.continue}<Icon name="arrow" size={15} /></Button>
            </div>
          </motion.div>
        )}

        {view === 'path' && path && (
          <motion.div key={`path-${path}`} className="wizard-path" initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -8 }} transition={{ duration: 0.22 }}>
            <button type="button" className="link-btn back" onClick={() => setView('choose')}><Icon name="back" size={14} />{copy.back}</button>

            {path === 'copilot' && (
              <div className="path-card">
                <div className="path-title"><span className="option-icon"><Icon name="bot" size={20} /></span><h2>{copy.copilotPath.title}</h2></div>
                <p className="page-desc">{copy.copilotPath.lead}</p>
                <div className="two-col">
                  <div className="fact-list">
                    <h4>{copy.copilotPath.can}</h4>
                    <ul>{copy.copilotPath.canItems.map((t) => <li key={t}><Icon name="checkmark" size={14} className="ok-icon" />{t}</li>)}</ul>
                  </div>
                  <div className="fact-list">
                    <h4>{copy.copilotPath.cannot}</h4>
                    <ul>{copy.copilotPath.cannotItems.map((t) => <li key={t}><Icon name="lock" size={14} />{t}</li>)}</ul>
                  </div>
                </div>
                <h4>{copy.copilotPath.needs}</h4>
                <ul className="needs">
                  <li className={done.essentials ? 'ok' : ''}><Icon name={done.essentials ? 'circleCheck' : 'circle'} size={15} />{done.essentials ? copy.copilotPath.needCli : copy.copilotPath.needCliMissing}</li>
                  <li className={done.engine ? 'ok' : ''}><Icon name={done.engine ? 'circleCheck' : 'circle'} size={15} />{done.engine ? copy.copilotPath.needEngine : copy.copilotPath.needEngineMissing}</li>
                </ul>
                <div className="wizard-foot">
                  {!done.essentials && <Button onClick={() => go('essentials')}>{copy.copilotPath.installFirst}</Button>}
                  {!done.engine && <Button onClick={() => go('engine')}>{copy.copilotPath.engineFirst}</Button>}
                  <span className="grow" />
                  <Button variant="primary" onClick={() => go('build')}><Icon name="wand" size={15} />{copy.copilotPath.start}</Button>
                </div>
              </div>
            )}

            {path === 'local' && (
              <div className="path-card">
                <div className="path-title"><span className="option-icon"><Icon name="lock" size={20} /></span><h2>{copy.localPath.title}</h2></div>
                {local ? <LocalSetup {...local} go={go} /> : <p className="page-desc">{copy.localPath.preview}</p>}
              </div>
            )}

            {path === 'guided' && (
              <div className="path-card">
                <div className="path-title"><span className="option-icon"><Icon name="list" size={20} /></span><h2>{copy.guidedPath.title}</h2></div>
                <p className="page-desc">{copy.guidedPath.lead}</p>
                <ol className="vsteps">
                  {SETUP_STEPS.map((s, i) => {
                    const isDone = done[s.id];
                    const isNext = nextStep?.id === s.id;
                    return (
                      <motion.li key={s.id} className={`vstep${isDone ? ' done' : ''}${isNext ? ' next' : ''}`} {...stagger(i)}>
                        <span className="vstep-mark">{isDone ? <Icon name="checkmark" size={13} strokeWidth={2.75} /> : i + 1}</span>
                        <div className="vstep-body">
                          <span className="vstep-title">{s.label}{isNext && <span className="badge-soft">{copy.guidedPath.next}</span>}</span>
                          <span className="vstep-text">{copy.guidedPath.steps[s.id as keyof typeof copy.guidedPath.steps]}</span>
                        </div>
                        <Button size="sm" variant={isNext ? 'primary' : 'ghost'} onClick={() => go(s.id)}>{isDone ? copy.guidedPath.redo : copy.guidedPath.open}<Icon name="chevron" size={14} /></Button>
                      </motion.li>
                    );
                  })}
                </ol>
                {!nextStep && <div className="notice-ok"><Icon name="circleCheck" size={16} />{copy.guidedPath.allDone}<span className="grow" /><Button size="sm" onClick={() => go('home')}>{copy.guidedPath.openCopilot}</Button></div>}
              </div>
            )}

            {path === 'manual' && (
              <div className="path-card">
                <div className="path-title"><span className="option-icon"><Icon name="terminal" size={20} /></span><h2>{copy.manualPath.title}</h2></div>
                <p className="page-desc">{copy.manualPath.lead}</p>
                <ol className="cmd-steps">
                  {copy.manualPath.steps.map((s, i) => (
                    <motion.li key={s.cmd} {...stagger(i)}>
                      <span className="vstep-mark">{i + 1}</span>
                      <div className="cmd-body"><span className="vstep-title">{s.title}</span><CopyLine cmd={s.cmd} /><span className="vstep-text">{s.note}</span></div>
                    </motion.li>
                  ))}
                </ol>
              </div>
            )}

            {path === 'existing' && (
              <div className="path-card">
                <div className="path-title"><span className="option-icon"><Icon name="library" size={20} /></span><h2>{copy.existingPath.title}</h2></div>
                <p className="page-desc">{copy.existingPath.lead}</p>
                <p className="muted">{copy.existingPath.then}</p>
                <div className="wizard-foot">
                  <span className="grow" />
                  <Button onClick={() => go('copilot')}><Icon name="copilot" size={15} />{copy.existingPath.connect}</Button>
                  <Button variant="primary" onClick={() => go('library')}><Icon name="library" size={15} />{copy.existingPath.open}</Button>
                </div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
