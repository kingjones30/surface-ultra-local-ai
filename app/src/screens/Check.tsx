import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { invoke, preview } from '../bridge';
import { Button } from '../components/Button';
import { PageFooter, SectionHeader } from '../components/Card';
import { Icon } from '../components/Icon';

export function Check({ go, onChecked }: { go: () => void; onChecked?: () => void }) {
  const [info, setInfo] = useState<any>(null); const [err, setErr] = useState(false);
  useEffect(() => { if (preview) { setErr(true); return; } invoke('system').then((value) => { setInfo(value); onChecked?.(); }).catch(() => setErr(true)); }, [onChecked]);
  const rows: [string, string][] = info ? [
    ['Windows on Arm64', info.arch === 'arm64' || info.osArch === 'arm64' ? 'Yes' : '—'],
    ['Graphics card', info.gpuName ?? '—'], ['NVIDIA driver', info.driver ?? '—'],
    ['Memory', `${info.totalMemGB} GB total · ${info.freeMemGB} GB free`],
    ['Free space for models', info.freeDiskGB === null ? '—' : `${info.freeDiskGB} GB on the models drive`],
  ] : [['Windows on Arm64', '—'], ['Graphics card', '—'], ['NVIDIA driver', '—'], ['Memory', '—'], ['Free space for models', '—']];
  return (
    <section>
      <SectionHeader title="Check this PC" desc="Real values from your PC. Anything we cannot read shows “—”." />
      <div className="list">{rows.map(([k, v], i) => (
        <motion.div key={k} className="checkrow" initial={{ opacity: 0, x: -18 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.09 }}>
          <span className={v === '—' ? 'dot unknown' : 'dot ok'}>{v === '—' ? '?' : <Icon name="checkmark" size={16} strokeWidth={2.5} />}</span>
          <div><b>{k}</b><small>{err && !info ? 'Unavailable in preview' : v}</small></div>
        </motion.div>))}
      </div>
      <PageFooter><Button variant="primary" onClick={go}>Continue<Icon name="arrow" size={17} /></Button></PageFooter>
    </section>
  );
}
