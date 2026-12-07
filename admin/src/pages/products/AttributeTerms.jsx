import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, wc, wp } from '../../api';
import { useCollection, useNotice, useQueryState, useResource } from '../../hooks';
import { decodeHtml } from '../../format';
import { FieldList, groupsFor } from '../../components/fields';
import { useContentTypes } from '../../contentTypes';
import {
  ListTable, Modal, Notice, PageHeader, Pagination, SearchBox, confirmDelete,
} from '../../components/ui';

const blank = { name: '', slug: '', description: '', menu_order: 0, acf: {}, seo: { title: '', description: '', focus_keyword: '' } };

// Yoast's score bands (WPSEO_Rank): none / 1–40 bad / 41–70 ok / 71+ good
const RANKS = { na: ['#a7aaad', 'Not available'], bad: ['#dc3232', 'Needs improvement'], ok: ['#ee7c1b', 'OK'], good: ['#7ad03a', 'Good'] };
const rank = (n) => (!n ? 'na' : n <= 40 ? 'bad' : n <= 70 ? 'ok' : 'good');
function ScoreDot({ value, label }) {
  const [color, text] = RANKS[rank(value)];
  const title = `${label}: ${text}${value ? ` (${value})` : ''}`;
  return <span title={title} aria-label={title} style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: color }} />;
}

function TermForm({ value, onChange, groups, registry, withSeo }) {
  const set = (patch) => onChange({ ...value, ...patch });
  const seo = value.seo || blank.seo;
  return (
    <>
      <div className="field"><label>Name</label><input type="text" value={decodeHtml(value.name)} onChange={(e) => set({ name: e.target.value })} required /><p className="description">The name is how it appears on your site.</p></div>
      <div className="field"><label>Slug</label><input type="text" value={value.slug} onChange={(e) => set({ slug: e.target.value })} /><p className="description">The URL-friendly version of the name. Leave empty to generate.</p></div>
      <div className="field"><label>Description</label><textarea rows={5} value={value.description} onChange={(e) => set({ description: e.target.value })} /></div>
      {groups.map((g) => (
        <div key={g.key} className="mt">
          <h3>{g.title}</h3>
          <FieldList fields={g.fields || []} values={value.acf || {}} onChange={(acf) => set({ acf })} registry={registry} />
        </div>
      ))}
      <div className="field"><label>Order</label><input type="number" value={value.menu_order} onChange={(e) => set({ menu_order: Number(e.target.value) })} /></div>
      {withSeo && (
        <div className="mt">
          <h3>SEO</h3>
          <div className="field"><label>Focus keyphrase</label><input type="text" value={seo.focus_keyword} onChange={(e) => set({ seo: { ...seo, focus_keyword: e.target.value } })} /></div>
          <div className="field"><label>SEO title</label><input type="text" value={seo.title} onChange={(e) => set({ seo: { ...seo, title: e.target.value } })} placeholder="Default title template" /></div>
          <div className="field"><label>Meta description</label><textarea rows={3} value={seo.description} onChange={(e) => set({ seo: { ...seo, description: e.target.value } })} /></div>
        </div>
      )}
    </>
  );
}

export default function AttributeTerms() {
  const { id } = useParams();
  const [attr] = useResource(wc(`products/attributes/${id}`));
  const { registry } = useContentTypes();
  const groups = attr ? groupsFor(registry, { taxonomy: attr.slug }) : [];
  const [q, setQ] = useQueryState({ page: '1', search: '' });
  const { items, total, totalPages, loading, error, reload } = useCollection(wc(`products/attributes/${id}/terms`), { page: q.page, per_page: 20, search: q.search });
  const [form, setForm] = useState(blank);
  const [editing, setEditing] = useState(null);
  const [notice, showNotice, closeNotice] = useNotice();
  const run = async (fn, msg) => { try { await fn(); showNotice('success', msg); reload(); } catch (e) { showNotice('error', e.message); } };

  // Thumbnails for the first image field of each term (e.g. the brand logo)
  const imageField = groups.flatMap((g) => g.fields || []).find((f) => f.type === 'image');
  const [thumbs, setThumbs] = useState({});
  useEffect(() => {
    if (!imageField) return;
    const ids = [...new Set((items || []).map((t) => t.acf && t.acf[imageField.name]).filter((v) => typeof v === 'number' && !thumbs[v]))];
    if (ids.length) api.get(wp('media'), { include: ids.join(','), per_page: 100 }).then((ms) => setThumbs((s) => ({ ...s, ...Object.fromEntries(ms.map((m) => [m.id, m.source_url])) }))).catch(() => {});
  }, [items, imageField && imageField.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const body = (v, withSeo) => {
    const b = { name: v.name, description: v.description, menu_order: v.menu_order };
    if (v.slug) b.slug = v.slug;
    if (groups.length) b.acf = v.acf || {};
    if (withSeo) b.seo = v.seo || blank.seo;
    return b;
  };
  const edit = (t) => setEditing({ ...blank, ...t, acf: t.acf || {}, seo: { ...blank.seo, ...(t.seo || {}) } });
  const termName = attr ? attr.name.toLowerCase() : 'term';

  const columns = [
    ...(imageField ? [{ key: 'image', label: imageField.label || 'Image', className: 'thumb', render: (t) => {
      const v = t.acf && t.acf[imageField.name];
      const src = typeof v === 'number' ? thumbs[v] : typeof v === 'string' && /^https?:/.test(v) ? v : '';
      return src ? <img src={src} alt="" /> : <span className="muted">—</span>;
    } }] : []),
    { key: 'name', label: 'Name', render: (t) => (<>
      <a href="#" className="row-title" onClick={(e) => { e.preventDefault(); edit(t); }}>{decodeHtml(t.name)}</a>
      <div className="row-actions">
        <span className="muted">ID: {t.id}</span>
        <span><a href="#" onClick={(e) => { e.preventDefault(); edit(t); }}>Edit</a></span>
        <span><button type="button" className="button-link-delete" onClick={() => confirmDelete(`"${decodeHtml(t.name)}"`) && run(() => api.del(wc(`products/attributes/${id}/terms/${t.id}`), { force: true }), 'Term deleted.')}>Delete</button></span>
      </div></>) },
    { key: 'description', label: 'Description', render: (t) => (t.description
      ? <div style={{ whiteSpace: 'pre-line', maxHeight: 160, overflow: 'auto' }}>{decodeHtml(t.description)}</div>
      : <span className="muted">—</span>) },
    { key: 'seo_score', label: <span title="SEO score">SEO</span>, render: (t) => <ScoreDot value={t.seo && t.seo.score} label="SEO" /> },
    { key: 'readability', label: <span title="Readability score">Readability</span>, render: (t) => <ScoreDot value={t.seo && t.seo.readability} label="Readability" /> },
    { key: 'slug', label: 'Slug' },
    { key: 'count', label: 'Count' },
  ];

  return (
    <>
      <PageHeader title={`${attr ? attr.name : 'Attribute'} — terms`}><Link to="/products/attributes">← Back to attributes</Link></PageHeader>
      <Notice notice={notice} onClose={closeNotice} />
      <div className="edit-layout" style={{ gridTemplateColumns: '360px minmax(0, 1fr)' }}>
        <form onSubmit={(e) => { e.preventDefault(); run(async () => { await api.post(wc(`products/attributes/${id}/terms`), body(form, false)); setForm(blank); }, 'Term added.'); }}>
          <h2>Add new {termName}</h2>
          <p className="description">Attribute terms can be assigned to products and variations. Deleting a term removes it from every product and variation it is assigned to.</p>
          <TermForm value={form} onChange={setForm} groups={groups} registry={registry} />
          <button type="submit" className="button button-primary">Add new {termName}</button>
        </form>
        <div>
          <div className="tablenav">
            <SearchBox value={q.search} onSearch={(search) => setQ({ search, page: '1' })} placeholder={`Search ${termName}`} />
            <Pagination page={Number(q.page)} total={total} totalPages={totalPages} onPage={(page) => setQ({ page: String(page) })} />
          </div>
          <ListTable items={items} loading={loading} error={error}
            bulkActions={[{ value: 'delete', label: 'Delete' }]}
            onBulk={(a, ids) => confirmDelete(`${ids.length} term(s)`) && run(() => api.post(wc(`products/attributes/${id}/terms/batch`), { delete: ids }), 'Terms deleted.')}
            columns={columns} />
        </div>
      </div>
      {editing && (
        <Modal title={`Edit ${termName}`} onClose={() => setEditing(null)} width={640}
          footer={<><button type="button" className="button" onClick={() => setEditing(null)}>Cancel</button>
            <button type="button" className="button button-primary" onClick={() => run(async () => { await api.put(wc(`products/attributes/${id}/terms/${editing.id}`), body(editing, true)); setEditing(null); }, 'Term updated.')}>Update</button></>}>
          <TermForm value={editing} onChange={setEditing} groups={groups} registry={registry} withSeo />
        </Modal>
      )}
    </>
  );
}
