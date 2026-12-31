import { Chip } from '../../components/Card';
import { Switch } from '../../components/Controls';
import { copilotCenterCopy as copy } from './copy';
import type { AutoStatus } from '../../../electron/features/copilot/auto';

const css = `
.cc-auto-head{display:flex;align-items:center;gap:12px}
.cc-auto-head h3{margin:0;flex:1}
.cc-choices{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:8px}
.cc-choices .fine{display:block}
`;

/** The switch for the Auto model, and its latest choices with their reasons. */
export function AutoCard({ auto, on, disabled, onChange }: { auto: AutoStatus; on: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return (
    <article className="card wide cc-block">
      <style>{css}</style>
      <div className="cc-auto-head">
        <h3>{copy.auto}</h3>
        {on && auto.running && <Chip tone="ok">{copy.autoReady}</Chip>}
        <Switch checked={on} label={copy.autoSwitch} disabled={disabled} onChange={onChange} />
      </div>
      <p>{copy.autoLead}</p>
      {on && !auto.running && <p className="warn">{copy.autoStopped}</p>}
      {on && auto.running && auto.decisions.length === 0 && <p className="fine muted">{copy.autoNone}</p>}
      {on && auto.decisions.length > 0 && (
        <>
          <strong>{copy.autoLast}</strong>
          <ul className="cc-choices">
            {auto.decisions.map((row, i) => (
              <li key={`${row.at}-${i}`}>
                {row.model}{row.loads && <> <Chip>{copy.autoLoads}</Chip></>}
                <span className="fine muted">{new Date(row.at).toLocaleTimeString()} · {row.reason}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </article>
  );
}
