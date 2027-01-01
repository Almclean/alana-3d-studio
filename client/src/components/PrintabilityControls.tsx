import React from 'react';
import type { MeshStats, PrintabilityCheck, SliceSettings } from '@shared/types';
import { quickScales } from '../lib/printability';

interface Props {
  settings: SliceSettings;
  onChange: (patch: Partial<SliceSettings>) => void;
  stats: MeshStats | null;
  check: PrintabilityCheck | null;
  checkError: string | null;
}

function mode(value: boolean | 'auto' | undefined) {
  return typeof value === 'boolean' ? value ? 'on' : 'off' : 'auto';
}

export function PrintabilityControls({ settings, onChange, stats, check, checkError }: Props) {
  const scale = Math.round(settings.scale * 100);
  const dims = check?.dimensionsMm ?? stats?.dimensionsMm;
  const report = check?.printability;
  const m = report?.metrics;
  const modes = [
    { label: 'Brim', value: settings.brimMode ?? mode(settings.brim), key: 'brim' },
    { label: 'Supports', value: mode(settings.supports), key: 'supports' },
    { label: 'Stand', value: mode(settings.addPlinth ?? false), key: 'plinth' },
  ] as const;
  return (
    <section className="print-check" aria-label="Size and printability">
      <label className="print-check-heading">
        <span>Scale <strong className="mono">{scale}%</strong></span>
        <input type="range" aria-label="Scale" aria-valuetext={scale + '%'} min={25} max={200} step={1}
          value={scale} onChange={e => onChange({ scale: Number(e.target.value) / 100 })} />
      </label>
      <div className="quick-scales">
        {quickScales.map(n => (
          <button type="button" key={n} aria-pressed={scale === n} onClick={() => onChange({ scale: n / 100 })}>{n}%</button>
        ))}
      </div>
      {dims && <p className="print-size mono" aria-label="Width by depth by height">
        {dims.x} × {dims.y} × {dims.z} mm
      </p>}
      <div className="print-safeguards">
        {modes.map(({ key, label, value }) => (
          <label key={key}>{label}
            <select aria-label={label} value={value} onChange={e => {
              const choice = e.target.value as 'on' | 'off' | 'auto';
              if (key === 'brim') onChange({ brimMode: choice, brim: undefined });
              if (key === 'supports') onChange({ supports: choice === 'auto' ? undefined : choice === 'on' });
              if (key === 'plinth') onChange({ addPlinth: choice === 'auto' ? 'auto' : choice === 'on' });
            }}>
              <option value="auto">Auto</option>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </label>
        ))}
      </div>
      <p className="field-hint">A stand stays on the toy. Peel off the brim and supports after printing.</p>
      <div role="status" aria-live="polite" className={`risk-summary ${report?.riskLevel ?? ''}`}>
        {report && m ? <>
          <strong>{report.riskLevel === 'high' ? 'High risk • Ask a grown-up' : report.riskLevel === 'caution' ? 'Check before printing' : 'Low print risk'}</strong>
          <p>{m.contactAreaMm2} mm² on the bed · {m.contactIslandCount} {m.contactIslandCount === 1 ? 'island' : 'islands'}</p>
          {m.contactIslandCount !== m.islandCount && (
            <p>First layer · {m.islandCount} {m.islandCount === 1 ? 'island' : 'islands'}</p>
          )}
          <p>Height to narrowest side · {m.aspectRatio}:1</p>
          <p>{modes.map(({ key, label }) => {
            const status = report.safeguards[key] ? report.autoApplied.includes(key) ? 'on (auto)' : 'on' : 'off';
            return label + ' ' + status;
          }).join(' · ')}</p>
          {!!check?.warnings.length && <ul>{check.warnings.map(w => <li key={w}>{w}</li>)}</ul>}
        </> : checkError ? <p className="field-error">{checkError}</p> :
          stats ? 'Checking bed contact and overhangs…' : 'Choose a model to check it.'}
      </div>
    </section>
  );
}
