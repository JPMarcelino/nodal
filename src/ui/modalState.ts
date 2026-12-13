import { useEffect } from 'react';

/** How many modal overlays are open that are not the store's `dialog` (local confirms, asks, import dialogs…). */
let openModals = 0;

export const hasOpenModal = () => openModals > 0;

/** Registers a modal as open while `active` (default: while mounted), so app-level shortcuts stay out of its way. */
export function useModalOpen(active = true) {
  useEffect(() => {
    if (!active) return;
    openModals++;
    return () => {
      openModals--;
    };
  }, [active]);
}
