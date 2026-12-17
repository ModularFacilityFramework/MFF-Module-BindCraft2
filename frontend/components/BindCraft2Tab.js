// Top-level component registered via registerDashboardTab in ../index.js.
// coreApi renders whatever gets registered as `<entry.component />` with
// zero props and no routing - so switching between the pages below is plain
// React state, remembered per user (usePageState.js), not real routes.
//
// No page-level heading here on purpose: this already renders as a labeled tab
// inside Dashboard's own tab bar (manifest.label), plus a matching sidebar
// button (sidebarEntry: true) - core's module UI guide is explicit that a module
// shouldn't add a second title on top of either.
//
// Who sees this module and which of its pages is core's call alone, never this
// module's: coreApi.useModuleAccess answers for the logged-in user (see
// docs/MFF-Core_module-core-api.md), against the pages declared in
// module.manifest.json. Admins set it in core's Access screen.
import React from 'react';
import { usePageState } from '../usePageState';
import { Help } from '../help';
import NewCampaign from './NewCampaign';
import Runs from './Runs';
import Setup from './Setup';
import manifest from '../../module.manifest.json';
import styles from '../styles/BindCraft2Tab.module.css';

const TABS = [
  { key: 'new', label: 'New campaign' },
  { key: 'runs', label: 'Runs' },
  { key: 'setup', label: 'Setup' }
];

function BindCraft2Tab({ coreApi }) {
  // pages is null when nothing is restricted (every declared page shows),
  // otherwise the page keys this user may see.
  const access = coreApi.useModuleAccess(manifest.id);
  const { loading, visible, pages } = access;
  const [activeTab, setActiveTab] = usePageState(coreApi, 'tab', null, v => v === null || TABS.some(t => t.key === v));
  // The open run of the Runs page, kept here so that making a campaign can open it.
  const [openRun, setOpenRun] = usePageState(coreApi, 'runs.open', null, v => v === null || Number.isInteger(v));

  if (loading) return <div className={styles.loading}>Loading...</div>;

  const visibleTabs = visible ? TABS.filter(tab => pages === null || pages.includes(tab.key)) : [];
  // Opens on Runs (what people come back to) whenever they can see it.
  const currentTab = visibleTabs.find(t => t.key === activeTab)
    || visibleTabs.find(t => t.key === 'runs')
    || visibleTabs[0];
  // Core normally doesn't mount a module it denies, but a failed lookup also
  // lands here (useModuleAccess fails closed). Say so instead of a blank page.
  if (!currentTab) return <div className={styles.loading}>No BindCraft2 pages are available to you.</div>;

  // Whether this person may change things on a page, or only read it (core
  // v0.1.328). The server checks it again.
  const may = key => typeof access.canWrite !== 'function' || access.canWrite(key);
  const has = key => visibleTabs.some(t => t.key === key);

  return (
    <div>
      <div className={styles.tabBar}>
        {visibleTabs.map(tab => (
          <button
            key={tab.key}
            type="button"
            className={tab.key === currentTab.key ? `${styles.tabButton} ${styles.tabButtonActive}` : styles.tabButton}
            onClick={() => setActiveTab(tab.key)}
          >
            {tab.label}
          </button>
        ))}
        <Help coreApi={coreApi} page={currentTab.key} label={`${currentTab.label} help`} />
      </div>
      <div className={styles.content}>
        {currentTab.key === 'new' && (
          <NewCampaign
            coreApi={coreApi}
            readOnly={!may('new')}
            onCreated={run => {
              if (!has('runs')) return;
              setOpenRun(run.id);
              setActiveTab('runs');
            }}
          />
        )}
        {currentTab.key === 'runs' && (
          <Runs coreApi={coreApi} readOnly={!may('runs')} openRun={openRun} setOpenRun={setOpenRun} />
        )}
        {currentTab.key === 'setup' && <Setup coreApi={coreApi} readOnly={!may('setup')} />}
      </div>
    </div>
  );
}

export default BindCraft2Tab;
