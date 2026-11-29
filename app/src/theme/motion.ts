import { motionTokens } from './tokens';

export const fadeUp = {
  initial: { opacity: 0, y: 14 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: 8 },
  transition: { duration: motionTokens.base, ease: motionTokens.easeOut },
};

export const fade = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: motionTokens.fast, ease: motionTokens.easeOut },
};

export const page = {
  initial: { opacity: 0, x: 18 },
  animate: { opacity: 1, x: 0 },
  exit: { opacity: 0, x: -18 },
  transition: { duration: motionTokens.base, ease: motionTokens.easeOut },
};

export const drawerMotion = {
  initial: { x: 440, opacity: 0.6 },
  animate: { x: 0, opacity: 1 },
  exit: { x: 440, opacity: 0 },
  transition: { type: 'spring' as const, stiffness: 320, damping: 32, mass: 0.9 },
};

export const pop = {
  initial: { scale: 0.92, opacity: 0 },
  animate: { scale: 1, opacity: 1 },
  exit: { scale: 0.96, opacity: 0 },
  transition: { duration: motionTokens.base, ease: motionTokens.easeOut },
};

export const hoverLift = { y: -4 };
