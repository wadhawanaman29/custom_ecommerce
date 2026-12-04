// Field group location ("Show this field group if…"): pick pages, plus ACF-style rules
import { useEffect, useState } from 'react';
import { TagSelect, clearFieldCache, postOptions } from './fields';

const PARAMS = [
  ['page', 'Page'], ['page_type', 'Page type'], ['page_template', 'Page template'], ['page_parent', 'Page parent'],
  ['post_type', 'Post type'], ['post', 'Post'], ['post_status', 'Post status'], ['post_category', 'Post category'], ['post_taxonomy', 'Post taxonomy'],
  ['taxonomy', 'Taxonomy (term edit screen)'], ['user_role', 'User role'], ['user_form', 'User form'],
];
const PAGE_TYPES = [['front_page', 'Front page (homepage)'], ['posts_page', 'Posts page'], ['top_level', 'Top level page (no parent)'], ['child', 'Child page (has parent)']];
const STATUSES = [['publish', 'Published'], ['draft', 'Draft'], ['pending', 'Pending review'], ['private', 'Private'], ['future', 'Scheduled']];

// A group that is only "page == X" is shown in the page picker; everything else is a rule group
const isPageOnly = (and) => Array.isArray(and) && and.length === 1 && and[0].param === 'page' && and[0].operator === '==';

export function splitLocation(location) {
  const pages = [];
  const rules = [];
  for (const and of location || []) (isPageOnly(and) ? pages.push(and[0].value) : rules.push(and));
  return { pages, rules };
}
export const joinLocation = (pages, rules) => [...pages.map((id) => [{ param: 'page', operator: '==', value: String(id) }]), ...rules.filter((and) => and.length)];

function ValueInput({ rule, onChange, pages, registry }) {
  const opts = (list) => (
    <select value={rule.value} onChange={(e) => onChange(e.target.value)}>
      {!list.some(([v]) => String(v) === String(rule.value)) && <option value={rule.value}>{rule.value ? `${rule.value} (not found)` : '- Select -'}</option>}
      {list.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
  switch (rule.param) {
    case 'page': case 'page_parent': case 'post':
      if (!pages) return <span className="muted">Loading…</span>;
      return opts(pages.map((p) => [String(p.id), p.label]));
    case 'page_type': return opts(PAGE_TYPES);
    case 'post_status': return opts(STATUSES);
    case 'post_type': return opts([['all', 'All'], ['page', 'Page'], ['post', 'Post'], ['product', 'Product'], ...(registry ? registry.types.map((t) => [t.name, t.label]) : [])]);
    case 'taxonomy': return opts([['all', 'All'], ['category', 'Category'], ['post_tag', 'Tag'], ['product_cat', 'Product category'], ['product_tag', 'Product tag'], ...(registry ? registry.taxonomies.map((t) => [t.name, t.label]) : [])]);
    default:
      return <input type="text" value={rule.value} onChange={(e) => onChange(e.target.value)} placeholder={rule.param === 'post_category' || rule.param === 'post_taxonomy' ? 'taxonomy:term-slug' : rule.param === 'page_template' ? 'default or template file' : ''} />;
  }
}

export default function LocationEditor({ location, onChange, registry }) {
  const [pages, setPages] = useState(null);
  useEffect(() => { clearFieldCache(); postOptions(['page'], registry).then(setPages).catch(() => setPages([])); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const { pages: picked, rules } = splitLocation(location);
  const setPicked = (ids) => onChange(joinLocation(ids, rules));
  const setRules = (next) => onChange(joinLocation(picked, next));
  const setRule = (gi, ri, patch) => setRules(rules.map((and, g) => (g !== gi ? and : and.map((r, i) => (i !== ri ? r : { ...r, ...patch })))));
  const blank = { param: 'post_type', operator: '==', value: 'page' };

  return (
    <div className="location-editor">
      <h3>Show on these pages</h3>
      <p className="muted">Choose any pages. The fields appear on their edit screens.</p>
      {pages ? <TagSelect options={pages} value={picked} onChange={(ids) => setPicked(ids.map(String))} placeholder="Search pages by title…" /> : <span className="muted">Loading pages…</span>}

      <h3 style={{ marginTop: 20 }}>Or show when these rules match</h3>
      <p className="muted">Rules in one group must all match (and). Any group matching shows the fields (or).</p>
      {rules.map((and, gi) => (
        <div key={gi} className="location-group">
          {gi > 0 && <div className="location-or">or</div>}
          <table className="location-rules"><tbody>
            {and.map((r, ri) => (
              <tr key={ri}>
                <td>
                  <select value={r.param} onChange={(e) => setRule(gi, ri, { param: e.target.value, value: e.target.value === 'page_type' ? 'front_page' : e.target.value === 'post_type' ? 'page' : '' })}>
                    {!PARAMS.some(([p]) => p === r.param) && <option value={r.param}>{r.param}</option>}
                    {PARAMS.map(([p, l]) => <option key={p} value={p}>{l}</option>)}
                  </select>
                </td>
                <td>
                  <select value={r.operator} onChange={(e) => setRule(gi, ri, { operator: e.target.value })}>
                    <option value="==">is equal to</option><option value="!=">is not equal to</option>
                  </select>
                </td>
                <td><ValueInput rule={r} pages={pages} registry={registry} onChange={(value) => setRule(gi, ri, { value })} /></td>
                <td className="location-actions">
                  <button type="button" className="button button-small" onClick={() => setRules(rules.map((x, g) => (g !== gi ? x : [...x.slice(0, ri + 1), { ...blank }, ...x.slice(ri + 1)])))}>and</button>
                  <button type="button" className="button-link-delete" aria-label="Remove rule" onClick={() => setRules(rules.map((x, g) => (g !== gi ? x : x.filter((_, i) => i !== ri))))}>×</button>
                </td>
              </tr>
            ))}
          </tbody></table>
        </div>
      ))}
      <button type="button" className="button" onClick={() => setRules([...rules, [{ ...blank }]])}>Add rule group</button>
      {!picked.length && !rules.length && <p className="muted" style={{ marginTop: 12 }}>Not shown anywhere yet.</p>}
    </div>
  );
}
