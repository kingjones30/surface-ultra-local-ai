import { Fragment } from 'react';
import { motion } from 'framer-motion';
import { Icon } from './Icon';
import { navCopy } from '../copy/nav';
import { shellCopy } from '../copy/shell';
import type { Page } from '../types';

export const SETUP_STEPS: { id: Page; label: string }[] = [
  { id: 'check', label: navCopy.check },
  { id: 'essentials', label: navCopy.essentials },
  { id: 'engine', label: navCopy.engine },
  { id: 'models', label: navCopy.models },
  { id: 'copilot', label: navCopy.copilot },
];

export function isSetupPage(page: Page): boolean { return SETUP_STEPS.some((s) => s.id === page); }

/** Steps show real state only; position alone never marks a step done. */
export function Stepper({ current, go, done }: { current: Page; go: (p: Page) => void; done: Record<Page, boolean> }) {
  const idx = SETUP_STEPS.findIndex((s) => s.id === current);
  if (idx < 0) return null;
  return (
    <ol className="stepper" aria-label={shellCopy.setup}>
      {SETUP_STEPS.map((s, i) => {
        const isDone = done[s.id] === true;
        const state = isDone ? 'done' : i === idx ? 'current' : 'next';
        const prevDone = i > 0 && done[SETUP_STEPS[i - 1].id] === true;
        return (
          <Fragment key={s.id}>
            {i > 0 && <li className="step-line" aria-hidden="true"><motion.span className="step-line-fill"
              initial={false} animate={{ scaleX: prevDone || isDone ? 1 : 0 }} transition={{ duration: 0.45, ease: 'easeOut' }} /></li>}
            <li className={`step ${state}`}>
              <button type="button" className="step-btn" onClick={() => go(s.id)}
                aria-current={state === 'current' ? 'step' : undefined} aria-label={`${s.label}${state === 'done' ? ' (done)' : state === 'current' ? ' (current)' : ''}`}>
                <span className="step-dot">{state === 'done' ? <Icon name="checkmark" size={14} strokeWidth={2.5} /> : <span className="step-num">{i + 1}</span>}</span>
                <span className="step-label">{s.label}</span>
              </button>
            </li>
          </Fragment>
        );
      })}
    </ol>
  );
}
