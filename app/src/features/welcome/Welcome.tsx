import { motion } from 'framer-motion';
import type { Brand } from '../../bridge';
import { welcomeCopy } from '../../copy/welcome';
import { Aurora } from '../../components/Aurora';
import { Button } from '../../components/Button';
import { Icon, type IconName } from '../../components/Icon';
import { fadeUp } from '../../theme/motion';

export function Welcome({ brand, go, guide }: { brand: Brand; go: () => void; guide: () => void }) {
  return (
    <section className="hero">
      <Aurora />
      <div className="hero-inner">
        <motion.img src="./logo.svg" className="hero-logo" alt={`${brand.productName} logo`}
          initial={{ scale: 0.7, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', damping: 14 }} />
        <motion.h1 initial={fadeUp.initial} animate={fadeUp.animate} transition={{ ...fadeUp.transition, delay: 0.08 }}>{brand.productName}</motion.h1>
        <motion.p className="tagline" initial={fadeUp.initial} animate={fadeUp.animate} transition={{ ...fadeUp.transition, delay: 0.16 }}>{brand.tagline}</motion.p>
        <motion.p className="hero-sub" initial={fadeUp.initial} animate={fadeUp.animate} transition={{ ...fadeUp.transition, delay: 0.22 }}>
          {welcomeCopy.intro}
        </motion.p>
        <motion.div className="hero-actions" initial={fadeUp.initial} animate={fadeUp.animate} transition={{ ...fadeUp.transition, delay: 0.3 }}>
          <Button variant="primary" size="big" onClick={go}>{welcomeCopy.getStarted}<Icon name="arrow" size={18} /></Button>
          <Button onClick={guide}>{welcomeCopy.guide}</Button>
        </motion.div>
        <div className="feature-row">
          {welcomeCopy.features.map((feature, i) => (
            <motion.article key={feature.title} className="card feature" initial={fadeUp.initial} animate={fadeUp.animate} transition={{ ...fadeUp.transition, delay: 0.4 + i * 0.08 }}>
              <span className="feature-icon"><Icon name={feature.icon as IconName} size={22} /></span>
              <h3>{feature.title}</h3><p>{feature.text}</p>
            </motion.article>
          ))}
        </div>
      </div>
    </section>
  );
}
