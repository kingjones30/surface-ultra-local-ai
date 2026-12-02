import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Spinner } from './Icon';

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'normal' | 'big';
  loading?: boolean;
  children: ReactNode;
}

export function Button({ variant = 'secondary', size = 'normal', loading, children, className, disabled, type = 'button', ...rest }: Props) {
  const sizeClass = size === 'big' ? ' big' : size === 'sm' ? ' sm' : '';
  return (
    <button
      type={type}
      className={`${variant}${sizeClass} ${className ?? ''}`}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading && <Spinner size={15} />}{children}
    </button>
  );
}
