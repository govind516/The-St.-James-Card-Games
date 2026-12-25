import { useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

/**
 * Brief, understated shuffle veil played when the server starts a new hand or
 * round. Purely decorative and pointer-transparent so it never delays action.
 */
export default function ShuffleVeil({ trigger }: { trigger: string | null }) {
  const reduceMotion = useReducedMotion();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!trigger) {
      setVisible(false);
      return;
    }
    if (reduceMotion) {
      setVisible(false);
      return;
    }
    setVisible(true);
    const t = setTimeout(() => setVisible(false), 640);
    return () => clearTimeout(t);
  }, [trigger, reduceMotion]);

  return (
    <AnimatePresence>
      {visible ? (
        <motion.div
          className="shuffle-veil"
          data-testid="shuffle-veil"
          aria-hidden="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 0.72, 0.45, 0.72, 0] }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.62, times: [0, 0.15, 0.45, 0.75, 1] }}
        >
          <span className="shuffle-veil__fan">
            <i />
            <i />
            <i />
          </span>
          <span className="shuffle-veil__label">Shuffling the cards</span>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
