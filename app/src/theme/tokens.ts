/** JS mirror of the colour tokens in tokens.css. Decorative only. */
export const palette = {
  navy: '#070914',
  navyElevated: '#12182e',
  primary: '#6E4BFF',
  primaryStrong: '#5434E0',
  secondary: '#22E0FF',
  accent: '#FF4FA3',
  success: '#3EE6A4',
  warn: '#FFC14D',
  danger: '#FF5D7A',
  text: '#F4F7FF',
  textMuted: '#B7C0DC',
  lightText: '#14182C',
  lightMuted: '#3E4768',
  lightSuccess: '#06784A',
  lightWarn: '#8A5800',
  lightDanger: '#B42318',
  lightLink: '#086E86',
} as const;

export const gradients = {
  primary: 'linear-gradient(115deg, #6E4BFF 0%, #7A5CFF 38%, #22E0FF 72%, #FF4FA3 100%)',
  auroraDark: 'radial-gradient(900px 520px at 88% -10%, rgba(34,224,255,.22), transparent 58%)',
  auroraLight: 'radial-gradient(900px 520px at 88% -10%, rgba(34,160,220,.16), transparent 58%)',
} as const;

/** Per-family card bands. Colours are decorative and follow the recipe family only. */
export const familyGradients: Record<string, [string, string]> = {
  'qwen3.8-27b': ['#6E4BFF', '#22E0FF'],
  'nemotron-3.5-lightning': ['#14C8B0', '#6E4BFF'],
  'muse-glimmer-30b': ['#FF4FA3', '#6E4BFF'],
  'inkling-2-mini': ['#FFB020', '#FF4FA3'],
  'minicpm-v-4.7': ['#22E0FF', '#3EE6A4'],
};

export const motionTokens = {
  fast: 0.14,
  base: 0.24,
  slow: 0.42,
  easeOut: [0.16, 1, 0.3, 1] as [number, number, number, number],
};
