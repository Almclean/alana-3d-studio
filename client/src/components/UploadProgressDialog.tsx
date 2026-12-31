import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  RefreshCw,
  Send,
  WifiOff,
  X,
} from 'lucide-react';
import { useDialogLightDismiss } from '../lib/dialogUtils';
import type { UploadSessionView } from '../lib/usePrinterUpload';

interface UploadProgressDialogProps {
  session: UploadSessionView | null;
  onClose: () => void;
  onCancel: () => void;
  onRetry: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function getPhaseHeading(session: UploadSessionView): string {
  switch (session.phase) {
    case 'slicing':
      return 'Slicing Model';
    case 'uploading':
      return session.attempt > 1
        ? `Uploading (${session.attempt}/${session.maxAttempts})`
        : 'Uploading to Printer';
    case 'waiting':
      return 'Waiting for Printer';
    case 'retrying':
      return `Retrying (${session.attempt}/${session.maxAttempts})`;
    case 'done':
      if (session.alreadyPrinting) return 'Already Printing!';
      return session.startPrint ? 'Print Started!' : 'Upload Complete!';
    case 'cancelled':
      return 'Upload Cancelled';
    case 'failed':
      return 'Upload Failed';
  }
}

function getPhaseBadge(session: UploadSessionView): { label: string; tone: 'info' | 'warn' | 'ok' | 'err' } {
  switch (session.phase) {
    case 'slicing':
      return { label: 'Slicing', tone: 'info' };
    case 'uploading':
      return { label: 'Uploading', tone: 'info' };
    case 'waiting':
      return { label: 'Waiting for printer', tone: 'info' };
    case 'retrying':
      return { label: `Retrying (${session.attempt}/${session.maxAttempts})`, tone: 'warn' };
    case 'done':
      return { label: 'Done', tone: 'ok' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'warn' };
    case 'failed':
      return { label: 'Failed', tone: 'err' };
  }
}

export function UploadProgressDialog({
  session,
  onClose,
  onCancel,
  onRetry,
}: UploadProgressDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [copiedError, setCopiedError] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const open = Boolean(session?.open);
  const canLightDismiss = Boolean(session && !session.active);
  useDialogLightDismiss(ref, open && canLightDismiss);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setCopiedError(false);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Tick smoothly every 250ms while waiting on a retry backoff countdown.
  useEffect(() => {
    if (!open || session?.phase !== 'retrying' || !session.nextRetryAt) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [open, session?.phase, session?.nextRetryAt]);

  if (!session) return null;

  const badge = getPhaseBadge(session);
  const heading = getPhaseHeading(session);
  const isTerminal = !session.active;
  const canCancelActive =
    session.phase === 'slicing' ||
    session.phase === 'uploading' ||
    session.phase === 'retrying';

  const countdownSec =
    session.phase === 'retrying' && session.nextRetryAt
      ? Math.max(0, Math.ceil((session.nextRetryAt - nowMs) / 1000))
      : null;

  const handleCopyError = () => {
    if (!session.error) return;
    void navigator.clipboard?.writeText(session.error).then(() => {
      setCopiedError(true);
      window.setTimeout(() => setCopiedError(false), 1800);
    }).catch(() => {});
  };

  const progressClass =
    session.phase === 'done'
      ? 'studio-progress progress-done'
      : session.phase === 'retrying'
        ? 'studio-progress progress-warn'
        : session.phase === 'failed'
          ? 'studio-progress progress-err'
          : 'studio-progress';

  return (
    <dialog
      ref={ref}
      id="upload-progress-dialog"
      className="dialog-narrow upload-progress-dialog"
      aria-labelledby="upload-progress-title"
      aria-describedby="upload-progress-detail"
      {...(canLightDismiss ? ({ closedby: 'any' } as Record<string, string>) : {})}
      onCancel={(e) => {
        // Keep Escape clean: dismisses cleanly (hiding if active, closing if terminal) without breaking state.
        e.preventDefault();
        onClose();
      }}
      onClose={() => {
        if (ref.current) ref.current.returnValue = '';
        if (open) onClose();
      }}
    >
      <div className="dialog-head">
        <div className="card-title-row">
          {session.phase === 'done' ? (
            <CheckCircle2 size={22} color="var(--mint)" aria-hidden="true" />
          ) : session.phase === 'failed' ? (
            <AlertTriangle size={22} color="var(--danger)" aria-hidden="true" />
          ) : session.phase === 'retrying' ? (
            <RefreshCw size={20} color="var(--amber)" className="thinking-spin" aria-hidden="true" />
          ) : session.phase === 'cancelled' ? (
            <AlertTriangle size={20} color="var(--amber)" aria-hidden="true" />
          ) : session.phase === 'uploading' ? (
            <Send size={20} color="var(--teal)" aria-hidden="true" />
          ) : (
            <Loader2 size={21} color="var(--teal)" className="thinking-spin" aria-hidden="true" />
          )}
          <h1 id="upload-progress-title">{heading}</h1>
        </div>
        <button
          type="button"
          className="btn btn-soft btn-icon"
          aria-label={isTerminal ? 'Close upload dialog' : 'Hide upload dialog'}
          onClick={onClose}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="upload-meta-row">
        <span className="upload-filename mono" title={session.filename}>{session.filename}</span>
        <span className={`badge ${badge.tone}`}>{badge.label}</span>
      </div>

      {session.reconnecting && session.active && (
        <div className="upload-reconnect-banner" role="status" aria-live="polite">
          <WifiOff size={15} aria-hidden="true" />
          <span>Connection to studio interrupted — reconnecting…</span>
        </div>
      )}

      {session.phase === 'slicing' ? (
        <div className="upload-progress-block">
          <div className="upload-indeterminate-bar" role="progressbar" aria-label="Slicing model" aria-valuetext="Slicing">
            <div className="upload-indeterminate-fill" />
          </div>
          <p id="upload-progress-detail" className="upload-detail-text">{session.statusDetail}</p>
        </div>
      ) : (
        <div className="upload-progress-block">
          <div className="upload-numbers-row mono">
            <span className="upload-percent">{session.percent}%</span>
            <span className="upload-bytes">
              {session.totalBytes > 0
                ? `${formatBytes(session.bytesSent)} / ${formatBytes(session.totalBytes)}`
                : session.mode === 'virtual'
                  ? 'Virtual Printer'
                  : 'Preparing…'}
            </span>
          </div>
          <progress
            className={progressClass}
            value={session.percent}
            max={100}
            aria-label="Printer upload progress"
          />
          {session.phase !== 'done' && session.phase !== 'failed' && (
            <p id="upload-progress-detail" className="upload-detail-text" aria-live="polite">
              {session.phase === 'retrying' && countdownSec !== null && countdownSec > 0
                ? `${session.statusDetail.replace(/in \d+s…$/, `in ${countdownSec}s…`)}`
                : session.statusDetail}
            </p>
          )}
        </div>
      )}

      {session.phase === 'done' && (
        <div id="upload-progress-detail" className="upload-success-box" role="status">
          <CheckCircle2 size={18} aria-hidden="true" />
          <span>{session.message || `Sent ${session.filename} to Tina 2 Plus v3!`}</span>
        </div>
      )}

      {session.phase === 'failed' && (
        <div id="upload-progress-detail" className="printer-error-box" role="alert">
          <div className="printer-error-head">
            <span>{session.alreadyPrinting ? 'Printer Busy' : 'Upload Error'}</span>
            {session.error && (
              <button type="button" className="printer-error-btn" onClick={handleCopyError}>
                {copiedError ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                {copiedError ? 'Copied' : 'Copy'}
              </button>
            )}
          </div>
          <p className="printer-error-text">{session.error || session.statusDetail}</p>
          {session.uncertainOutcome && (
            <p className="upload-caution-note">
              {session.bytesSent > 0
                ? "All bytes were sent before the connection dropped. Check the Tina 2 Plus screen before retrying so the print isn't started twice."
                : 'The upload request may have already reached the studio before the connection dropped. Retrying will check the studio and printer first before sending again.'}
            </p>
          )}
        </div>
      )}

      <div className="dialog-actions upload-dialog-actions">
        {isTerminal ? (
          <>
            {session.phase !== 'done' && (
              <button type="button" className="btn btn-soft" onClick={onClose}>
                Close
              </button>
            )}
            {session.phase !== 'done' && session.canRetry && (
              <button type="button" className="btn btn-primary" autoFocus onClick={onRetry}>
                <RefreshCw size={16} aria-hidden="true" />
                {session.uncertainOutcome ? 'Check Printer & Retry' : 'Retry Upload'}
              </button>
            )}
            {session.phase === 'done' && (
              <button type="button" className="btn btn-teal" autoFocus onClick={onClose}>
                Done
              </button>
            )}
          </>
        ) : (
          <>
            {canCancelActive && (
              <button type="button" className="btn btn-soft" onClick={onCancel}>
                Cancel
              </button>
            )}
            <button type="button" className="btn btn-teal" onClick={onClose}>
              Hide
            </button>
          </>
        )}
      </div>
    </dialog>
  );
}
