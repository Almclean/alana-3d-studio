import { useEffect, type RefObject } from 'react';

/**
 * Progressive-enhancement light-dismiss fallback for browsers without <dialog closedby="any">
 * (e.g. Safari/iPadOS), per Modern Web Guidance.
 * Requires both pointerdown and pointerup outside the dialog rect so drag-selection never dismisses.
 */
export function useDialogLightDismiss(ref: RefObject<HTMLDialogElement | null>, enabled = true): void {
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !enabled) return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    let pressedOutside = false;
    const onDown = (e: PointerEvent) => { pressedOutside = outside(e); };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e) && dialog.open) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, [ref, enabled]);
}
