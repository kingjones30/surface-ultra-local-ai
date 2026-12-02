/** JS mirror of the colour tokens in tokens.css. Decorative only. */
export const palette = {
  navy: '#0b0c0f',
  navyElevated: '#141519',
  primary: '#7D6EF7',
  primaryStrong: '#6D5EF0',
  secondary: '#5EA8F6',
  accent: '#D77AB8',
  success: '#3CCF8E',
  warn: '#F2B84B',
  danger: '#F0616D',
  text: '#ECEEF2',
  textMuted: '#9095A3',
  lightText: '#121318',
  lightMuted: '#5D616E',
  lightSuccess: '#0F8A57',
  lightWarn: '#9A6200',
  lightDanger: '#C4323F',
  lightLink: '#4F3FD6',
} as const;

export const gradients = {
  primary: 'linear-gradient(180deg, #8A7CF8, #7465F2)',
  auroraDark: 'radial-gradient(1200px 520px at 70% -260px, rgba(125,110,247,.10), transparent 70%)',
  auroraLight: 'radial-gradient(1200px 520px at 70% -260px, rgba(99,82,232,.07), transparent 70%)',
} as const;

/**
 * Per-family identity colours for the small model tiles. Muted, close in lightness, so a grid of cards reads as one
 * calm surface; the colour only tells families apart. Decorative, derived from the recipe family only.
 */
export const familyGradients: Record<string, [string, string]> = {
  'qwen3.8-27b': ['#6F64E8', '#4F7BE0'],
  'qwen3.6-35b-a3b': ['#6A6FE6', '#4A86D8'],
  'nemotron-3.5-lightning': ['#3E9C7E', '#3D7F9C'],
  'muse-glimmer-30b': ['#B0679C', '#7A5FC4'],
  'inkling-2-mini': ['#C08A4A', '#B0645E'],
  'minicpm-v-4.7': ['#3F92B0', '#3D9C86'],
  'gemma-4': ['#4C7FD6', '#6C66DA'],
  'ornith-1.5': ['#8A63D2', '#5E6BD8'],
  'glm-4.7-flash': ['#4A8FA8', '#5868C9'],
};

export const motionTokens = {
  fast: 0.12,
  base: 0.2,
  slow: 0.36,
  easeOut: [0.16, 1, 0.3, 1] as [number, number, number, number],
};
