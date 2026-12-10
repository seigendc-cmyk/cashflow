/**
 * Shared mutable application state.
 */

/** Mutable application state shared by all modules. */
export const store = {
  SQL: null,
  db: null,
  lastSavedAt: null,
  popoverHideTimer: null,
  activePopoverContext: null,
  activeARAPTab: 'DEBTOR',
  activeReportTab: 'CASH_BANK',
  highlightedViolationCell: null,
  state: {
    activeProjectId: 'proj_default',
    projects: [],
    granularity: 'MONTH',
    anchorDate: '',
    periodCount: 12,
    liquidityMode: 'OPEN_PLUS_REALISED',
    initialOpeningBalance: 0,
    currency: 'USD',
    showZeros: true,
    sectionsExpanded: { IN: true, OUT: true, CAPEX: true },
    collapsedGroups: {},
    accounts: [],
    entries: [],
    arapItems: [],
    fixedAssets: [],
    parties: [],
    partyCredits: []
  },
  memoryAuditLog: null,
  noticeTimer: null,
  saveSeq: null,
  lastSlotIndex: null,
  saveInFlight: null,
  saveQueued: null,
  legacyCopiesCleared: null,
  storageLoadReport: null,
  idbConnection: null,
  appSettings: null,
  staffRoles: null,
  staffUsers: null,
  staffRecoveryHash: null,
  currentUser: null,
  settingsTab: null,
  staffUi: null,
  signInFailures: null,
  signInBlockedUntil: null,
  lastActivityAt: null,
  guardsInstalled: null,
  permRaf: null,
  expandedAssetId: null,
  registerView: null
};

const IDB_DB_NAME = 'LedgerFlowSQLiteStore';
const IDB_STORE_NAME = 'sqlite_files';
const IDB_RECORD_KEY = 'primary_ledger_db_v2';
const LS_FALLBACK_KEY = 'ledgerflow_sqlite_base64_v2';

export {
  IDB_DB_NAME,
  IDB_RECORD_KEY,
  IDB_STORE_NAME,
  LS_FALLBACK_KEY
};
