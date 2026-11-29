import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Spinner } from './Icon';

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'normal' | 'big';
  loading?: boolean;
  children: ReactNode;
}

export function Button({ variant = 'secondary', size = 'normal', loading, children, className, disabled, ...rest }: Props) {
  return (
    <button
      className={`${variant}${size === 'big' ? ' big' : ''} ${className ?? ''}`}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading && <Spinner size={16} />}{children}
    </button>
  );
}
