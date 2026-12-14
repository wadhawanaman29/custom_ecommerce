// Dashboard → Forms: storefront form entries and notification emails (replaces the old Gravity Forms screens)
import { useEffect, useState } from 'react';
import { api, custom, getToken } from '../../api';
import { useNotice, useQueryState } from '../../hooks';
import { date } from '../../format';
import {
  ListTable, Loading, Modal, Notice, PageHeader, Pagination, Postbox, SearchBox, StatusLinks, confirmDelete,
} from '../../components/ui';

const F = (p = '') => custom(`admin/forms${p}`);
const STATUS_TABS = [['active', 'Entries'], ['spam', 'Spam'], ['trash', 'Trash']];

function useForms(showNotice) {
  const [forms, setForms] = useState(null);
  const reload = () => api.get(F()).then(setForms).catch((e) => { setForms([]); showNotice('error', e.message); });
  useEffect(() => { reload(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return [forms, reload];
}

// ───────── Entries ─────────
export function FormEntries() {
  const [notice, showNotice, closeNotice] = useNotice();
  const [forms, reloadForms] = useForms(showNotice);
  const [q, setQ] = useQueryState({ form: '1', status: 'active', search: '', page: '1' });
  const [data, setData] = useState({ rows: [], total: 0, pages: 0, loading: true, error: '' });
  const [view, setView] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    setData((d) => ({ ...d, loading: true }));
    api.list(F('/entries'), { form_id: q.form, status: q.status, search: q.search, page: q.page })
      .then((r) => setData({ rows: r.data, total: r.total, pages: r.totalPages, loading: false, error: '' }))
      .catch((e) => setData({ rows: [], total: 0, pages: 0, loading: false, error: e.message }));
  };
  useEffect(load, [q.form, q.status, q.search, q.page]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!forms) return <><PageHeader title="Form Entries" /><Loading /></>;
  const form = forms.find((f) => String(f.id) === String(q.form)) || forms[0];
  if (!form) return <><PageHeader title="Form Entries" /><p className="muted">No forms.</p></>;

  const act = async (action, ids) => {
    if (action === 'delete' && !confirmDelete(ids.length === 1 ? 'this entry' : `${ids.length} entries`)) return;
    setBusy(true);
    try {
      const r = await api.post(F('/entries/bulk'), { ids, action });
      const verb = { trash: 'moved to the Trash', spam: 'marked as spam', restore: 'restored', delete: 'deleted permanently' }[action];
      showNotice('success', `${r.updated} entr${r.updated === 1 ? 'y' : 'ies'} ${verb}.`);
      setView(null);
      load();
      reloadForms();
    } catch (e) { showNotice('error', e.message); } finally { setBusy(false); }
  };

  const exportCsv = async () => {
    setBusy(true);
    try {
      const qs = new URLSearchParams({ status: q.status, search: q.search });
      const res = await fetch(`/wp-json/${F(`/${form.id}/export`)}?${qs}`, { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message || `Export failed (${res.status})`);
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || `form-${form.id}-entries.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { showNotice('error', e.message); } finally { setBusy(false); }
  };

  // First three fields as columns, like the Gravity Forms entry list
  const fieldCols = form.fields.slice(0, 3).map((c) => ({
    key: `f${c.key}`, label: c.label,
    render: (e) => { const v = (e.values.find((x) => x.key === c.key) || {}).value || ''; return v.length > 80 ? `${v.slice(0, 80)}…` : v; },
  }));
  if (!fieldCols.length) fieldCols.push({ key: 'email', label: 'Email' });
  const columns = [
    { key: 'id', label: 'Entry', width: 80, render: (e) => <button type="button" className="button-link" onClick={() => setView(e)}>#{e.id}</button> },
    { key: 'date', label: 'Date', width: 170, render: (e) => date(e.date_created, true) },
    ...fieldCols,
    { key: 'actions', label: '', width: 90, render: (e) => <button type="button" className="button button-small" onClick={() => setView(e)}>View</button> },
  ];
  const bulkActions = q.status === 'active'
    ? [{ value: 'spam', label: 'Mark as spam' }, { value: 'trash', label: 'Move to Trash' }]
    : [{ value: 'restore', label: 'Restore' }, { value: 'delete', label: 'Delete permanently' }];

  return (
    <>
      <PageHeader title="Form Entries" />
      <p className="muted">Messages sent from the storefront forms. Entries from the old site are included.</p>
      <Notice notice={notice} onClose={closeNotice} />
      <div className="tablenav">
        <div className="actions">
          <select value={form.id} onChange={(e) => setQ({ form: e.target.value, status: 'active', search: '' })} aria-label="Form">
            {forms.map((f) => <option key={f.id} value={f.id}>{f.title} ({f.counts.active}){f.in_use ? '' : ' — old site only'}</option>)}
          </select>
          <button type="button" className="button" disabled={busy || !data.total} onClick={exportCsv}>Export CSV</button>
        </div>
        <SearchBox value={q.search} onSearch={(search) => setQ({ search })} placeholder="Search entries" />
      </div>
      <StatusLinks items={STATUS_TABS.map(([value, label]) => ({ value, label, count: form.counts[value] }))} value={q.status} onChange={(status) => setQ({ status })} />
      <ListTable columns={columns} items={data.rows} loading={data.loading} error={data.error} bulkActions={bulkActions} onBulk={act}
        empty={q.search ? 'No entries match your search.' : 'No entries.'} />
      <div className="tablenav"><Pagination page={q.page} total={data.total} totalPages={data.pages} onPage={(page) => setQ({ page: String(page) })} /></div>

      {view && (
        <Modal title={`${view.form_title} — entry #${view.id}`} onClose={() => setView(null)} width={640}
          footer={(
            <>
              {view.status === 'active' ? (
                <>
                  <button type="button" className="button" disabled={busy} onClick={() => act('spam', [view.id])}>Mark as spam</button>
                  <button type="button" className="button" disabled={busy} onClick={() => act('trash', [view.id])}>Move to Trash</button>
                </>
              ) : (
                <>
                  <button type="button" className="button" disabled={busy} onClick={() => act('restore', [view.id])}>Restore</button>
                  <button type="button" className="button" disabled={busy} onClick={() => act('delete', [view.id])}>Delete permanently</button>
                </>
              )}
              <button type="button" className="button button-primary" onClick={() => setView(null)}>Close</button>
            </>
          )}>
          <table className="form-table"><tbody>
            {view.values.map((v) => (
              <tr key={v.key}>
                <th>{v.label}</th>
                <td style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {v.value ? (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.value) ? <a href={`mailto:${v.value}`}>{v.value}</a> : v.value) : <span className="muted">—</span>}
                </td>
              </tr>
            ))}
            <tr><th>Submitted</th><td>{date(view.date_created, true)}</td></tr>
            {view.ip && <tr><th>IP address</th><td>{view.ip}</td></tr>}
            <tr><th>Status</th><td>{{ active: 'Active', spam: 'Spam', trash: 'Trash' }[view.status] || view.status}</td></tr>
          </tbody></table>
        </Modal>
      )}
    </>
  );
}

// ───────── Notifications ─────────
const BLANK = { isActive: true, to: '', subject: 'New submission from {form_title}' };
function NotificationsBox({ form, onSaved, showNotice }) {
  const [list, setList] = useState(form.notifications);
  const [busy, setBusy] = useState(false);
  useEffect(() => setList(form.notifications), [form]);
  const set = (i, patch) => setList((l) => l.map((n, j) => (j === i ? { ...n, ...patch } : n)));
  const save = async (body) => {
    setBusy(true);
    try {
      await api.put(F(`/${form.id}/notifications`), body);
      showNotice('success', `${form.title}: notification settings saved.`);
      onSaved();
    } catch (e) { showNotice('error', e.message); } finally { setBusy(false); }
  };
  return (
    <Postbox title={form.title}>
      {!list.length && <p className="muted">No notification emails. Entries are still saved.</p>}
      {list.map((n, i) => (
        <table key={i} className="form-table"><tbody>
          <tr><th>Send email</th><td><label className="flex"><input type="checkbox" checked={n.isActive} onChange={(e) => set(i, { isActive: e.target.checked })} /> On</label></td></tr>
          <tr><th>Send to</th><td><input type="text" className="regular-text" value={n.to} onChange={(e) => set(i, { to: e.target.value })} placeholder="name@example.com" />
            <p className="description">Separate several addresses with commas. <code>{'{admin_email}'}</code> sends to the site's admin email (Settings → General).</p></td></tr>
          <tr><th>Subject</th><td><input type="text" className="regular-text" value={n.subject} onChange={(e) => set(i, { subject: e.target.value })} />
            <p className="description"><code>{'{form_title}'}</code> is replaced with "{form.title}". The email lists every field of the entry.</p></td></tr>
          <tr><th /><td><button type="button" className="button-link-delete" onClick={() => setList((l) => l.filter((_, j) => j !== i))}>Remove this email</button></td></tr>
        </tbody></table>
      ))}
      <div className="flex mt">
        <button type="button" className="button button-primary" disabled={busy} onClick={() => save({ notifications: list })}>Save</button>
        <button type="button" className="button" disabled={busy} onClick={() => setList((l) => [...l, { ...BLANK }])}>Add email</button>
        {form.notifications_customised && <button type="button" className="button-link" disabled={busy} onClick={() => save({ reset: true })}>Reset to the old site's settings</button>}
      </div>
    </Postbox>
  );
}

export function FormNotifications() {
  const [notice, showNotice, closeNotice] = useNotice();
  const [forms, reload] = useForms(showNotice);
  return (
    <>
      <PageHeader title="Form Notifications" />
      <p className="muted">Who gets an email when someone submits a storefront form.</p>
      <Notice notice={notice} onClose={closeNotice} />
      {!forms ? <Loading /> : forms.filter((f) => f.in_use).map((f) => <NotificationsBox key={f.id} form={f} onSaved={reload} showNotice={showNotice} />)}
    </>
  );
}
