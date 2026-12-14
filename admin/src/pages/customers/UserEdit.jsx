import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, wc, wp } from '../../api';
import { useNotice } from '../../hooks';
import { date, price } from '../../format';
import { useContentTypes } from '../../contentTypes';
import { FieldGroups, groupsFor } from '../../components/fields';
import { Loading, Notice, PageHeader, Postbox } from '../../components/ui';
import { actionLabel, metaValue, useTierNames, userPoints, userTierName } from '../../rewards';

// User meta shown in its own box elsewhere, or internal (sessions, reset keys, carts, plugin state)
const HIDDEN_META = /^(_|acf:|gr8_|referral_|referred_by$|session_tokens$|activation_code$|wp_|billing_|shipping_|first_name$|last_name$|nickname$|description$|rich_editing$|syntax_highlighting$|comment_shortcuts$|admin_color$|use_ssl$|show_admin_bar_front$|locale$|dismissed_wp_pointers$|show_welcome_panel$|last_update$|paying_customer$)/;
const showValue = (v) => {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};
const yesNo = (v) => (v === true || v === 1 || v === '1' || v === 'yes' || v === 'true' ? 'Yes' : v === '' || v === undefined || v === null ? '—' : 'No');

// Summary of the account (read-only): ID, registration, orders, activation, and any other stored user data
function DetailsBox({ u }) {
  const [open, setOpen] = useState(false);
  const other = (u.meta_data || []).filter((m) => m.key && !HIDDEN_META.test(m.key));
  return (
    <Postbox title="User details">
      <table className="form-table"><tbody>
        <tr><th>User ID</th><td>{u.id}</td></tr>
        <tr><th>Registered</th><td>{date(u.date_created, true)}</td></tr>
        <tr><th>Last updated</th><td>{date(u.date_modified, true)}</td></tr>
        <tr><th>Orders</th><td>{u.orders_count ?? '—'}{u.orders_count ? <> · <Link to={`/orders?customer=${u.id}`}>View orders</Link></> : null}</td></tr>
        <tr><th>Total spent</th><td>{u.total_spent !== undefined ? price(u.total_spent) : '—'} <span className="description">Processing and completed orders.</span></td></tr>
        <tr><th>Last order</th><td>{u.last_order ? <><Link to={`/orders/${u.last_order.id}`}>#{u.last_order.id}</Link> · {date(u.last_order.date, true)}</> : '—'}</td></tr>
        <tr><th>Paying customer</th><td>{u.is_paying_customer ? 'Yes' : 'No'}</td></tr>
        <tr><th>Account activated</th><td>{yesNo(metaValue(u, 'account_activated', ''))}</td></tr>
      </tbody></table>
      {other.length > 0 && (
        <>
          <p><button type="button" className="button-link" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} other stored data ({other.length})</button></p>
          {open && (
            <table className="wp-list-table">
              <thead><tr><th>Key</th><th>Value</th></tr></thead>
              <tbody>{other.map((m) => <tr key={`${m.id}-${m.key}`}><td><code>{m.key}</code></td><td style={{ wordBreak: 'break-word' }}>{showValue(m.value)}</td></tr>)}</tbody>
            </table>
          )}
        </>
      )}
    </Postbox>
  );
}

const BILLING = ['first_name', 'last_name', 'company', 'address_1', 'address_2', 'city', 'postcode', 'country', 'state', 'phone', 'email'];
const SHIPPING = BILLING.filter((f) => f !== 'email');
const label = (f) => f.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const blankAddr = (fields) => Object.fromEntries(fields.map((f) => [f, '']));

// GR8 Rewards: points, tier, referral code and points history (read-only, like the old site)
function RewardsBox({ u }) {
  const names = useTierNames();
  const [showAll, setShowAll] = useState(false);
  let history = metaValue(u, 'gr8_points_history', []);
  if (!Array.isArray(history)) history = history && typeof history === 'object' ? Object.values(history) : [];
  history = [...history].filter(Boolean).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const shown = showAll ? history : history.slice(0, 20);
  return (
    <Postbox title="Rewards">
      <table className="form-table"><tbody>
        <tr><th>Reward points</th><td><strong>{userPoints(u)}</strong></td></tr>
        <tr><th>Current tier</th><td>{userTierName(u, names)}</td></tr>
        <tr><th>Referral code</th><td>{metaValue(u, 'referral_code') ? <code>{metaValue(u, 'referral_code')}</code> : '—'}</td></tr>
        {metaValue(u, 'referred_by') && <tr><th>Referred by</th><td><code>{String(metaValue(u, 'referred_by'))}</code></td></tr>}
      </tbody></table>
      <h4>Points history</h4>
      {history.length ? (
        <>
          <table className="wp-list-table">
            <thead><tr><th>Action</th><th>Points</th><th>Note</th><th>Date</th></tr></thead>
            <tbody>{shown.map((e, i) => (
              <tr key={i}><td>{actionLabel(e.action, names)}</td><td>{e.points}</td><td>{e.note || '—'}</td><td>{e.date || '—'}</td></tr>
            ))}</tbody>
          </table>
          {history.length > shown.length && <p><button type="button" className="button-link" onClick={() => setShowAll(true)}>Show all {history.length} entries</button></p>}
        </>
      ) : <p className="muted">No points history yet.</p>}
    </Postbox>
  );
}

export default function UserEdit({ kind }) {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const [u, setU] = useState(null);
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('customer');
  const [notice, showNotice, closeNotice] = useNotice();
  const [saving, setSaving] = useState(false);
  const { registry } = useContentTypes();
  // Custom field groups placed on the user screen (location: User Form / User Role)
  const groups = useMemo(() => groupsFor(registry, { user_form: isNew ? 'add' : 'edit', user_role: role }), [registry, isNew, role]);

  useEffect(() => {
    if (isNew) { setU({ email: '', first_name: '', last_name: '', username: '', display_name: '', url: '', description: '', acf: {}, billing: blankAddr(BILLING), shipping: blankAddr(SHIPPING), role: 'customer' }); return; }
    api.get(wc(`customers/${id}`)).then((c) => { setU(c); setRole(c.role); }).catch((e) => showNotice('error', e.message));
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!u) return <><Notice notice={notice} onClose={closeNotice} /><Loading /></>;
  const set = (patch) => setU((x) => ({ ...x, ...patch }));

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const body = { email: u.email, first_name: u.first_name, last_name: u.last_name, billing: u.billing, shipping: u.shipping, url: u.url || '', description: u.description || '' };
      if (u.display_name) body.display_name = u.display_name;
      const names = new Set(groups.flatMap((g) => (g.fields || []).map((f) => f.name)).filter(Boolean));
      if (names.size) body.acf = Object.fromEntries(Object.entries(u.acf || {}).filter(([k]) => names.has(k)));
      if (password) body.password = password;
      let saved;
      if (isNew) {
        saved = await api.post(wc('customers'), { ...body, username: u.username || undefined, password: password || undefined });
        if (role !== 'customer') await api.put(wp(`users/${saved.id}`), { roles: [role] });
        navigate(`/${kind === 'customer' ? 'customers' : 'users'}/${saved.id}`, { replace: true });
      } else {
        saved = await api.put(wc(`customers/${id}`), body);
        if (role !== u.role) await api.put(wp(`users/${id}`), { roles: [role] });
        setU((x) => ({ ...x, ...saved, role })); // keep the order summary from the first load
      }
      setPassword('');
      showNotice('success', isNew ? 'User created.' : 'Profile updated.');
    } catch (err) { showNotice('error', err.message); } finally { setSaving(false); }
  };

  const fullName = [u.first_name, u.last_name].filter(Boolean).join(' ');
  const displayChoices = [...new Set([u.display_name, u.username, u.first_name, u.last_name, fullName, [u.last_name, u.first_name].filter(Boolean).join(' ')].filter(Boolean))];
  if (!displayChoices.length) displayChoices.push('');

  const addrFields = (key, fields) => (
    <div className="grid-2">{fields.map((f) => (
      <div key={f} className="field"><label>{label(f)}</label><input type="text" value={(u[key] || {})[f] || ''} onChange={(e) => set({ [key]: { ...u[key], [f]: e.target.value } })} /></div>
    ))}</div>
  );

  return (
    <form onSubmit={save}>
      <PageHeader title={isNew ? 'Add new user' : `Edit ${[u.first_name, u.last_name].filter(Boolean).join(' ') || u.username}`}>
        {!isNew && <Link to={`/orders?customer=${id}`}>View orders</Link>}
      </PageHeader>
      <Notice notice={notice} onClose={closeNotice} />
      {!isNew && <DetailsBox u={u} />}
      <Postbox title="Account">
        <table className="form-table"><tbody>
          <tr><th>Username</th><td>{isNew ? <input type="text" className="regular-text" value={u.username} onChange={(e) => set({ username: e.target.value })} placeholder="Generated from email if empty" /> : <><code>{u.username}</code> <span className="description">Usernames cannot be changed.</span></>}</td></tr>
          <tr><th>Email (required)</th><td><input type="email" className="regular-text" required value={u.email} onChange={(e) => set({ email: e.target.value })} /></td></tr>
          <tr><th>First name</th><td><input type="text" className="regular-text" value={u.first_name} onChange={(e) => set({ first_name: e.target.value })} /></td></tr>
          <tr><th>Last name</th><td><input type="text" className="regular-text" value={u.last_name} onChange={(e) => set({ last_name: e.target.value })} /></td></tr>
          <tr><th>Display name publicly as</th><td><select value={u.display_name || ''} onChange={(e) => set({ display_name: e.target.value })}>
            {displayChoices.map((n) => <option key={n} value={n}>{n}</option>)}</select></td></tr>
          <tr><th>Website</th><td><input type="url" className="regular-text" value={u.url || ''} onChange={(e) => set({ url: e.target.value })} /></td></tr>
          <tr><th>Biographical info</th><td><textarea rows={4} className="large-text" value={u.description || ''} onChange={(e) => set({ description: e.target.value })} /></td></tr>
          <tr><th>Role</th><td><select value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="customer">Customer</option><option value="subscriber">Subscriber</option><option value="contributor">Contributor</option><option value="author">Author</option>
            <option value="editor">Editor</option><option value="shop_manager">Shop manager</option><option value="administrator">Administrator</option></select></td></tr>
          <tr><th>{isNew ? 'Password' : 'New password'}</th><td><input type="password" className="regular-text" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={isNew ? 'Random if empty' : 'Leave empty to keep'} minLength={6} /></td></tr>
        </tbody></table>
      </Postbox>
      <div className="grid-2">
        <Postbox title="Customer billing address">{addrFields('billing', BILLING)}</Postbox>
        <Postbox title="Customer shipping address">{addrFields('shipping', SHIPPING)}</Postbox>
      </div>
      {groups.length > 0 && <FieldGroups groups={groups} values={u.acf || {}} onChange={(acf) => set({ acf })} registry={registry} />}
      {!isNew && <RewardsBox u={u} />}
      <button type="submit" className="button button-primary" disabled={saving}>{saving ? 'Saving…' : isNew ? 'Add New User' : 'Update User'}</button>
    </form>
  );
}
