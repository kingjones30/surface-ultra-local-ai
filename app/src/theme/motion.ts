import { motionTokens } from './tokens';

/** Quiet, quick motion: things settle into place rather than fly in. Reduced motion turns these off in CSS/JS. */
export const fadeUp = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: 4 },
  transition: { duration: motionTokens.base, ease: motionTokens.easeOut },
};

export const fade = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: motionTokens.fast, ease: motionTokens.easeOut },
};

export const page = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -4 },
  transition: { duration: 0.18, ease: motionTokens.easeOut },
};

export const drawerMotion = {
  initial: { x: '104%' },
  animate: { x: 0 },
  exit: { x: '104%' },
  transition: { type: 'spring' as const, stiffness: 420, damping: 40, mass: 0.9 },
};

export const pop = {
  initial: { scale: 0.97, opacity: 0, y: 4 },
  animate: { scale: 1, opacity: 1, y: 0 },
  exit: { scale: 0.98, opacity: 0 },
  transition: { duration: motionTokens.base, ease: motionTokens.easeOut },
};

/** Staggered entrance for grids of cards. */
export const stagger = (index: number) => ({
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.28, ease: motionTokens.easeOut, delay: Math.min(index, 12) * 0.035 },
});

export const hoverLift = { y: -2 };

export const collapse = {
  initial: { height: 0, opacity: 0 },
  animate: { height: 'auto', opacity: 1 },
  exit: { height: 0, opacity: 0 },
  transition: { duration: 0.22, ease: motionTokens.easeOut },
};
