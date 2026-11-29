import { motion } from 'framer-motion';
import type { Brand } from '../bridge';
import { Aurora } from '../components/Aurora';
import { Button } from '../components/Button';
import { Icon, type IconName } from '../components/Icon';

const FEATURES: { icon: IconName; title: string; text: string }[] = [
  { icon: 'shield', title: 'Private by construction', text: 'Chat runs on your PC. No account, no uploads — nothing leaves the PC while you chat.' },
  { icon: 'gauge', title: 'Fast, measured on this PC', text: 'Code edits at 126.4 tok/s with MiniCPM-V 4.7 fast, measured on this hardware.' },
  { icon: 'chat', title: 'Inside GitHub Copilot', text: 'Your local model appears in the GitHub Copilot app, ready to pick in a new chat.' },
];

export function Welcome({ brand, go, guide }: { brand: Brand; go: () => void; guide: () => void }) {
  return (
    <section className="hero">
      <Aurora />
      <div className="hero-inner">
        <motion.img src="./logo.svg" className="hero-logo" alt={`${brand.productName} logo`}
          initial={{ scale: 0.7, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', damping: 14 }} />
        <motion.h1 initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.1 }}>{brand.productName}</motion.h1>
        <motion.p className="tagline" initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.2 }}>{brand.tagline}</motion.p>
        <motion.p className="hero-sub" initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.28 }}>
          Chat with a fast local model inside GitHub Copilot — on your PC, with a few clicks. No PowerShell, no reading manuals.
        </motion.p>
        <motion.div className="hero-actions" initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.38 }}>
          <Button variant="primary" size="big" onClick={go}>Get started<Icon name="arrow" size={18} /></Button>
          <Button onClick={guide}>Read the Easy guide</Button>
        </motion.div>
        <div className="feature-row">
          {FEATURES.map((f, i) => (
            <motion.article key={f.title} className="card feature" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.48 + i * 0.1 }}>
              <span className="feature-icon"><Icon name={f.icon} size={22} /></span>
              <h3>{f.title}</h3><p>{f.text}</p>
            </motion.article>
          ))}
        </div>
      </div>
    </section>
  );
}
