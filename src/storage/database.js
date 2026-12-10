/**
 * SQLite schema, queries, and state <-> database synchronisation.
 */

import { store } from '../core/store.js';
import { buildPartiesFromItems } from '../arap/credit-engine.js';
import { getDefaultAnchorDate } from '../core/dates.js';
import { persistSQLiteDatabase } from './persistence.js';
import { normalizeEntry } from '../transactions/lifecycle.js';

function queryScalar(sql, params = []) {
  if (!store.db) return null;
  const stmt = store.db.prepare(sql);
  stmt.bind(params);
  let val = null;
  if (stmt.step()) {
    const row = stmt.get();
    val = row ? row[0] : null;
  }
  stmt.free();
  return val;
}

function queryAllObjects(sql, params = []) {
  if (!store.db) return [];
  const stmt = store.db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function setSQLSetting(key, value) {
  if (!store.db) return;
  store.db.run(`INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?);`, [key, String(value)]);
}

function initSQLiteSchema() {
  if (!store.db) return;
  store.db.run(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);
  store.db.run(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      opening_balance REAL DEFAULT 0,
      period_type TEXT DEFAULT 'MONTH',
      start_date TEXT,
      num_periods INTEGER DEFAULT 12,
      liquidity_mode TEXT DEFAULT 'OPEN_PLUS_REALISED',
      currency TEXT DEFAULT 'USD',
      created_at TEXT
    );
  `);
  store.db.run(`
    CREATE TABLE IF NOT EXISTS coa (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      parent_id TEXT,
      level INTEGER DEFAULT 2,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      category TEXT,
      created_at TEXT
    );
  `);
  store.db.run(`
    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      period_index INTEGER DEFAULT 0,
      period_key TEXT,
      date TEXT,
      amount REAL DEFAULT 0,
      note TEXT,
      rating INTEGER DEFAULT 0,
      is_recurring INTEGER DEFAULT 0,
      arap_id TEXT,
      updated_at TEXT
    );
  `);
  // Lifecycle columns added to older databases without losing data
  const txCols = new Set(queryAllObjects('PRAGMA table_info(transactions);').map(r => r.name));
  [
    ['status', 'TEXT'],
    ['settled_amount', 'REAL DEFAULT 0'],
    ['actual_date', 'TEXT'],
    ['tx_ref', 'TEXT'],
    ['created_at', 'TEXT']
  ].forEach(([col, def]) => {
    if (!txCols.has(col)) store.db.run(`ALTER TABLE transactions ADD COLUMN ${col} ${def};`);
  });
  store.db.run(`
    CREATE TABLE IF NOT EXISTS fixed_assets (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      asset_tag TEXT,
      account_id TEXT,
      purchase_date TEXT,
      cost REAL DEFAULT 0,
      residual_value REAL DEFAULT 0,
      useful_life_months INTEGER DEFAULT 60,
      status TEXT DEFAULT 'ACTIVE',
      disposal_date TEXT,
      disposal_proceeds REAL DEFAULT 0,
      linked_tx_id TEXT,
      disposal_tx_id TEXT,
      notes TEXT,
      created_at TEXT
    );
  `);
  // Columns added in later versions: serial number, allocation and buyer.
  const faCols = new Set(queryAllObjects('PRAGMA table_info(fixed_assets);').map(r => r.name));
  [
    ['serial_number', 'TEXT'],
    ['allocated_to', 'TEXT'],
    ['allocation_history', 'TEXT'],
    ['buyer_name', 'TEXT'],
    ['disposal_arap_id', 'TEXT'],
    ['financing', 'TEXT']
  ].forEach(([col, def]) => {
    if (!faCols.has(col)) store.db.run(`ALTER TABLE fixed_assets ADD COLUMN ${col} ${def};`);
  });
  store.db.run(`
    CREATE TABLE IF NOT EXISTS transaction_audit_log (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      tx_id TEXT,
      tx_ref TEXT,
      action TEXT NOT NULL,
      from_status TEXT,
      to_status TEXT,
      amount REAL DEFAULT 0,
      details TEXT,
      created_at TEXT
    );
  `);
  const auditCols = new Set(queryAllObjects('PRAGMA table_info(transaction_audit_log);').map(r => r.name));
  if (!auditCols.has('actor')) store.db.run('ALTER TABLE transaction_audit_log ADD COLUMN actor TEXT;');
  store.db.run(`
    CREATE TABLE IF NOT EXISTS arap_items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      party_name TEXT NOT NULL,
      reference TEXT,
      account_id TEXT,
      total_amount REAL DEFAULT 0,
      settled_amount REAL DEFAULT 0,
      due_date TEXT,
      expected_date TEXT,
      auto_project INTEGER DEFAULT 1,
      notes TEXT,
      created_at TEXT
    );
  `);
  const arapCols = new Set(queryAllObjects('PRAGMA table_info(arap_items);').map(r => r.name));
  if (!arapCols.has('invoice_date')) store.db.run('ALTER TABLE arap_items ADD COLUMN invoice_date TEXT;');
  if (!arapCols.has('party_id')) store.db.run('ALTER TABLE arap_items ADD COLUMN party_id TEXT;');
  const txCols2 = new Set(queryAllObjects('PRAGMA table_info(transactions);').map(r => r.name));
  if (!txCols2.has('credit_id')) store.db.run('ALTER TABLE transactions ADD COLUMN credit_id TEXT;');
  store.db.run(`
    CREATE TABLE IF NOT EXISTS parties (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      address TEXT,
      notes TEXT,
      created_at TEXT
    );
  `);
  store.db.run(`
    CREATE TABLE IF NOT EXISTS party_credits (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      party_id TEXT NOT NULL,
      type TEXT NOT NULL,
      date TEXT,
      amount REAL DEFAULT 0,
      arap_id TEXT,
      tx_id TEXT,
      reference TEXT,
      notes TEXT,
      created_at TEXT
    );
  `);
  migrateFinanceCostAccounts();
}

// Finance costs: hire-purchase interest, loan interest and bank charges.
function financeCostAccounts(pid, groupCode, now) {
  const accCode = String(Number(groupCode) + 10);
  return [
    { id: `${pid}_grp_out_fin`, projectId: pid, parentId: null, level: 1, code: groupCode, name: 'Finance Costs', type: 'OUT', category: 'Level 1 Group', createdAt: now },
    { id: `${pid}_acc_out_fin`, projectId: pid, parentId: `${pid}_grp_out_fin`, level: 2, code: accCode, name: 'Interest & Finance Charges', type: 'OUT', category: 'Finance Costs', createdAt: now }
  ];
}

// Adds the Finance Costs group and account once to projects created before
// it was part of the default chart. Skips projects that already have an
// interest or finance account; never re-adds one a user has deleted.
function migrateFinanceCostAccounts() {
  const key = 'coa_finance_costs_added';
  let done = [];
  try { done = JSON.parse(queryAllObjects('SELECT value FROM settings WHERE key = ?;', [key])[0]?.value || '[]'); } catch { done = []; }
  if (!Array.isArray(done)) done = [];
  const projects = queryAllObjects('SELECT id FROM projects;').map(r => r.id);
  let changed = false;
  for (const pid of projects) {
    if (done.includes(pid)) continue;
    const rows = queryAllObjects('SELECT id, code, name, type, level FROM coa WHERE project_id = ?;', [pid]);
    if (!rows.length) continue; // empty chart: the full default chart is added later
    const has = rows.some(r => r.type === 'OUT' && Number(r.level) === 2 && /interest|financ/i.test(r.name));
    if (!has && !rows.some(r => r.id === `${pid}_grp_out_fin` || r.id === `${pid}_acc_out_fin`)) {
      const used = new Set(rows.map(r => String(r.code)));
      let g = 7000;
      while ((used.has(String(g)) || used.has(String(g + 10))) && g < 9900) g += 100;
      for (const a of financeCostAccounts(pid, String(g), new Date().toISOString())) {
        store.db.run('INSERT INTO coa (id, project_id, parent_id, level, code, name, type, category, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);',
          [a.id, pid, a.parentId, a.level, a.code, a.name, a.type, a.category, a.createdAt]);
      }
    }
    done.push(pid);
    changed = true;
  }
  if (changed) setSQLSetting(key, JSON.stringify(done));
}

// A project saved after start-up already has the current default chart (or
// was migrated), so a finance account deleted later is never re-added.
function markFinanceCostsDone(pid) {
  if (!pid) return;
  const key = 'coa_finance_costs_added';
  let done = [];
  try { done = JSON.parse(queryAllObjects('SELECT value FROM settings WHERE key = ?;', [key])[0]?.value || '[]'); } catch { done = []; }
  if (!Array.isArray(done)) done = [];
  if (!done.includes(pid)) setSQLSetting(key, JSON.stringify([...done, pid]));
}

function buildStandardTwoLevelCOA(projectId) {
  const now = new Date().toISOString();
  const pid = projectId || 'proj_default';
  return [
    // Level 1 Cash-In Groups
    { id: `${pid}_grp_in_1`, projectId: pid, parentId: null, level: 1, code: '4000', name: 'Operating Revenues', type: 'IN', category: 'Level 1 Group', createdAt: now },
    { id: `${pid}_grp_in_2`, projectId: pid, parentId: null, level: 1, code: '4500', name: 'Other Receipts & Funding', type: 'IN', category: 'Level 1 Group', createdAt: now },
    // Level 2 Cash-In Sub-Accounts
    { id: `${pid}_acc_in_1`, projectId: pid, parentId: `${pid}_grp_in_1`, level: 2, code: '4010', name: 'Product & Subscription Sales', type: 'IN', category: 'Operating Revenues', createdAt: now },
    { id: `${pid}_acc_in_2`, projectId: pid, parentId: `${pid}_grp_in_1`, level: 2, code: '4020', name: 'Consulting & Service Retainers', type: 'IN', category: 'Operating Revenues', createdAt: now },
    { id: `${pid}_acc_in_3`, projectId: pid, parentId: `${pid}_grp_in_2`, level: 2, code: '4510', name: 'Grants, Rebates & Capital Injections', type: 'IN', category: 'Other Receipts & Funding', createdAt: now },

    // Level 1 OpEx Groups
    { id: `${pid}_grp_out_1`, projectId: pid, parentId: null, level: 1, code: '5000', name: 'Direct Cost of Delivery', type: 'OUT', category: 'Level 1 Group', createdAt: now },
    { id: `${pid}_grp_out_2`, projectId: pid, parentId: null, level: 1, code: '6000', name: 'Payroll & Operating Overhead', type: 'OUT', category: 'Level 1 Group', createdAt: now },
    // Level 2 OpEx Sub-Accounts
    { id: `${pid}_acc_out_1`, projectId: pid, parentId: `${pid}_grp_out_1`, level: 2, code: '5010', name: 'Supplier Inventory & Fulfillment', type: 'OUT', category: 'Direct Cost of Delivery', createdAt: now },
    { id: `${pid}_acc_out_2`, projectId: pid, parentId: `${pid}_grp_out_1`, level: 2, code: '5020', name: 'Cloud Hosting & Payment Fees', type: 'OUT', category: 'Direct Cost of Delivery', createdAt: now },
    { id: `${pid}_acc_out_3`, projectId: pid, parentId: `${pid}_grp_out_2`, level: 2, code: '6010', name: 'Salaries, Wages & Benefits', type: 'OUT', category: 'Payroll & Operating Overhead', createdAt: now },
    { id: `${pid}_acc_out_4`, projectId: pid, parentId: `${pid}_grp_out_2`, level: 2, code: '6020', name: 'Rent, Utilities & Admin', type: 'OUT', category: 'Payroll & Operating Overhead', createdAt: now },
    { id: `${pid}_acc_out_5`, projectId: pid, parentId: `${pid}_grp_out_2`, level: 2, code: '6030', name: 'Sales & Marketing Spend', type: 'OUT', category: 'Payroll & Operating Overhead', createdAt: now },
    ...financeCostAccounts(pid, '7000', now),

    // Level 1 CAPEX Groups
    { id: `${pid}_grp_cap_1`, projectId: pid, parentId: null, level: 1, code: '1500', name: 'Equipment, Hardware & Fleet', type: 'CAPEX', category: 'Level 1 Group', createdAt: now },
    { id: `${pid}_grp_cap_2`, projectId: pid, parentId: null, level: 1, code: '1600', name: 'Property, Fit-Out & Intangibles', type: 'CAPEX', category: 'Level 1 Group', createdAt: now },
    // Level 2 CAPEX Sub-Accounts
    { id: `${pid}_acc_cap_1`, projectId: pid, parentId: `${pid}_grp_cap_1`, level: 2, code: '1510', name: 'IT Hardware & Servers', type: 'CAPEX', category: 'Equipment, Hardware & Fleet', createdAt: now },
    { id: `${pid}_acc_cap_2`, projectId: pid, parentId: `${pid}_grp_cap_1`, level: 2, code: '1520', name: 'Machinery & Vehicles', type: 'CAPEX', category: 'Equipment, Hardware & Fleet', createdAt: now },
    { id: `${pid}_acc_cap_3`, projectId: pid, parentId: `${pid}_grp_cap_2`, level: 2, code: '1610', name: 'Leasehold & Office Fit-Out', type: 'CAPEX', category: 'Property, Fit-Out & Intangibles', createdAt: now },
    { id: `${pid}_acc_cap_4`, projectId: pid, parentId: `${pid}_grp_cap_2`, level: 2, code: '1620', name: 'Capitalized R&D / IP Licenses', type: 'CAPEX', category: 'Property, Fit-Out & Intangibles', createdAt: now }
  ];
}

function buildInitialCleanState() {
  const anchorDate = getDefaultAnchorDate();
  const defaultProj = {
    id: 'proj_default',
    name: 'Primary Operations',
    description: 'Default business cashflow projection',
    openingBalance: 0,
    granularity: 'MONTH',
    anchorDate,
    periodCount: 12,
    liquidityMode: 'OPEN_PLUS_REALISED',
    currency: 'USD',
    createdAt: new Date().toISOString()
  };
  return {
    ...store.state,
    activeProjectId: 'proj_default',
    projects: [defaultProj],
    granularity: 'MONTH',
    anchorDate,
    periodCount: 12,
    liquidityMode: 'OPEN_PLUS_REALISED',
    initialOpeningBalance: 0,
    currency: 'USD',
    accounts: buildStandardTwoLevelCOA('proj_default'),
    entries: [],
    arapItems: [],
    fixedAssets: [],
    parties: [],
    partyCredits: []
  };
}

async function writeStateToSQLite() {
  if (!store.db) return;
  store.db.run('BEGIN TRANSACTION;');
  try {
    const activeIdx = store.state.projects.findIndex(p => p.id === store.state.activeProjectId);
    if (activeIdx !== -1) {
      store.state.projects[activeIdx] = {
        ...store.state.projects[activeIdx],
        openingBalance: Number(store.state.initialOpeningBalance) || 0,
        granularity: store.state.granularity,
        anchorDate: store.state.anchorDate,
        periodCount: Number(store.state.periodCount) || 12,
        liquidityMode: store.state.liquidityMode,
        currency: store.state.currency || 'USD'
      };
    }

    setSQLSetting('active_project_id', store.state.activeProjectId);

    for (const p of store.state.projects) {
      store.db.run(
        `INSERT OR REPLACE INTO projects (id, name, description, opening_balance, period_type, start_date, num_periods, liquidity_mode, currency, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [p.id, p.name, p.description || '', Number(p.openingBalance) || 0, p.granularity || 'MONTH', p.anchorDate || getDefaultAnchorDate(), Number(p.periodCount) || 12, p.liquidityMode || 'OPEN_PLUS_REALISED', p.currency || 'USD', p.createdAt || new Date().toISOString()]
      );
    }

    store.db.run('DELETE FROM coa WHERE project_id = ?;', [store.state.activeProjectId]);
    for (const a of store.state.accounts) {
      store.db.run(
        `INSERT INTO coa (id, project_id, parent_id, level, code, name, type, category, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [a.id, store.state.activeProjectId, a.parentId || null, Number(a.level) || 2, a.code, a.name, a.type, a.category || '', a.createdAt || new Date().toISOString()]
      );
    }

    store.db.run('DELETE FROM transactions WHERE project_id = ?;', [store.state.activeProjectId]);
    store.state.entries = store.state.entries.map(normalizeEntry);
    for (const e of store.state.entries) {
      store.db.run(
        `INSERT INTO transactions (id, project_id, account_id, period_index, period_key, date, amount, note, rating, is_recurring, arap_id, updated_at, status, settled_amount, actual_date, tx_ref, created_at, credit_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [e.id, store.state.activeProjectId, e.accountId, Number(e.periodIndex) || 0, e.periodKey || e.date || '', e.date || e.periodKey || '', Number(e.amount) || 0, e.note || '', Number(e.rating) || 0, e.isRecurring ? 1 : 0, e.arapId || null, e.updatedAt || new Date().toISOString(), e.status, Number(e.settledAmount) || 0, e.actualDate || '', e.txRef, e.createdAt, e.creditId || null]
      );
    }

    store.db.run('DELETE FROM arap_items WHERE project_id = ?;', [store.state.activeProjectId]);
    for (const item of store.state.arapItems) {
      store.db.run(
        `INSERT INTO arap_items (id, project_id, kind, party_name, reference, account_id, total_amount, settled_amount, due_date, expected_date, auto_project, notes, created_at, invoice_date, party_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [item.id, store.state.activeProjectId, item.kind, item.partyName, item.reference || '', item.accountId || '', Number(item.totalAmount) || 0, Number(item.settledAmount) || 0, item.dueDate || '', item.expectedDate || '', item.autoProject ? 1 : 0, item.notes || '', item.createdAt || new Date().toISOString(), item.invoiceDate || '', item.partyId || null]
      );
    }

    store.db.run('DELETE FROM parties WHERE project_id = ?;', [store.state.activeProjectId]);
    for (const pt of (store.state.parties || [])) {
      store.db.run(
        `INSERT INTO parties (id, project_id, kind, name, phone, email, address, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [pt.id, store.state.activeProjectId, pt.kind, pt.name, pt.phone || '', pt.email || '', pt.address || '', pt.notes || '', pt.createdAt || new Date().toISOString()]
      );
    }

    store.db.run('DELETE FROM party_credits WHERE project_id = ?;', [store.state.activeProjectId]);
    for (const c of (store.state.partyCredits || [])) {
      store.db.run(
        `INSERT INTO party_credits (id, project_id, party_id, type, date, amount, arap_id, tx_id, reference, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [c.id, store.state.activeProjectId, c.partyId, c.type, c.date || '', Number(c.amount) || 0, c.arapId || '', c.txId || '', c.reference || '', c.notes || '', c.createdAt || new Date().toISOString()]
      );
    }

    store.db.run('DELETE FROM fixed_assets WHERE project_id = ?;', [store.state.activeProjectId]);
    for (const fa of (store.state.fixedAssets || [])) {
      store.db.run(
        `INSERT INTO fixed_assets (id, project_id, name, asset_tag, account_id, purchase_date, cost, residual_value, useful_life_months, status, disposal_date, disposal_proceeds, linked_tx_id, disposal_tx_id, notes, created_at, serial_number, allocated_to, allocation_history, buyer_name, disposal_arap_id, financing)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [fa.id, store.state.activeProjectId, fa.name, fa.assetTag || '', fa.accountId || '', fa.purchaseDate || '', Number(fa.cost) || 0, Number(fa.residualValue) || 0, Number(fa.usefulLifeMonths) || 60, fa.status || 'ACTIVE', fa.disposalDate || '', Number(fa.disposalProceeds) || 0, fa.linkedTxId || '', fa.disposalTxId || '', fa.notes || '', fa.createdAt || new Date().toISOString(),
          fa.serialNumber || '', fa.allocatedTo || '', JSON.stringify(fa.allocationHistory || []), fa.buyerName || '', fa.disposalArapId || '', fa.financing ? JSON.stringify(fa.financing) : '']
      );
    }

    markFinanceCostsDone(store.state.activeProjectId);
    store.db.run('COMMIT;');
    await persistSQLiteDatabase();
  } catch (err) {
    store.db.run('ROLLBACK;');
    console.error('SQLite write error:', err);
  }
}


// Row mappers shared by the active-project load and loadProjectDataset().
function map_coaRow(r) {
  return ({
    id: r.id,
    projectId: r.project_id,
    parentId: r.parent_id || null,
    level: Number(r.level) || 2,
    code: r.code,
    name: r.name,
    type: r.type,
    category: r.category || '',
    createdAt: r.created_at || ''
  });
}

function map_txRow(r) {
  return normalizeEntry({
    id: r.id,
    projectId: r.project_id,
    accountId: r.account_id,
    periodIndex: Number(r.period_index) || 0,
    periodKey: r.period_key || r.date || '',
    date: r.date || r.period_key || '',
    amount: Number(r.amount) || 0,
    note: r.note || '',
    rating: Number(r.rating) || 0,
    isRecurring: Number(r.is_recurring) || 0,
    arapId: r.arap_id || null,
    creditId: r.credit_id || null,
    updatedAt: r.updated_at || '',
    status: r.status || '',
    settledAmount: Number(r.settled_amount) || 0,
    actualDate: r.actual_date || '',
    txRef: r.tx_ref || '',
    createdAt: r.created_at || ''
  });
}

function map_arapRow(r) {
  return ({
    id: r.id,
    projectId: r.project_id,
    kind: r.kind,
    partyName: r.party_name,
    reference: r.reference || '',
    accountId: r.account_id || '',
    totalAmount: Number(r.total_amount) || 0,
    settledAmount: Number(r.settled_amount) || 0,
    dueDate: r.due_date || '',
    expectedDate: r.expected_date || '',
    autoProject: Number(r.auto_project) === 1,
    notes: r.notes || '',
    createdAt: r.created_at || '',
    invoiceDate: r.invoice_date || (r.created_at ? String(r.created_at).slice(0, 10) : ''),
    partyId: r.party_id || ''
  });
}

function map_partyRow(r) {
  return ({
    id: r.id, projectId: r.project_id, kind: r.kind, name: r.name,
    phone: r.phone || '', email: r.email || '', address: r.address || '', notes: r.notes || '',
    createdAt: r.created_at || ''
  });
}

function map_creditRow(r) {
  return ({
    id: r.id, projectId: r.project_id, partyId: r.party_id, type: r.type, date: r.date || '',
    amount: Number(r.amount) || 0, arapId: r.arap_id || '', txId: r.tx_id || '',
    reference: r.reference || '', notes: r.notes || '', createdAt: r.created_at || ''
  });
}

function map_faRow(r) {
  return ({
    id: r.id,
    projectId: r.project_id,
    name: r.name,
    assetTag: r.asset_tag || '',
    accountId: r.account_id || '',
    purchaseDate: r.purchase_date || '',
    cost: Number(r.cost) || 0,
    residualValue: Number(r.residual_value) || 0,
    usefulLifeMonths: Math.max(1, Number(r.useful_life_months) || 60),
    status: r.status === 'DISPOSED' ? 'DISPOSED' : 'ACTIVE',
    disposalDate: r.disposal_date || '',
    disposalProceeds: Number(r.disposal_proceeds) || 0,
    linkedTxId: r.linked_tx_id || '',
    disposalTxId: r.disposal_tx_id || '',
    notes: r.notes || '',
    createdAt: r.created_at || '',
    serialNumber: r.serial_number || '',
    allocatedTo: r.allocated_to || '',
    allocationHistory: parseAllocationHistory(r.allocation_history),
    buyerName: r.buyer_name || '',
    disposalArapId: r.disposal_arap_id || '',
    financing: parseFinancing(r.financing)
  });
}

// Any project's data, for reports that cover other or several projects.
// The active project comes from memory (it may have unsaved edits); others
// are read from the database.
function loadProjectDataset(pid) {
  const project = (store.state.projects || []).find(p => p.id === pid);
  if (!project) return null;
  if (pid === store.state.activeProjectId) {
    return {
      project: { ...project, openingBalance: Number(store.state.initialOpeningBalance) || 0, currency: store.state.currency, anchorDate: store.state.anchorDate },
      accounts: store.state.accounts, entries: store.state.entries,
      arapItems: store.state.arapItems || [], fixedAssets: store.state.fixedAssets || [],
      parties: store.state.parties || [], partyCredits: store.state.partyCredits || []
    };
  }
  if (!store.db) return null;
  return {
    project,
    accounts: queryAllObjects('SELECT * FROM coa WHERE project_id = ? ORDER BY code ASC;', [pid]).map(map_coaRow),
    entries: queryAllObjects('SELECT * FROM transactions WHERE project_id = ?;', [pid]).map(map_txRow),
    arapItems: queryAllObjects('SELECT * FROM arap_items WHERE project_id = ? ORDER BY due_date ASC;', [pid]).map(map_arapRow),
    fixedAssets: queryAllObjects('SELECT * FROM fixed_assets WHERE project_id = ? ORDER BY purchase_date ASC;', [pid]).map(map_faRow),
    parties: queryAllObjects('SELECT * FROM parties WHERE project_id = ? ORDER BY name ASC;', [pid]).map(map_partyRow),
    partyCredits: queryAllObjects('SELECT * FROM party_credits WHERE project_id = ? ORDER BY date ASC, created_at ASC;', [pid]).map(map_creditRow)
  };
}

function syncStateFromSQLite() {
  if (!store.db) return;
  const projRows = queryAllObjects('SELECT * FROM projects ORDER BY created_at ASC;');
  store.state.projects = projRows.map(r => ({
    id: r.id,
    name: r.name,
    description: r.description || '',
    openingBalance: Number(r.opening_balance) || 0,
    granularity: r.period_type || 'MONTH',
    anchorDate: r.start_date || getDefaultAnchorDate(),
    periodCount: Math.max(1, Math.min(60, Number(r.num_periods) || 12)),
    liquidityMode: r.liquidity_mode || 'OPEN_PLUS_REALISED',
    currency: r.currency || 'USD',
    createdAt: r.created_at || ''
  }));

  let activeId = queryScalar(`SELECT value FROM settings WHERE key = 'active_project_id';`);
  if (!activeId || !store.state.projects.some(p => p.id === activeId)) {
    activeId = store.state.projects[0]?.id || 'proj_default';
  }
  store.state.activeProjectId = activeId;

  const activeProj = store.state.projects.find(p => p.id === activeId) || store.state.projects[0];
  if (activeProj) {
    store.state.initialOpeningBalance = Number(activeProj.openingBalance) || 0;
    store.state.granularity = activeProj.granularity || 'MONTH';
    store.state.anchorDate = activeProj.anchorDate || getDefaultAnchorDate();
    store.state.periodCount = Math.max(1, Math.min(60, Number(activeProj.periodCount) || 12));
    store.state.liquidityMode = activeProj.liquidityMode || 'OPEN_PLUS_REALISED';
    store.state.currency = activeProj.currency || 'USD';
  }

  const coaRows = queryAllObjects('SELECT * FROM coa WHERE project_id = ? ORDER BY code ASC;', [activeId]);
  store.state.accounts = coaRows.map(map_coaRow);

  const txRows = queryAllObjects('SELECT * FROM transactions WHERE project_id = ?;', [activeId]);
  store.state.entries = txRows.map(map_txRow);

  const arapRows = queryAllObjects('SELECT * FROM arap_items WHERE project_id = ? ORDER BY due_date ASC;', [activeId]);
  store.state.arapItems = arapRows.map(map_arapRow);

  const faRows = queryAllObjects('SELECT * FROM fixed_assets WHERE project_id = ? ORDER BY purchase_date ASC;', [activeId]);
  store.state.fixedAssets = faRows.map(map_faRow);

  store.state.parties = queryAllObjects('SELECT * FROM parties WHERE project_id = ? ORDER BY name ASC;', [activeId]).map(map_partyRow);
  store.state.partyCredits = queryAllObjects('SELECT * FROM party_credits WHERE project_id = ? ORDER BY date ASC, created_at ASC;', [activeId]).map(map_creditRow);
  migratePartiesForActiveProject();
}

// Gives every debtor/creditor item of the active project a customer or
// supplier from the list, creating list entries from the names on the
// invoices. A no-op once every item has one; never deletes anything.
function migratePartiesForActiveProject() {
  const pid = store.state.activeProjectId;
  const res = buildPartiesFromItems(store.state.arapItems, store.state.parties, pid);
  const changed = res.arapItems.filter((it, i) => it !== store.state.arapItems[i]);
  if (!res.created && !changed.length) return;
  for (const pt of res.parties.slice(store.state.parties.length)) {
    store.db.run(`INSERT OR REPLACE INTO parties (id, project_id, kind, name, phone, email, address, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [pt.id, pid, pt.kind, pt.name, '', '', '', '', pt.createdAt]);
  }
  for (const it of changed) store.db.run('UPDATE arap_items SET party_id = ? WHERE id = ?;', [it.partyId, it.id]);
  store.state.parties = res.parties;
  store.state.arapItems = res.arapItems;
}

function parseFinancing(text) {
  if (!text) return null;
  try {
    const f = JSON.parse(text);
    return f && typeof f === 'object' ? f : null;
  } catch { return null; }
}

function parseAllocationHistory(text) {
  if (!text) return [];
  try {
    const list = JSON.parse(text);
    return Array.isArray(list) ? list.filter(h => h && typeof h === 'object') : [];
  } catch (e) {
    return [];
  }
}

async function saveState() {
  await writeStateToSQLite();
}

export {
  loadProjectDataset,
  buildInitialCleanState,
  buildStandardTwoLevelCOA,
  initSQLiteSchema,
  queryAllObjects,
  queryScalar,
  saveState,
  setSQLSetting,
  syncStateFromSQLite,
  writeStateToSQLite
};
