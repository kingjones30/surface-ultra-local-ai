import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { invoke, preview } from '../../bridge';
import { checkCopy } from '../../copy/check';
import { Button } from '../../components/Button';
import { PageFooter, SectionHeader, Stat } from '../../components/Card';
import { Icon } from '../../components/Icon';
import { Skeleton } from '../../components/Feedback';
import { fadeUp } from '../../theme/motion';

export function Check({ go, onChecked }: { go: () => void; onChecked?: () => void }) {
  const [info, setInfo] = useState<any>(null);
  const [err, setErr] = useState(false);
  useEffect(() => { if (preview) { setErr(true); return; } invoke('system').then((value) => { setInfo(value); onChecked?.(); }).catch(() => setErr(true)); }, [onChecked]);
  const rows: [string, string][] = info ? [
    [checkCopy.arm, info.arch === 'arm64' || info.osArch === 'arm64' ? checkCopy.yes : checkCopy.unknown],
    [checkCopy.gpu, info.gpuName ?? checkCopy.unknown],
    [checkCopy.driver, info.driver ?? checkCopy.unknown],
    [checkCopy.memory, checkCopy.memoryValue(info.totalMemGB, info.freeMemGB)],
    [checkCopy.disk, info.freeDiskGB === null ? checkCopy.unknown : checkCopy.diskValue(info.freeDiskGB)],
  ] : [
    [checkCopy.arm, checkCopy.unknown],
    [checkCopy.gpu, checkCopy.unknown],
    [checkCopy.driver, checkCopy.unknown],
    [checkCopy.memory, checkCopy.unknown],
    [checkCopy.disk, checkCopy.unknown],
  ];
  const loading = !info && !err;
  return (
    <section>
      <SectionHeader eyebrow={checkCopy.eyebrow} title={checkCopy.title} desc={checkCopy.desc} />
      <div className="grid">
        {rows.map(([label, value], i) => (
          <motion.div key={label} initial={fadeUp.initial} animate={fadeUp.animate} transition={{ ...fadeUp.transition, delay: i * 0.06 }}>
            {loading ? <div className="stat"><Skeleton height={12} width="40%" /><Skeleton height={28} width="70%" /></div> : (
              <Stat label={label} value={err && !info ? checkCopy.unavailable : value} hint={value === checkCopy.unknown ? undefined : undefined} />
            )}
          </motion.div>
        ))}
      </div>
      <div className="list">{rows.map(([k, v], i) => (
        <motion.div key={k} className="checkrow" initial={fadeUp.initial} animate={fadeUp.animate} transition={{ ...fadeUp.transition, delay: i * 0.05 }}>
          <span className={v === checkCopy.unknown ? 'dot unknown' : 'dot ok'}>{v === checkCopy.unknown ? '?' : <Icon name="checkmark" size={16} strokeWidth={2.5} />}</span>
          <div><b>{k}</b><small>{loading ? <Skeleton width={120} /> : err && !info ? checkCopy.unavailable : v}</small></div>
        </motion.div>))}
      </div>
      <PageFooter><Button variant="primary" onClick={go}>{checkCopy.continue}<Icon name="arrow" size={17} /></Button></PageFooter>
    </section>
  );
}
