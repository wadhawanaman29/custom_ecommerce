import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, custom } from '../../api';
import { useNotice } from '../../hooks';
import { Notice, PageHeader, Postbox } from '../../components/ui';
import JobProgress from '../../components/JobProgress';

// Products → Import: the CSV from WooCommerce → Products → Export (any WooCommerce site), or from
// this dashboard's Products → Export. Same rules as WooCommerce's own product importer.
const ACTION = { created: ['Created', 'completed'], updated: ['Updated', 'processing'], skipped: ['Skipped', 'on-hold'], failed: ['Failed', 'failed'] };

export default function ProductImport() {
  const [notice, showNotice, closeNotice] = useNotice();
  const [file, setFile] = useState(null);
  const [updateExisting, setUpdateExisting] = useState(false);
  const [source, setSource] = useState('this');
  const [job, setJob] = useState(null);
  const [result, setResult] = useState(null);
  const [filter, setFilter] = useState('problems');
  const [busy, setBusy] = useState(false);

  const run = async (dryRun) => {
    if (!file) { showNotice('error', 'Choose a CSV file first.'); return; }
    setBusy(true);
    setResult(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('update_existing', updateExisting ? '1' : '0');
      fd.append('sku_only', source === 'other' ? '1' : '0');
      fd.append('dry_run', dryRun ? '1' : '0');
      setJob(await api.post(custom('admin/plugins/import/products'), fd));
    } catch (e) { showNotice('error', e.message); setBusy(false); }
  };
  const done = (j) => {
    setBusy(false);
    setResult(j.result ? { ...j.result, dryRun: /^Test/.test(j.label) } : null);
    if (j.status === 'failed') showNotice('error', j.error || 'Import failed.');
  };
  const rows = result ? result.rows.filter((r) => filter === 'all' || (filter === 'problems' ? ['failed', 'skipped'].includes(r.action) : r.action === filter)) : [];

  return (
    <>
      <PageHeader title="Import products"><Link to="/products">Back to products</Link></PageHeader>
      <Notice notice={notice} onClose={closeNotice} />
      <div className="grid-2" style={{ alignItems: "start" }}>
        <div>
          <Postbox title="1. Choose a CSV file">
            <p>Use the file from <strong>WooCommerce → Products → Export</strong> on any WooCommerce site, or from <strong>Products → Export</strong> here. You can edit it in Excel first; save it as <em>CSV UTF-8</em>.</p>
            <input type="file" accept=".csv,text/csv" onChange={(e) => { setFile(e.target.files[0] || null); setResult(null); setJob(null); }} />
          </Postbox>
          <Postbox title="2. Options">
            <p><strong>Where is the file from?</strong></p>
            <label style={{ display: "block", marginBottom: 6 }}><input type="radio" name="src" checked={source === 'this'} onChange={() => setSource('this')} /> This store (exported here, or from the old gr8health WordPress) — match products by ID, then SKU</label>
            <label style={{ display: "block", marginBottom: 6 }}><input type="radio" name="src" checked={source === 'other'} onChange={() => setSource('other')} /> Another store — ignore its IDs, match by SKU only</label>
            <p style={{ marginTop: 12 }}>
              <label><input type="checkbox" checked={updateExisting} onChange={(e) => setUpdateExisting(e.target.checked)} /> <strong>Update existing products</strong></label>
            </p>
            <p className="muted">{updateExisting
              ? 'Products that match are updated with the columns in the file (columns not in the file stay as they are). Rows that match nothing are created.'
              : 'Products that already exist are skipped. Only new products are created.'}</p>
          </Postbox>
          <Postbox title="3. Run">
            <p className="muted">A test run checks every row and shows what would happen, without saving anything.</p>
            <div className="flex">
              <button type="button" className="button" disabled={busy || !file} onClick={() => run(true)}>Test run</button>
              <button type="button" className="button button-primary" disabled={busy || !file} onClick={() => run(false)}>Import</button>
            </div>
          </Postbox>
        </div>
        <div>
          {job && <JobProgress job={job} onDone={done} />}
          {result && (
            <Postbox title={result.dryRun ? 'Test run result (nothing saved)' : 'Import result'}>
              <p>
                <span className="status status-completed">{result.created} {result.dryRun ? 'to create' : 'created'}</span>{' '}
                <span className="status status-processing">{result.updated} {result.dryRun ? 'to update' : 'updated'}</span>{' '}
                <span className="status status-on-hold">{result.skipped} skipped</span>{' '}
                <span className="status status-failed">{result.failed} failed</span>
              </p>
              {result.termsCreated && Object.values(result.termsCreated).some(Boolean) && (
                <p className="muted">{result.dryRun ? 'Would also create' : 'Also created'}: {Object.entries(result.termsCreated).filter(([, n]) => n).map(([k, n]) => `${n} ${k.replace(/([A-Z])/g, ' $1').toLowerCase()}`).join(', ')}</p>
              )}
              {result.dryRun && !result.failed && <p><button type="button" className="button button-primary" disabled={busy} onClick={() => run(false)}>Looks good, import now</button></p>}
              <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Show rows">
                <option value="problems">Failed and skipped</option><option value="all">All rows</option>
                <option value="created">Created</option><option value="updated">Updated</option>
              </select>
              <table className="wp-list-table" style={{ marginTop: 8 }}>
                <thead><tr><th>Row</th><th>Product</th><th>Result</th><th>Details</th></tr></thead>
                <tbody>
                  {rows.slice(0, 300).map((r) => (
                    <tr key={`${r.line}-${r.action}`}>
                      <td>{r.line}</td>
                      <td>{r.id ? <Link to={`/products/${r.id}`}>{r.name || `#${r.id}`}</Link> : r.name}</td>
                      <td><span className={`status status-${ACTION[r.action][1]}`}>{ACTION[r.action][0]}</span></td>
                      <td>{r.message}</td>
                    </tr>
                  ))}
                  {!rows.length && <tr className="empty"><td colSpan={4}>Nothing to show.</td></tr>}
                </tbody>
              </table>
              {rows.length > 300 && <p className="muted">Showing the first 300 of {rows.length} rows.</p>}
            </Postbox>
          )}
        </div>
      </div>
    </>
  );
}
