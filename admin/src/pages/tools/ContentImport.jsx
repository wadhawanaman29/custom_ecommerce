import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, custom } from '../../api';
import { useNotice } from '../../hooks';
import { Notice, PageHeader, Postbox } from '../../components/ui';
import JobProgress from '../../components/JobProgress';

// Tools → Import WordPress file: the .xml file from WordPress → Tools → Export (any WordPress site).
// Same job as WordPress → Tools → Import → WordPress.
const ACTION = { created: ['Created', 'completed'], updated: ['Updated', 'processing'], skipped: ['Skipped', 'on-hold'], failed: ['Failed', 'failed'] };

export default function ContentImport() {
  const [notice, showNotice, closeNotice] = useNotice();
  const [file, setFile] = useState(null);
  const [updateExisting, setUpdateExisting] = useState(false);
  const [source, setSource] = useState('this');
  const [job, setJob] = useState(null);
  const [result, setResult] = useState(null);
  const [filter, setFilter] = useState('all');
  const [busy, setBusy] = useState(false);

  const run = async (dryRun) => {
    if (!file) { showNotice('error', 'Choose an .xml file first.'); return; }
    setBusy(true);
    setResult(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('update_existing', updateExisting ? '1' : '0');
      fd.append('same_site', source === 'this' ? '1' : '0');
      fd.append('dry_run', dryRun ? '1' : '0');
      setJob(await api.post(custom('admin/plugins/import/content'), fd));
    } catch (e) { showNotice('error', e.message); setBusy(false); }
  };
  const done = (j) => {
    setBusy(false);
    setResult(j.result ? { ...j.result, dryRun: /^Test/.test(j.label) } : null);
    if (j.status === 'failed') showNotice('error', j.error || 'Import failed.');
  };
  const rows = result ? result.rows.filter((r) => filter === 'all' || (filter === 'problems' ? ['failed', 'skipped'].includes(r.action) : r.action === filter)) : [];
  const editLink = (r) => (r.type === 'post' ? `/posts/${r.id}` : r.type === 'page' ? `/pages/${r.id}` : `/content/${r.type}/${r.id}`);

  return (
    <>
      <PageHeader title="Import WordPress file"><Link to="/tools/import">Import from a WordPress database instead</Link></PageHeader>
      <Notice notice={notice} onClose={closeNotice} />
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <div>
          <Postbox title="1. Choose the export file">
            <p>In WordPress go to <strong>Tools → Export</strong>, choose <em>All content</em>, <em>Posts</em>, <em>Pages</em> or a custom post type, and download the <strong>.xml</strong> file.</p>
            <p className="muted">Imports posts, pages and custom post types with their categories, tags, featured images, authors (matched by login), parent pages, comments and custom fields (ACF). Products are imported from a CSV file under <Link to="/products/import">Products → Import</Link>.</p>
            <input type="file" accept=".xml,text/xml,application/xml" onChange={(e) => { setFile(e.target.files[0] || null); setResult(null); setJob(null); }} />
          </Postbox>
          <Postbox title="2. Options">
            <p><strong>Where is the file from?</strong></p>
            <label style={{ display: 'block', marginBottom: 6 }}><input type="radio" name="src" checked={source === 'this'} onChange={() => setSource('this')} /> This site (the old gr8health WordPress) — match by ID, then by type and slug; keep IDs</label>
            <label style={{ display: 'block', marginBottom: 6 }}><input type="radio" name="src" checked={source === 'other'} onChange={() => setSource('other')} /> Another site — match by type and slug only</label>
            <p style={{ marginTop: 12 }}><label><input type="checkbox" checked={updateExisting} onChange={(e) => setUpdateExisting(e.target.checked)} /> <strong>Update existing posts and pages</strong></label></p>
            <p className="muted">{updateExisting ? 'Matching items are overwritten with the content from the file. New items are created.' : 'Items that already exist are skipped, like the WordPress importer does. Only new items are created.'}</p>
            <p className="muted">Images stay where they are hosted: a file already in the media library is reused, other images are linked by their URL.</p>
          </Postbox>
          <Postbox title="3. Run">
            <p className="muted">A test run reads the whole file and shows what would happen, without saving anything.</p>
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
              <p className="muted">{result.media} new media · {result.terms} new categories/tags/terms{result.dryRun ? '' : ` · ${result.comments} comments`}</p>
              {result.dryRun && !result.failed && <p><button type="button" className="button button-primary" disabled={busy} onClick={() => run(false)}>Looks good, import now</button></p>}
              <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Show rows">
                <option value="all">All items</option><option value="problems">Failed and skipped</option>
                <option value="created">Created</option><option value="updated">Updated</option>
              </select>
              <table className="wp-list-table" style={{ marginTop: 8 }}>
                <thead><tr><th>Type</th><th>Title</th><th>Result</th><th>Details</th></tr></thead>
                <tbody>
                  {rows.slice(0, 300).map((r, i) => (
                    <tr key={`${i}-${r.id}`}>
                      <td><code>{r.type}</code></td>
                      <td>{r.id > 0 ? <Link to={editLink(r)}>{r.title}</Link> : r.title}</td>
                      <td><span className={`status status-${ACTION[r.action][1]}`}>{ACTION[r.action][0]}</span></td>
                      <td>{r.message}</td>
                    </tr>
                  ))}
                  {!rows.length && <tr className="empty"><td colSpan={4}>Nothing to show.</td></tr>}
                </tbody>
              </table>
              {rows.length > 300 && <p className="muted">Showing the first 300 of {rows.length} items.</p>}
            </Postbox>
          )}
        </div>
      </div>
    </>
  );
}
