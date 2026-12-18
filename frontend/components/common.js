// Small pieces shared by the pages.
import React from 'react';
import styles from '../styles/Bc2.module.css';
import { isBad, isEnded, statusWords } from '../runText';

export function errorText(err) {
  const data = err && err.response && err.response.data;
  return (data && (data.message || data.error)) || (err && err.message) || 'Something went wrong.';
}

// A section that opens and closes (core's mff-section); open or closed is remembered per user.
export function Section({ coreApi, name, title, defaultOpen = true, help, children }) {
  const [open, setOpen] = coreApi.usePageState(`bindcraft2.open.${name}`, defaultOpen, v => typeof v === 'boolean');
  return (
    <details className="mff-section" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>
        {title}
        {help}
      </summary>
      {open && <div className={styles.sectionBody}>{children}</div>}
    </details>
  );
}

export function StatusBadge({ status }) {
  const tone = status === 'COMPLETED' ? 'mff-chip-ok' : (isBad(status) ? 'mff-chip-danger' : (isEnded(status) ? 'mff-chip-warn' : 'mff-chip-muted'));
  return <span className={`mff-chip ${tone}`}>{statusWords(status)}</span>;
}

export function ProgressBar({ percent }) {
  return (
    <div className="mff-progress" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
      <div className={styles.barFill} style={{ width: `${percent}%` }} />
    </div>
  );
}

// Saves text as a file in the browser (the page is not left).
export function saveFile(name, data, type) {
  const url = window.URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(url);
}
