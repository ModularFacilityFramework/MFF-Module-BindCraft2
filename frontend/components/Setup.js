// Setup: the folders of the BindCraft2 installation on the server. Shown only to
// people who hold the module's `setup` page (core's Access page: administrators and
// developers always). Save is direct; a folder that is not there on the server is
// saved too and marked, so the person sees it. Edits not yet saved are kept per
// user (usePageState), so leaving the page or reloading loses nothing.
import React, { useEffect, useState } from 'react';
import { usePageState } from '../usePageState';
import { errorText } from './common';
import styles from '../styles/Bc2.module.css';

const validDraft = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function Setup({ coreApi, readOnly }) {
  const api = coreApi.api;
  const [settings, setSettings] = useState(null);
  const [draft, setDraft] = usePageState(coreApi, 'setup.draft', {}, validDraft);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let live = true;
    api.get('/bindcraft2/settings')
      .then(res => { if (live) setSettings(res.data.settings); })
      .catch(err => { if (live) setLoadError(errorText(err)); });
    return () => { live = false; };
  }, [api]);

  if (loadError) return <div className={styles.error}>{loadError}</div>;
  if (!settings) return <div className={styles.muted}>Loading...</div>;

  const shown = field => (draft[field.key] !== undefined ? draft[field.key] : field.value);
  const changed = settings.filter(f => draft[f.key] !== undefined && draft[f.key] !== f.value);

  const save = async () => {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const values = {};
      for (const f of changed) values[f.key] = draft[f.key];
      const res = await api.put('/bindcraft2/settings', { values });
      setSettings(res.data.settings);
      setDraft({});
      setSaved(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.page}>
      <strong>Where BindCraft2 is on the server</strong>
      {settings.map(field => (
        <div key={field.key} className={styles.field}>
          <label htmlFor={`bc2-setup-${field.key}`}>{field.label}</label>
          <input
            id={`bc2-setup-${field.key}`}
            className={styles.input}
            type="text"
            value={shown(field)}
            disabled={readOnly || busy}
            spellCheck={false}
            onChange={e => { setSaved(false); setDraft({ ...draft, [field.key]: e.target.value }); }}
          />
          <span className={styles.muted}>
            {field.what.charAt(0).toUpperCase() + field.what.slice(1)}.
            {!field.exists && draft[field.key] === undefined && ' This folder was not found on the server.'}
          </span>
        </div>
      ))}
      {error && <div className={styles.error}>{error}</div>}
      {saved && <div className={styles.muted}>Saved. New campaigns use these folders from now on; campaigns already sent are not changed.</div>}
      {!readOnly && (
        <div className={styles.row}>
          <button type="button" className={styles.button} disabled={busy || !changed.length} onClick={save}>Save</button>
          {changed.length > 0 && (
            <button type="button" className={`${styles.button} ${styles.buttonPlain}`} disabled={busy} onClick={() => setDraft({})}>Discard changes</button>
          )}
        </div>
      )}
    </div>
  );
}

export default Setup;
