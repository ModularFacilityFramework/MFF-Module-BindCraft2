// One campaign: where it stands, the ranked designs (with every metric,
// the sequence to copy or download as FASTA, and the structure file), the
// campaign statistics, what ran (version, checkpoints) and the log. The open
// sections, shown columns, chosen design and log stream are remembered per user.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { usePageState } from '../usePageState';
import { formatDateTime } from '../dates';
import { Help } from '../help';
import LogViewer from './LogViewer';
import { Section, StatusBadge, ProgressBar, errorText, saveFile } from './common';
import {
  chainsOf, columnType, defaultColumns, fastaFor, isWithSlurm, progressPercent, progressText, runLabel, showCell, statusWords, structuresFor
} from '../runText';
import styles from '../styles/Bc2.module.css';

const REFRESH_MS = 10000;
const EMPTY_TABLE = { columns: [], rows: [] };

function RunDetail({ coreApi, runId, readOnly, onBack, onGone }) {
  const api = coreApi.api;
  const [run, setRun] = useState(null);
  const [results, setResults] = useState(null);
  const [log, setLog] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');
  const [stream, setStream] = usePageState(coreApi, 'detail.stream', 'out', v => v === 'out' || v === 'err');
  const [design, setDesign] = usePageState(coreApi, 'detail.design', null, v => v === null || typeof v === 'string');
  const [chosen, setChosen] = usePageState(coreApi, 'detail.columns', null, v => v === null || Array.isArray(v));

  const load = useCallback(async () => {
    try {
      const [runRes, resultsRes] = await Promise.all([
        api.get(`/bindcraft2/runs/${runId}`),
        api.get(`/bindcraft2/runs/${runId}/results`)
      ]);
      setRun(runRes.data);
      setResults(resultsRes.data);
      setError('');
    } catch (err) {
      if (err.response && err.response.status === 404) onGone();
      else setError(errorText(err));
    }
  }, [api, runId, onGone]);

  const loadLog = useCallback(() => api.get(`/bindcraft2/runs/${runId}/log`, { params: { stream } })
    .then(res => setLog(res.data))
    .catch(() => setLog({ exists: false, text: '' })), [api, runId, stream]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadLog(); }, [loadLog]);
  const live = run ? isWithSlurm(run.status) : false;
  useEffect(() => {
    if (!live) return undefined;
    const timer = setInterval(() => { load(); loadLog(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [live, load, loadLog]);

  const designs = results ? results.designs : EMPTY_TABLE;
  const allColumns = designs.columns;
  const shown = useMemo(() => {
    const picked = chosen ? chosen.filter(c => allColumns.includes(c)) : [];
    return picked.length ? picked : defaultColumns(allColumns);
  }, [chosen, allColumns]);
  const columnDefs = useMemo(() => Object.fromEntries(shown.map(c => [c, { value: r => r[c], type: columnType(designs.rows, c) }])), [shown, designs.rows]);

  const { useSortedRows } = coreApi;
  const { SortHeader } = coreApi.ui;
  const designTable = useSortedRows(designs.rows, columnDefs, { rememberAs: 'bindcraft2.detail.designs', defaultSort: null });
  const summary = results ? results.summary : EMPTY_TABLE;
  const summaryTable = useSortedRows(summary.rows, Object.fromEntries(summary.columns.map(c => [c, { value: r => r[c], type: columnType(summary.rows, c) }])),
    { rememberAs: 'bindcraft2.detail.summary', defaultSort: null });

  async function act(what) {
    setBusy(true);
    setError('');
    try {
      await api.post(`/bindcraft2/runs/${runId}/${what}`);
      await load();
      await loadLog();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function downloadStructure(file) {
    try {
      const res = await api.get(`/bindcraft2/runs/${runId}/structure`, { params: { file }, responseType: 'blob' });
      saveFile(file, res.data, 'chemical/x-cif');
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function copy(text, what) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(''), 2000);
    } catch (err) {
      setError('The sequence could not be copied; select it and copy it by hand.');
    }
  }

  if (!run || !results) {
    return (
      <div className={styles.page}>
        <div><button type="button" className={styles.linkButton} onClick={onBack}>← Back to the runs</button></div>
        {error ? <div className={styles.error}>{error}</div> : <div className={styles.muted}>Loading…</div>}
      </div>
    );
  }

  // the design's name opens its panel (else the first column shown)
  const linkColumn = shown.includes('design') ? 'design' : shown[0];
  const selected = design ? designs.rows.find(r => r.design === design) : null;
  const files = selected ? structuresFor(selected.design, results.structures) : [];
  const provenance = results.provenance;

  return (
    <div className={styles.page}>
      <div className={styles.toolbar}>
        <button type="button" className={styles.linkButton} onClick={onBack}>← Back to the runs</button>
        <strong>{runLabel(run)}</strong>
        <StatusBadge status={run.status} />
        <span className={styles.grow} />
        {!readOnly && live && <button type="button" className={`${styles.button} ${styles.buttonPlain}`} disabled={busy} onClick={() => act('cancel')}>Cancel</button>}
        {!readOnly && !live && <button type="button" className={`${styles.button} ${styles.buttonPlain}`} disabled={busy} onClick={() => act('resubmit')}>Resubmit</button>}
        <Help coreApi={coreApi} page="run-detail" label="About this page" />
      </div>
      {error && <div className={styles.error}>{error}</div>}
      {run.failure_reason && <div className={styles.error}>{run.failure_reason}</div>}

      <Section coreApi={coreApi} name="detail.status" title="Where it stands">
        <dl className={styles.kv}>
          <dt>State</dt><dd>{statusWords(run.status)}{run.slurm_job_id ? ` (Slurm job ${run.slurm_job_id})` : ''}</dd>
          {run.owner_name && <><dt>Owner</dt><dd>{run.owner_name}</dd></>}
          <dt>Modality</dt><dd>{run.modality}</dd>
          <dt>Target</dt><dd>{run.target_label}</dd>
          <dt>Made</dt><dd>{formatDateTime(coreApi, run.created_at) || ''}</dd>
          <dt>Sent to Slurm</dt><dd>{formatDateTime(coreApi, run.submitted_at) || 'not sent'}</dd>
          <dt>Progress</dt><dd><ProgressBar percent={progressPercent(run)} />{progressText(run) || 'nothing written yet'}</dd>
          {run.note && <><dt>Note</dt><dd>{run.note}</dd></>}
          <dt>Run folder</dt><dd className={styles.mono}>{run.output_dir}</dd>
        </dl>
        {run.rejections && run.rejections.terminated && Object.keys(run.rejections.terminated).length > 0 && (
          <div>
            <div className={styles.label}>Where trajectories stopped</div>
            <dl className={styles.kv}>
              {Object.entries(run.rejections.terminated).map(([stage, n]) => <React.Fragment key={stage}><dt>{stage}</dt><dd>{String(n)}</dd></React.Fragment>)}
            </dl>
          </div>
        )}
        {run.rejections && run.rejections.failed_filters && Object.keys(run.rejections.failed_filters).length > 0 && (
          <div>
            <div className={styles.label}>Candidates that failed a filter</div>
            <dl className={styles.kv}>
              {Object.entries(run.rejections.failed_filters).map(([filter, n]) => <React.Fragment key={filter}><dt>{filter}</dt><dd>{String(n)}</dd></React.Fragment>)}
            </dl>
          </div>
        )}
      </Section>

      <Section coreApi={coreApi} name="detail.designs" title={`Ranked designs (${designs.rows.length})`} help={<Help coreApi={coreApi} page="run-detail" anchor="designs" label="About the ranked designs" />}>
        {!designs.rows.length && <div className={styles.muted}>No design has been accepted yet.</div>}
        {designs.rows.length > 0 && (
          <>
            <div className={styles.toolbar}>
              <button type="button" className={`${styles.button} ${styles.buttonPlain}`}
                onClick={() => saveFile(`${runLabel(run)}.fasta`, fastaFor(designTable.rows), 'text/plain')}>Download all sequences (FASTA)</button>
              <details>
                <summary className={styles.muted}>Columns shown</summary>
                <div className={styles.choices}>
                  {allColumns.map(c => (
                    <label key={c} className={styles.choice}>
                      <input type="checkbox" checked={shown.includes(c)}
                        onChange={() => setChosen(shown.includes(c) ? shown.filter(x => x !== c) : allColumns.filter(x => x === c || shown.includes(x)))} />
                      <span>{c}</span>
                    </label>
                  ))}
                </div>
              </details>
            </div>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>{shown.map(c => <SortHeader key={c} table={designTable} column={c}>{c}</SortHeader>)}</tr>
                </thead>
                <tbody>
                  {designTable.rows.map(r => (
                    <tr key={r.design} className={r.design === design ? styles.selected : ''}>
                      {shown.map(c => (
                        <td key={c} className={typeof r[c] === 'number' ? styles.num : ''}>
                          {c === linkColumn
                            ? <button type="button" className={styles.linkButton} onClick={() => setDesign(r.design === design ? null : r.design)}>{showCell(r[c])}</button>
                            : showCell(r[c])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {selected && (
              <div className={styles.section}>
                <div className={styles.sectionBody}>
                  <strong>{selected.design}</strong>
                  {chainsOf(selected.Binder_Sequence).map((sequence, i, all) => (
                    <div key={i}>
                      <div className={styles.label}>Binder sequence{all.length > 1 ? `, chain ${i + 1}` : ''}</div>
                      <div className={styles.sequence}>{sequence}</div>
                    </div>
                  ))}
                  <div className={styles.toolbar}>
                    <button type="button" className={`${styles.button} ${styles.buttonPlain}`} onClick={() => copy(chainsOf(selected.Binder_Sequence).join('\n'), 'sequence')}>
                      {copied === 'sequence' ? 'Copied' : 'Copy sequence'}
                    </button>
                    <button type="button" className={`${styles.button} ${styles.buttonPlain}`} onClick={() => saveFile(`${selected.design}.fasta`, fastaFor([selected]), 'text/plain')}>Download FASTA</button>
                    {files.map(file => (
                      <button key={file} type="button" className={`${styles.button} ${styles.buttonPlain}`} onClick={() => downloadStructure(file)}>Download {file}</button>
                    ))}
                    {!files.length && <span className={styles.muted}>No structure file for this design.</span>}
                  </div>
                  <dl className={styles.kv}>
                    {allColumns.filter(c => !/^(settings_|meta_)/.test(c) && c !== 'Binder_Sequence').map(c => <React.Fragment key={c}><dt>{c}</dt><dd>{showCell(selected[c])}</dd></React.Fragment>)}
                  </dl>
                </div>
              </div>
            )}
          </>
        )}
      </Section>

      <Section coreApi={coreApi} name="detail.summary" title="Campaign statistics" defaultOpen={false} help={<Help coreApi={coreApi} page="run-detail" anchor="statistics" label="About the statistics" />}>
        {!summary.rows.length && <div className={styles.muted}>BindCraft2 has not written its summary yet.</div>}
        {summary.rows.length > 0 && (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr>{summary.columns.map(c => <SortHeader key={c} table={summaryTable} column={c}>{c}</SortHeader>)}</tr></thead>
              <tbody>
                {summaryTable.rows.map((r, i) => (
                  <tr key={i}>{summary.columns.map(c => <td key={c} className={typeof r[c] === 'number' ? styles.num : ''}>{showCell(r[c])}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section coreApi={coreApi} name="detail.provenance" title="What ran" defaultOpen={false} help={<Help coreApi={coreApi} page="run-detail" anchor="provenance" label="About what ran" />}>
        {!provenance.length && <div className={styles.muted}>BindCraft2 has not written its record yet.</div>}
        {provenance.map(p => (
          <div key={p.file}>
            <dl className={styles.kv}>
              <dt>Record</dt><dd>{p.file}</dd>
              <dt>BindCraft2 version</dt><dd>{p.version}</dd>
              <dt>Source revision</dt><dd className={styles.mono}>{p.revision}</dd>
              <dt>Settings digest</dt><dd className={styles.mono}>{p.settingsDigest}</dd>
              {p.checkpoints.map(c => <React.Fragment key={c.path}><dt>{c.file}</dt><dd className={styles.mono}>{c.sha256}</dd></React.Fragment>)}
            </dl>
          </div>
        ))}
        <div className={styles.label}>Settings file</div>
        <SettingsFile coreApi={coreApi} runId={runId} />
      </Section>

      <Section coreApi={coreApi} name="detail.log" title="Log" help={<Help coreApi={coreApi} page="run-detail" anchor="log" label="About the log" />}>
        <div className={styles.toolbar}>
          <label><input type="radio" name="bc2-stream" checked={stream === 'out'} onChange={() => setStream('out')} /> Output</label>
          <label><input type="radio" name="bc2-stream" checked={stream === 'err'} onChange={() => setStream('err')} /> Errors</label>
          <button type="button" className={styles.linkButton} onClick={loadLog}>Refresh</button>
        </div>
        {log && !log.exists && <div className={styles.muted}>Nothing has been written to this log yet.</div>}
        {log && log.exists && <LogViewer text={log.text} />}
        {log && log.truncated && <div className={styles.muted}>Only the end of the log is shown.</div>}
      </Section>
    </div>
  );
}

// The settings.json the campaign ran, read from the run's own record.
function SettingsFile({ coreApi, runId }) {
  const [text, setText] = useState(null);
  const api = coreApi.api;
  useEffect(() => {
    let live = true;
    api.get(`/bindcraft2/runs/${runId}/settings`).then(res => { if (live) setText(res.data.settingsJson); }).catch(() => { if (live) setText(''); });
    return () => { live = false; };
  }, [api, runId]);
  if (text === null) return <div className={styles.muted}>Loading…</div>;
  return text ? <pre className={styles.pre}>{text}</pre> : <div className={styles.muted}>Not available.</div>;
}

export default RunDetail;
