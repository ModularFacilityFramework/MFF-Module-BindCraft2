// Runs: the campaigns of this person (an administrator or developer may switch
// to everybody's), with Slurm's state and progress, and Resubmit / Cancel /
// Delete. Opening one shows RunDetail. The list, search, filter, sort and the
// open run are remembered per user.
import React, { useCallback, useEffect, useState } from 'react';
import { usePageState } from '../usePageState';
import { formatDateTime, sortableDate } from '../dates';
import { Help } from '../help';
import { StatusBadge, ProgressBar, errorText } from './common';
import { isEnded, isWithSlurm, progressPercent, progressText, runLabel } from '../runText';
import RunDetail from './RunDetail';
import styles from '../styles/Bc2.module.css';

const FILTERS = ['all', 'active', 'finished', 'problem'];
const REFRESH_MS = 10000;

function matches(run, filter, search) {
  if (filter === 'active' && !isWithSlurm(run.status)) return false;
  if (filter === 'finished' && run.status !== 'COMPLETED') return false;
  if (filter === 'problem' && !(isEnded(run.status) && run.status !== 'COMPLETED') && run.status !== 'NOT_SENT') return false;
  if (!search) return true;
  const text = [runLabel(run), run.note, run.modality, run.target_label, run.owner_name, run.status].join(' ').toLowerCase();
  return search.toLowerCase().split(/\s+/).every(word => text.includes(word));
}

function Runs({ coreApi, readOnly, openRun, setOpenRun }) {
  const api = coreApi.api;
  const [filter, setFilter] = usePageState(coreApi, 'runs.filter', 'all', v => FILTERS.includes(v));
  const [search, setSearch] = usePageState(coreApi, 'runs.search', '', v => typeof v === 'string');
  const [everyone, setEveryone] = usePageState(coreApi, 'runs.everyone', false, v => typeof v === 'boolean');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [deleteAsk, setDeleteAsk] = useState(null);

  const load = useCallback(() => api.get('/bindcraft2/runs', { params: { scope: everyone ? 'all' : 'own' } })
    .then(res => { setData(res.data); setError(''); })
    .catch(err => setError(errorText(err))), [api, everyone]);

  useEffect(() => { load(); }, [load]);
  const anyActive = data ? data.runs.some(r => isWithSlurm(r.status)) : false;
  useEffect(() => {
    if (!anyActive) return undefined;
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [anyActive, load]);

  const rows = (data ? data.runs : []).filter(r => matches(r, filter, search));
  const { useSortedRows } = coreApi;
  const { SortHeader } = coreApi.ui;
  const table = useSortedRows(rows, {
    run: { value: r => r.run_number, type: 'number' },
    owner: r => r.owner_name || '',
    state: r => r.status,
    progress: { value: r => (r.requested_designs ? (r.accepted_designs || 0) / r.requested_designs : null), type: 'number' },
    modality: r => r.modality,
    target: r => r.target_label,
    sent: { value: r => sortableDate(r.submitted_at || r.created_at), type: 'date' }
  }, { rememberAs: 'bindcraft2.runs', defaultSort: { column: 'sent', direction: 'desc' } });

  async function act(run, what) {
    setBusyId(run.id);
    setError('');
    try {
      if (what === 'delete') await api.delete(`/bindcraft2/runs/${run.id}`);
      else await api.post(`/bindcraft2/runs/${run.id}/${what}`);
      if (what === 'delete' && openRun === run.id) setOpenRun(null);
      setDeleteAsk(null);
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId(null);
    }
  }

  // The open run is asked for by its own number (it may not be in this list, e.g.
  // somebody else's); one that no longer exists sends the page back to the list.
  if (openRun !== null) {
    return <RunDetail coreApi={coreApi} runId={openRun} readOnly={readOnly} onBack={() => setOpenRun(null)} onGone={() => setOpenRun(null)} />;
  }

  return (
    <div className={styles.page}>
      <div className={styles.toolbar}>
        <input className={styles.input} aria-label="Search runs" placeholder="Search runs" value={search} onChange={e => setSearch(e.target.value)} />
        <select className={styles.select} aria-label="Show" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">All runs</option>
          <option value="active">With Slurm now</option>
          <option value="finished">Finished</option>
          <option value="problem">Failed or not sent</option>
        </select>
        {data && data.canSeeAll && (
          <label><input type="checkbox" checked={everyone} onChange={e => setEveryone(e.target.checked)} /> Everybody's runs</label>
        )}
        <span className={styles.grow} />
        <button type="button" className={`${styles.button} ${styles.buttonPlain}`} onClick={load}>Refresh</button>
        <Help coreApi={coreApi} page="runs" label="About the Runs page" />
      </div>
      {error && <div className={styles.error}>{error}</div>}
      {!data && !error && <div className={styles.muted}>Loading…</div>}
      {data && (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <SortHeader table={table} column="run">Run</SortHeader>
                {data.scope === 'all' && <SortHeader table={table} column="owner">Owner</SortHeader>}
                <SortHeader table={table} column="state">State</SortHeader>
                <SortHeader table={table} column="progress">Progress</SortHeader>
                <SortHeader table={table} column="modality">Modality</SortHeader>
                <SortHeader table={table} column="target">Target</SortHeader>
                <SortHeader table={table} column="sent">Sent</SortHeader>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(run => (
                <tr key={run.id}>
                  <td><button type="button" className={styles.linkButton} onClick={() => setOpenRun(run.id)}>{runLabel(run)}</button></td>
                  {data.scope === 'all' && <td>{run.owner_name}</td>}
                  <td><StatusBadge status={run.status} /></td>
                  <td>
                    <ProgressBar percent={progressPercent(run)} />
                    <span className={styles.muted}>{progressText(run)}</span>
                  </td>
                  <td>{run.modality}</td>
                  <td>{run.target_label}</td>
                  <td>{formatDateTime(coreApi, run.submitted_at || run.created_at) || ''}</td>
                  <td>
                    {!readOnly && isWithSlurm(run.status) && (
                      <button type="button" className={styles.linkButton} disabled={busyId === run.id} onClick={() => act(run, 'cancel')}>Cancel</button>
                    )}
                    {!readOnly && !isWithSlurm(run.status) && (
                      <button type="button" className={styles.linkButton} disabled={busyId === run.id} onClick={() => act(run, 'resubmit')}>Resubmit</button>
                    )}
                    {!readOnly && !isWithSlurm(run.status) && (deleteAsk === run.id
                      ? (
                        <>
                          <button type="button" className={`${styles.linkButton}`} style={{ color: 'var(--danger)' }} disabled={busyId === run.id} onClick={() => act(run, 'delete')}>Delete for good</button>
                          <button type="button" className={styles.linkButton} onClick={() => setDeleteAsk(null)}>Keep</button>
                        </>
                      )
                      : <button type="button" className={styles.linkButton} style={{ color: 'var(--danger)' }} disabled={busyId === run.id} onClick={() => setDeleteAsk(run.id)}>Delete</button>)}
                  </td>
                </tr>
              ))}
              {!table.rows.length && (
                <tr><td colSpan={data.scope === 'all' ? 8 : 7} className={styles.muted}>No runs yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default Runs;
