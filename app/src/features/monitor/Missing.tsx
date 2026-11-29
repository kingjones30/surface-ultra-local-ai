import type { ReactNode } from 'react';
import { Tooltip } from '../../components/Feedback';

export function Missing({ reason, children }: { reason: string; children?: ReactNode }) {
  return (
    <Tooltip text={reason}>
      <span className="mon-missing" tabIndex={0}>{children ?? '—'}</span>
    </Tooltip>
  );
}
