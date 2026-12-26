import { useEffect, useRef, useState } from 'react';
import { Tablet, X } from 'lucide-react';
import { api } from '../lib/api';
import { useDialogLightDismiss } from '../lib/dialogUtils';

interface IpadQrDialogProps {
  open: boolean;
  onClose: () => void;
}

export function IpadQrDialog({ open, onClose }: IpadQrDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [info, setInfo] = useState<{ primaryUrl: string; qrDataUrl: string } | null>(null);
  useDialogLightDismiss(ref, open);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      void api.getNetworkInfo().then(setInfo).catch(() => setInfo(null));
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const handleClose = () => {
    if (ref.current) ref.current.returnValue = '';
    onClose();
  };

  return (
    <dialog
      ref={ref}
      id="ipad-qr-dialog"
      className="dialog-narrow"
      aria-labelledby="ipad-qr-title"
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={handleClose}
    >
      <div className="dialog-head">
        <div className="card-title-row">
          <Tablet size={22} color="var(--teal)" aria-hidden="true" />
          <h1 id="ipad-qr-title">Open on iPad</h1>
        </div>
        <button type="button" className="btn btn-soft btn-icon" aria-label="Close QR dialog" onClick={handleClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="qr-frame">
        {info?.qrDataUrl ? (
          <>
            <img src={info.qrDataUrl} alt={`QR code for ${info.primaryUrl}`} />
            <code className="mono" style={{ fontSize: '0.92rem', fontWeight: 700 }}>{info.primaryUrl}</code>
          </>
        ) : (
          <p className="field-hint">Generating home Wi-Fi QR code…</p>
        )}
      </div>

      <ol className="step-list">
        <li>Make sure Alana's iPad is on the same home Wi-Fi as this computer.</li>
        <li>Point the iPad Camera at the QR code above and tap the Safari link.</li>
        <li>Tap <strong>Share → Add to Home Screen</strong> so it launches like a real app!</li>
      </ol>

      <div className="dialog-actions">
        <button type="button" className="btn btn-teal" autoFocus onClick={handleClose}>Done</button>
      </div>
    </dialog>
  );
}
