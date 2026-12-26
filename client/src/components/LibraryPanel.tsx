import { useRef, useState } from 'react';
import { Copy, FolderOpen, Trash2, UploadCloud } from 'lucide-react';
import type { LibraryItem } from '@shared/types';

interface LibraryPanelProps {
  items: LibraryItem[];
  onImportFile: (file: File) => void;
  onLoadItem: (item: LibraryItem) => void;
  onDuplicateItem: (item: LibraryItem) => void;
  onRequestDelete: (item: LibraryItem) => void;
}

export function LibraryPanel({ items, onImportFile, onLoadItem, onDuplicateItem, onRequestDelete }: LibraryPanelProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const f = files[0];
    if (!/\.(stl|obj)$/i.test(f.name)) return;
    onImportFile(f);
  };

  return (
    <section className="card" aria-labelledby="library-title">
      <div className="card-header">
        <div className="card-title-row">
          <FolderOpen size={20} color="var(--teal)" aria-hidden="true" />
          <h2 id="library-title">Import &amp; Library</h2>
        </div>
        <span className="badge">{items.length} saved</span>
      </div>

      <div
        className={`dropzone ${dragOver ? 'dragover' : ''}`}
        role="button"
        tabIndex={0}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          handleFiles(e.dataTransfer.files);
        }}
      >
        <UploadCloud size={26} color="var(--teal)" aria-hidden="true" />
        <strong>Drop an STL or OBJ file here</strong>
        <span className="field-hint">Tap to pick from iPad / computer — auto-fits 100 × 110 mm bed</span>
        <input
          ref={inputRef}
          type="file"
          accept=".stl,.obj"
          className="visually-hidden"
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      <div className="library-list">
        {items.map((item) => (
          <div key={item.id} className="lib-item">
            <div className="lib-dot" style={{ background: item.color }} aria-hidden="true">
              {item.title.slice(0, 1).toUpperCase()}
            </div>
            <div className="lib-meta">
              <div className="lib-title">{item.title}</div>
              <div className="lib-sub mono">
                {item.dimensionsMm.x}×{item.dimensionsMm.y}×{item.dimensionsMm.z}mm
                {item.estimatedMinutes ? ` • ~${item.estimatedMinutes}m` : ''}
              </div>
            </div>
            <div className="lib-actions">
              <button
                type="button"
                className="btn btn-soft"
                style={{ minHeight: 38, padding: '0.25rem 0.65rem' }}
                onClick={() => onLoadItem(item)}
              >
                Load
              </button>
              <button
                type="button"
                className="btn btn-soft btn-icon"
                style={{ minWidth: 36, minHeight: 38 }}
                aria-label={`Duplicate ${item.title}`}
                onClick={() => onDuplicateItem(item)}
              >
                <Copy size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="btn btn-soft btn-icon"
                style={{ minWidth: 36, minHeight: 38 }}
                aria-label={`Delete ${item.title}`}
                onClick={() => onRequestDelete(item)}
              >
                <Trash2 size={15} color="var(--danger)" aria-hidden="true" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
