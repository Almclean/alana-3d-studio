import { useEffect, useId, useRef } from 'react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDialog({ open, title, message, confirmLabel, onCancel, onConfirm }: ConfirmDialogProps) {
  const titleId = useId();
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="dialog-narrow"
      aria-labelledby={titleId}
      onClose={() => {
        const rv = ref.current?.returnValue;
        if (ref.current) ref.current.returnValue = '';
        if (rv === 'confirm') onConfirm();
        else onCancel();
      }}
    >
      <h1 id={titleId}>{title}</h1>
      <p className="field-hint" style={{ fontSize: '0.96rem', color: 'var(--ink)' }}>{message}</p>
      <form method="dialog" className="dialog-actions">
        <button type="submit" value="cancel" className="btn btn-soft" autoFocus>Cancel</button>
        <button type="submit" value="confirm" className="btn btn-danger">{confirmLabel}</button>
      </form>
    </dialog>
  );
}
