import { guideCopy } from '../copy/guide';

export function Guide() {
  return (
    <div className="guide">
      <h4>{guideCopy.short}</h4>
      <ol>
        {guideCopy.steps.map(([title, body]) => <li key={title}><b>{title}</b> — {body}</li>)}
      </ol>
      <h4>{guideCopy.questions}</h4>
      {guideCopy.q.map(([q, a]) => <p key={q}><b>{q}</b> {a}</p>)}
      <h4>{guideCopy.wrong}</h4>
      {guideCopy.fixes.map(([q, a]) => <p key={q}><b>{q}</b> {a}</p>)}
    </div>
  );
}
