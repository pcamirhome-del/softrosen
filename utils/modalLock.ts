import { useEffect, useId } from 'react';

const openModals = new Set<string>();

const syncBodyClass = () => {
  if (typeof document === 'undefined') return;
  if (openModals.size > 0) {
    document.body.classList.add('modal-open');
  } else {
    document.body.classList.remove('modal-open');
  }
};

export const useModalBodyLock = (isOpen: boolean): void => {
  const id = useId();
  useEffect(() => {
    if (isOpen) {
      openModals.add(id);
      syncBodyClass();
      return () => {
        openModals.delete(id);
        syncBodyClass();
      };
    }
    openModals.delete(id);
    syncBodyClass();
  }, [id, isOpen]);
};
