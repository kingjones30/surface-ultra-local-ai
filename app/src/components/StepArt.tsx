/** Original simple illustrations for the three Copilot steps — drawn, not copied. */
export function StepArt({ index }: { index: number }) {
  if (index === 1) return (
    <svg viewBox="0 0 120 84" className="step-svg" role="img" aria-label="Illustration of a model picker list in a chat window">
      <rect x="8" y="6" width="104" height="72" rx="10" className="svg-panel" />
      <rect x="20" y="16" width="80" height="16" rx="5" className="svg-accent-soft" />
      <rect x="26" y="21" width="42" height="6" rx="3" className="svg-line-strong" />
      <rect x="20" y="40" width="80" height="10" rx="5" className="svg-row" /><rect x="26" y="44" width="36" height="4" rx="2" className="svg-line" />
      <rect x="20" y="54" width="80" height="10" rx="5" className="svg-row" /><rect x="26" y="58" width="28" height="4" rx="2" className="svg-line" />
      <path d="M92 24l-5 5-2-2" className="svg-check" />
    </svg>);
  if (index === 2) return (
    <svg viewBox="0 0 120 84" className="step-svg" role="img" aria-label="Illustration of a highlighted local model name">
      <rect x="8" y="6" width="104" height="72" rx="10" className="svg-panel" />
      <rect x="18" y="16" width="84" height="10" rx="5" className="svg-row" /><rect x="24" y="20" width="34" height="4" rx="2" className="svg-line" />
      <rect x="18" y="32" width="84" height="16" rx="6" className="svg-highlight" />
      <rect x="24" y="38" width="52" height="5" rx="2.5" className="svg-line-on" />
      <rect x="18" y="54" width="84" height="10" rx="5" className="svg-row" /><rect x="24" y="58" width="30" height="4" rx="2" className="svg-line" />
      <path d="M52 68l16 8-6-4 4-6z" className="svg-cursor" />
    </svg>);
  return (
    <svg viewBox="0 0 120 84" className="step-svg" role="img" aria-label="Illustration of a chat window">
      <rect x="8" y="6" width="104" height="72" rx="10" className="svg-panel" />
      <circle cx="22" cy="18" r="3" className="svg-dot" /><circle cx="32" cy="18" r="3" className="svg-dot" /><circle cx="42" cy="18" r="3" className="svg-dot" />
      <rect x="20" y="30" width="52" height="14" rx="7" className="svg-bubble" />
      <rect x="48" y="50" width="52" height="14" rx="7" className="svg-accent-soft" />
      <rect x="27" y="35" width="34" height="4" rx="2" className="svg-line" /><rect x="55" y="55" width="34" height="4" rx="2" className="svg-line" />
    </svg>);
}
