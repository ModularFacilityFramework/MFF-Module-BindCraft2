// New campaign: one BindCraft2 campaign, set up from what the installed
// BindCraft2 itself lists (targets, modalities, design properties, core
// profiles, settings names - read by the server at run time, never written
// here), shown as the settings file it will run before it is sent to Slurm.
//
// The form is kept as a draft per user (coreApi.usePageState): leaving the page,
// reloading or logging out does not lose it. Only the chosen structure file's
// contents are not kept (too big for page state): choose it again after a reload.
import React, { useEffect, useRef, useState } from 'react';
import { Section, errorText } from './common';
import { formFromExample } from '../runText';
import styles from '../styles/Bc2.module.css';

const EMPTY = {
  campaignName: '',
  note: '',
  modalities: ['binder'],
  targetMode: 'shipped',
  shippedTargets: [],
  upload: { filename: '', name: '', chains: '', hotspots: '', coldspots: '' },
  properties: [],
  core: '',
  binderLengthMin: '',
  binderLengthMax: '',
  numberOfFinalDesigns: '10',
  maxTrajectories: '',
  campaignSeed: '',
  thresholds: {},
  filters: [],
  otherSettings: []
};

const validDraft = v => v && typeof v === 'object' && Array.isArray(v.modalities) && Array.isArray(v.shippedTargets)
  && Array.isArray(v.properties) && Array.isArray(v.filters) && Array.isArray(v.otherSettings) && v.upload && typeof v.upload === 'object';

function toggled(list, name) {
  return list.includes(name) ? list.filter(n => n !== name) : [...list, name];
}

function NewCampaign({ coreApi, readOnly, onCreated }) {
  const api = coreApi.api;
  const [draft, setDraft] = coreApi.usePageState('bindcraft2.new.draft', EMPTY, validDraft);
  const [catalog, setCatalog] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [structure, setStructure] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notSent, setNotSent] = useState(null);
  const [exampleNotes, setExampleNotes] = useState([]);
  const fileInput = useRef(null);

  useEffect(() => {
    let live = true;
    api.get('/bindcraft2/catalog')
      .then(res => { if (live) setCatalog(res.data); })
      .catch(err => { if (live) setLoadError(errorText(err)); });
    return () => { live = false; };
  }, [api]);

  const set = patch => { setDraft(d => ({ ...d, ...patch })); setPreview(null); };
  const setUpload = patch => set({ upload: { ...draft.upload, ...patch } });

  function payload() {
    return {
      ...draft,
      shippedTargets: draft.targetMode === 'shipped' ? draft.shippedTargets : [],
      upload: draft.targetMode === 'upload' ? { ...draft.upload, content: structure ? structure.content : '' } : undefined
    };
  }

  async function showSettings() {
    setBusy('preview');
    setError('');
    try {
      setPreview((await api.post('/bindcraft2/campaigns/preview', payload())).data);
    } catch (err) {
      setPreview(null);
      setError(errorText(err));
    } finally {
      setBusy('');
    }
  }

  async function send() {
    setBusy('send');
    setError('');
    setNotSent(null);
    try {
      const run = (await api.post('/bindcraft2/campaigns', payload())).data;
      setDraft(EMPTY);
      setStructure(null);
      setPreview(null);
      if (fileInput.current) fileInput.current.value = '';
      onCreated(run);
    } catch (err) {
      const data = err.response && err.response.data;
      if (data && data.run) setNotSent({ run: data.run, message: errorText(err) });
      else setError(errorText(err));
    } finally {
      setBusy('');
    }
  }

  function chooseFile(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setStructure({ filename: file.name, content: String(reader.result || '') });
      setUpload({ filename: file.name, name: draft.upload.name || file.name.replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32) });
    };
    reader.onerror = () => setError('That file could not be read.');
    reader.readAsText(file);
  }

  function fillFromExample(file) {
    const example = catalog.examples.find(e => e.file === file);
    if (!example) return;
    const { form, notes } = formFromExample(example, catalog);
    setDraft({ ...EMPTY, ...form, upload: EMPTY.upload, note: draft.note, campaignName: draft.campaignName || form.campaignName || '' });
    setExampleNotes(notes);
    setPreview(null);
  }

  if (loadError) return <div className="mff-error">{loadError}</div>;
  if (!catalog) return <div className="mff-muted">Reading what BindCraft2 offers…</div>;

  const r = catalog.resources;
  const locked = readOnly || busy !== '';

  return (
    <div className={styles.page}>
      <div className="mff-muted">
        BindCraft2 {catalog.version}. Each campaign runs as one Slurm job with {r.gpus} GPU slice on the {r.partition} partition
        ({r.cpusPerTask} CPUs, {r.memory} memory, up to {r.timeLimit}).
      </div>

      <Section coreApi={coreApi} name="new.start" title="Start from an example (optional)" defaultOpen={false}>
        <div className="mff-field">
          <label className="mff-label" htmlFor="bc2-example">Example campaigns shipped with BindCraft2</label>
          <select id="bc2-example" className="mff-input mff-input-block" value="" disabled={locked} onChange={e => e.target.value && fillFromExample(e.target.value)}>
            <option value="">Choose an example to fill in the form…</option>
            {catalog.examples.map(e => <option key={e.file} value={e.file}>{e.file} – {e.kind}</option>)}
          </select>
        </div>
        {exampleNotes.map(n => <div key={n} className="mff-note">{n}</div>)}
      </Section>

      <Section coreApi={coreApi} name="new.campaign" title="Campaign" help={<coreApi.ui.HelpIcon module="bindcraft2" page="new" anchor="campaign" label="About the campaign name" />}>
        <div className="mff-form-grid">
          <div className="mff-field">
            <label className="mff-label" htmlFor="bc2-name">Campaign name <coreApi.ui.HelpTip module="bindcraft2" tab="new" tipKey="campaign-name" /></label>
            <input id="bc2-name" className="mff-input mff-input-block" value={draft.campaignName} disabled={locked} maxLength={48}
              onChange={e => set({ campaignName: e.target.value })} placeholder="e.g. pdl1-nanobody" />
          </div>
          <div className="mff-field">
            <label className="mff-label" htmlFor="bc2-designs">Final designs wanted</label>
            <input id="bc2-designs" className="mff-input mff-input-block" type="number" min="1" value={draft.numberOfFinalDesigns} disabled={locked}
              onChange={e => set({ numberOfFinalDesigns: e.target.value })} />
          </div>
          <div className="mff-field">
            <label className="mff-label" htmlFor="bc2-traj">Most trajectories (optional)</label>
            <input id="bc2-traj" className="mff-input mff-input-block" type="number" min="1" value={draft.maxTrajectories} disabled={locked}
              onChange={e => set({ maxTrajectories: e.target.value })} />
          </div>
        </div>
        <div className="mff-field">
          <label className="mff-label" htmlFor="bc2-note">Run note (optional, stored with the campaign)</label>
          <textarea id="bc2-note" className="mff-input mff-input-block" value={draft.note} disabled={locked} maxLength={2000}
            onChange={e => set({ note: e.target.value })} />
        </div>
      </Section>

      <Section coreApi={coreApi} name="new.modality" title="Modality" help={<coreApi.ui.HelpIcon module="bindcraft2" page="new" anchor="modality" label="About modalities" />}>
        <div className={styles.choices}>
          {catalog.modalities.map(m => (
            <label key={m.name} className={styles.choice}>
              <input type="checkbox" checked={draft.modalities.includes(m.name)} disabled={locked}
                onChange={() => set({ modalities: toggled(draft.modalities, m.name) })} />
              <span>{m.name}<small>{m.description}</small></span>
            </label>
          ))}
        </div>
      </Section>

      <Section coreApi={coreApi} name="new.target" title="Target" help={<coreApi.ui.HelpIcon module="bindcraft2" page="new" anchor="target" label="About the target" />}>
        <div className="mff-toolbar">
          <label><input type="radio" name="bc2-targetmode" checked={draft.targetMode === 'shipped'} disabled={locked} onChange={() => set({ targetMode: 'shipped' })} /> A target shipped with BindCraft2</label>
          <label><input type="radio" name="bc2-targetmode" checked={draft.targetMode === 'upload'} disabled={locked} onChange={() => set({ targetMode: 'upload' })} /> My own structure (PDB or mmCIF)</label>
        </div>
        {draft.targetMode === 'shipped' && (
          <div className={styles.choices}>
            {catalog.targets.map(t => (
              <label key={t.name} className={styles.choice}>
                <input type="checkbox" checked={draft.shippedTargets.includes(t.name)} disabled={locked}
                  onChange={() => set({ shippedTargets: toggled(draft.shippedTargets, t.name) })} />
                <span>{t.name}<small>{t.description}</small></span>
              </label>
            ))}
          </div>
        )}
        {draft.targetMode === 'upload' && (
          <>
            <div className="mff-field">
              <label className="mff-label" htmlFor="bc2-file">Structure file (.pdb, .cif, up to 900 KB)</label>
              <input id="bc2-file" ref={fileInput} type="file" accept=".pdb,.cif,.mmcif" disabled={locked} onChange={chooseFile} />
              {draft.upload.filename && !structure && <span className="mff-muted">{draft.upload.filename} was chosen earlier: choose the file again to send it.</span>}
            </div>
            <div className="mff-form-grid">
              <div className="mff-field">
                <label className="mff-label" htmlFor="bc2-tname">Target name</label>
                <input id="bc2-tname" className="mff-input mff-input-block" value={draft.upload.name} disabled={locked} maxLength={32} onChange={e => setUpload({ name: e.target.value })} />
              </div>
              <div className="mff-field">
                <label className="mff-label" htmlFor="bc2-chains">Chains to bind (e.g. A or A,B)</label>
                <input id="bc2-chains" className="mff-input mff-input-block" value={draft.upload.chains} disabled={locked} onChange={e => setUpload({ chains: e.target.value })} />
              </div>
              <div className="mff-field">
                <label className="mff-label" htmlFor="bc2-hot">Hotspots (e.g. A54,A56,A66-70)</label>
                <input id="bc2-hot" className="mff-input mff-input-block" value={draft.upload.hotspots} disabled={locked} onChange={e => setUpload({ hotspots: e.target.value })} />
              </div>
              <div className="mff-field">
                <label className="mff-label" htmlFor="bc2-cold">Coldspots (optional)</label>
                <input id="bc2-cold" className="mff-input mff-input-block" value={draft.upload.coldspots} disabled={locked} onChange={e => setUpload({ coldspots: e.target.value })} />
              </div>
            </div>
          </>
        )}
      </Section>

      <Section coreApi={coreApi} name="new.properties" title="Design properties" defaultOpen={false} help={<coreApi.ui.HelpIcon module="bindcraft2" page="new" anchor="properties" label="About design properties" />}>
        <div className={styles.choices}>
          {catalog.properties.map(p => (
            <label key={p.name} className={styles.choice}>
              <input type="checkbox" checked={draft.properties.includes(p.name)} disabled={locked}
                onChange={() => set({ properties: toggled(draft.properties, p.name) })} />
              <span>{p.name}<small>{p.description}</small></span>
            </label>
          ))}
        </div>
        {catalog.cores.length > 0 && (
          <div className="mff-field">
            <label className="mff-label" htmlFor="bc2-core">Core profile</label>
            <select id="bc2-core" className="mff-input mff-input-block" value={draft.core} disabled={locked} onChange={e => set({ core: e.target.value })}>
              <option value="">BindCraft2's default</option>
              {catalog.cores.map(c => <option key={c.name} value={c.name}>{c.name}{c.description ? ` – ${c.description}` : ''}</option>)}
            </select>
          </div>
        )}
      </Section>

      <Section coreApi={coreApi} name="new.limits" title="Binder lengths and acceptance thresholds" defaultOpen={false} help={<coreApi.ui.HelpIcon module="bindcraft2" page="new" anchor="thresholds" label="About thresholds" />}>
        <div className="mff-form-grid">
          <div className="mff-field">
            <label className="mff-label" htmlFor="bc2-lmin">Shortest binder (residues)</label>
            <input id="bc2-lmin" className="mff-input mff-input-block" type="number" min="5" value={draft.binderLengthMin} disabled={locked} placeholder="modality's own" onChange={e => set({ binderLengthMin: e.target.value })} />
          </div>
          <div className="mff-field">
            <label className="mff-label" htmlFor="bc2-lmax">Longest binder (residues)</label>
            <input id="bc2-lmax" className="mff-input mff-input-block" type="number" min="5" value={draft.binderLengthMax} disabled={locked} placeholder="modality's own" onChange={e => set({ binderLengthMax: e.target.value })} />
          </div>
          <div className="mff-field">
            <label className="mff-label" htmlFor="bc2-seed">Campaign seed (optional)</label>
            <input id="bc2-seed" className="mff-input mff-input-block" type="number" min="0" value={draft.campaignSeed} disabled={locked} onChange={e => set({ campaignSeed: e.target.value })} />
          </div>
        </div>
        <div className="mff-form-grid">
          {catalog.thresholds.map(t => (
            <div key={t.key} className="mff-field">
              <label className="mff-label" htmlFor={`bc2-th-${t.key}`}>{t.key}</label>
              <input id={`bc2-th-${t.key}`} className="mff-input mff-input-block" type="number" step="any" value={draft.thresholds[t.key] || ''} disabled={locked}
                placeholder={`default ${t.default}`} onChange={e => set({ thresholds: { ...draft.thresholds, [t.key]: e.target.value } })} />
            </div>
          ))}
        </div>
      </Section>

      <Section coreApi={coreApi} name="new.filters" title="Per-metric filters (optional)" defaultOpen={false} help={<coreApi.ui.HelpIcon module="bindcraft2" page="new" anchor="filters" label="About filters" />}>
        {draft.filters.map((f, i) => (
          <div key={i} className="mff-toolbar">
            <input className="mff-input" aria-label="Metric name" placeholder="Metric, e.g. i_pTM" value={f.metric} disabled={locked}
              onChange={e => set({ filters: draft.filters.map((x, j) => (j === i ? { ...x, metric: e.target.value } : x)) })} />
            <input className="mff-input" aria-label="Threshold" type="number" step="any" placeholder="Threshold" value={f.threshold} disabled={locked}
              onChange={e => set({ filters: draft.filters.map((x, j) => (j === i ? { ...x, threshold: e.target.value } : x)) })} />
            <select className="mff-input" aria-label="Direction" value={f.higher ? 'higher' : 'lower'} disabled={locked}
              onChange={e => set({ filters: draft.filters.map((x, j) => (j === i ? { ...x, higher: e.target.value === 'higher' } : x)) })}>
              <option value="higher">must be at least</option>
              <option value="lower">must be at most</option>
            </select>
            <button type="button" className="mff-btn mff-btn-link" disabled={locked} onClick={() => set({ filters: draft.filters.filter((_, j) => j !== i) })}>Remove</button>
          </div>
        ))}
        <div><button type="button" className="mff-btn" disabled={locked}
          onClick={() => set({ filters: [...draft.filters, { metric: '', threshold: '', higher: true }] })}>Add a filter</button></div>
      </Section>

      <Section coreApi={coreApi} name="new.other" title="Other settings (advanced)" defaultOpen={false} help={<coreApi.ui.HelpIcon module="bindcraft2" page="new" anchor="other-settings" label="About other settings" />}>
        <datalist id="bc2-settings">{catalog.knownSettings.map(s => <option key={s} value={s} />)}</datalist>
        {draft.otherSettings.map((s, i) => (
          <div key={i} className="mff-toolbar">
            <input className="mff-input" list="bc2-settings" aria-label="Setting name" placeholder="Setting name" value={s.key} disabled={locked}
              onChange={e => set({ otherSettings: draft.otherSettings.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)) })} />
            <input className="mff-input" aria-label="Setting value" placeholder="Value (a number, true/false, a list, or text)" value={s.value} disabled={locked}
              onChange={e => set({ otherSettings: draft.otherSettings.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
            <button type="button" className="mff-btn mff-btn-link" disabled={locked} onClick={() => set({ otherSettings: draft.otherSettings.filter((_, j) => j !== i) })}>Remove</button>
          </div>
        ))}
        <div><button type="button" className="mff-btn" disabled={locked}
          onClick={() => set({ otherSettings: [...draft.otherSettings, { key: '', value: '' }] })}>Add a setting</button></div>
      </Section>

      {error && <div className="mff-error">{error}</div>}
      {notSent && (
        <div className="mff-error">
          {notSent.message}
          <div><button type="button" className="mff-btn mff-btn-link" onClick={() => onCreated(notSent.run)}>Open the run</button></div>
        </div>
      )}
      <div className="mff-toolbar">
        <button type="button" className="mff-btn" disabled={locked} onClick={showSettings}>
          {busy === 'preview' ? 'Preparing…' : 'Show the settings'}
        </button>
        <button type="button" className="mff-btn mff-btn-primary" disabled={locked} onClick={send}>
          {busy === 'send' ? 'Sending…' : 'Run campaign'}
        </button>
        <button type="button" className="mff-btn mff-btn-link" disabled={locked} onClick={() => { setDraft(EMPTY); setStructure(null); setPreview(null); setExampleNotes([]); if (fileInput.current) fileInput.current.value = ''; }}>
          Clear the form
        </button>
        {readOnly && <span className="mff-muted">You can look at this page but not start campaigns.</span>}
      </div>

      {preview && (
        <Section coreApi={coreApi} name="new.preview" title="What will run">
          <div className="mff-muted">Run folder: {preview.runFolder}</div>
          <div className="mff-label">Command</div>
          <pre className="mff-pre">{preview.command}</pre>
          <div className="mff-label">settings.json</div>
          <pre className="mff-pre">{preview.settingsJson}</pre>
          <div className="mff-label">metadata.json</div>
          <pre className="mff-pre">{preview.metadataJson}</pre>
          <div className="mff-label">Slurm script (submit.sh)</div>
          <pre className="mff-pre">{preview.script}</pre>
        </Section>
      )}
    </div>
  );
}

export default NewCampaign;
