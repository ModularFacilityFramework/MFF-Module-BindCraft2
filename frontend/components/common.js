// Small pieces shared by the pages.
import React from 'react';
import styles from '../styles/Bc2.module.css';
import { usePageState } from '../usePageState';
import { isBad, isEnded, statusWords } from '../runText';

export function errorText(err) {
  const data = err && err.response && err.response.data;
  return (data && (data.message || data.error)) || (err && err.message) || 'Something went wrong.';
}

// A section that opens and closes; open or closed is remembered per user.
export function Section({ coreApi, name, title, defaultOpen = true, help, children }) {
  const [open, setOpen] = usePageState(coreApi, `open.${name}`, defaultOpen, v => typeof v === 'boolean');
  return (
    <div className={styles.section}>
      <button type="button" className={styles.sectionHead} onClick={() => setOpen(!open)} aria-expanded={open}>
        <span>{open ? '▾' : '▸'}</span>
        <span>{title}</span>
        {help}
      </button>
      {open && <div className={styles.sectionBody}>{children}</div>}
    </div>
  );
}

export function StatusBadge({ status }) {
  const cls = status === 'COMPLETED' ? styles.statusOk : (isBad(status) ? styles.statusBad : (isEnded(status) ? styles.statusWarn : ''));
  return <span className={`${styles.status} ${cls}`}>{statusWords(status)}</span>;
}

export function ProgressBar({ percent }) {
  return (
    <div className={styles.bar} role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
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
