import { useEffect, useRef, useState } from 'react';
import type { CircuitDoc } from '../model/types';
import { useStore } from '../store/store';

/**
 * The document as it was when edits settled. Canvas gestures replace `s.doc`
 * on every pointer move, so panels that compute over the whole circuit read
 * this instead of the live document: they update once a drag pauses, not at
 * pointer rate.
 */
export function useSettledDoc(delay = 250): CircuitDoc {
  const doc = useStore((s) => s.doc);
  const [settled, setSettled] = useState(doc);
  const id = useRef(doc.id);
  useEffect(() => {
    if (doc === settled) return;
    // another circuit: show it at once instead of the previous one for a moment
    if (doc.id !== id.current) {
      id.current = doc.id;
      setSettled(doc);
      return;
    }
    const t = setTimeout(() => setSettled(doc), delay);
    return () => clearTimeout(t);
  }, [doc, settled, delay]);
  // a different circuit never waits for the debounce
  return doc.id !== settled.id ? doc : settled;
}
