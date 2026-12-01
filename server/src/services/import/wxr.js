// WordPress export file import (WordPress → Tools → Export, "WXR" XML) — posts, pages and custom
// post types with their categories / tags / custom taxonomy terms, featured images and other
// attachments, authors (matched by login), parent pages, comments and custom fields (ACF fields are
// converted to this system's "acf:<name>" values with the field groups from Tools → Content Types,
// exactly like the database importer). Products and orders are not in scope: use Products → Import.
// Matching: same site → by ID, then type + slug; another site → type + slug only.
const prisma = require('../../db');
const acf = require('./acf');
const ct = require('../../lib/content-types');
const { uniqueSlug } = require('../../lib/slug');

// ───────── XML parsing (WXR is regular: one element per line, values in CDATA) ─────────
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function text(raw) {
  if (raw === undefined || raw === null) return '';
  const s = String(raw);
  if (s.includes('<![CDATA[')) return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/\]\]\]\]><!\[CDATA\[>/g, ']]>');
  return s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e) => (ENT[e.toLowerCase()] ?? (e[1] === 'x' || e[1] === 'X' ? String.fromCodePoint(parseInt(e.slice(2), 16)) : String.fromCodePoint(parseInt(e.slice(1), 10)))));
}
const esc = (n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const one = (xml, tag) => { const m = xml.match(new RegExp(`<${esc(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(tag)}>`)); return m ? text(m[1]) : ''; };
const all = (xml, tag) => [...xml.matchAll(new RegExp(`<${esc(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(tag)}>`, 'g'))].map((m) => m[1]);
// Strips nested <wp:comment> blocks so item-level tags (wp:status…) are not read from comments
const withoutComments = (xml) => xml.replace(/<wp:comment>[\s\S]*?<\/wp:comment>/g, '');

function parseWxr(xml) {
  if (!/<rss[\s>]/.test(xml) || !xml.includes('wordpress.org/export/')) {
    throw new Error('This is not a WordPress export file (Tools → Export makes an .xml file).');
  }
  const head = xml.split('<item>')[0];
  const siteUrl = one(head, 'wp:base_site_url') || one(head, 'link');
  const authors = all(head, 'wp:author').map((a) => ({ login: one(a, 'wp:author_login'), email: one(a, 'wp:author_email'), name: one(a, 'wp:author_display_name') }));
  const terms = [
    ...all(head, 'wp:category').map((c) => ({ taxonomy: 'category', slug: one(c, 'wp:category_nicename'), parent: one(c, 'wp:category_parent'), name: one(c, 'wp:cat_name'), description: one(c, 'wp:category_description') })),
    ...all(head, 'wp:tag').map((t) => ({ taxonomy: 'post_tag', slug: one(t, 'wp:tag_slug'), parent: '', name: one(t, 'wp:tag_name'), description: one(t, 'wp:tag_description') })),
    ...all(head, 'wp:term').map((t) => ({ taxonomy: one(t, 'wp:term_taxonomy'), slug: one(t, 'wp:term_slug'), parent: one(t, 'wp:term_parent'), name: one(t, 'wp:term_name'), description: one(t, 'wp:term_description') })),
  ];
  const items = all(xml, 'item').map((raw) => {
    const x = withoutComments(raw);
    const meta = all(x, 'wp:postmeta').map((pm) => [one(pm, 'wp:meta_key'), one(pm, 'wp:meta_value')]);
    const cats = [...x.matchAll(/<category\s+domain="([^"]+)"\s+nicename="([^"]*)">([\s\S]*?)<\/category>/g)].map((m) => ({ taxonomy: m[1], slug: decodeURIComponent(m[2]), name: text(m[3]) }));
    const comments = all(raw, 'wp:comment').map((c) => ({
      id: parseInt(one(c, 'wp:comment_id'), 10) || 0, author: one(c, 'wp:comment_author'), email: one(c, 'wp:comment_author_email'),
      url: one(c, 'wp:comment_author_url'), dateGmt: one(c, 'wp:comment_date_gmt'), date: one(c, 'wp:comment_date'), content: one(c, 'wp:comment_content'),
      approved: one(c, 'wp:comment_approved'), type: one(c, 'wp:comment_type'), parent: parseInt(one(c, 'wp:comment_parent'), 10) || 0, userId: parseInt(one(c, 'wp:comment_user_id'), 10) || 0,
    }));
    return {
      id: parseInt(one(x, 'wp:post_id'), 10) || 0, title: one(x, 'title'), creator: one(x, 'dc:creator'),
      content: one(x, 'content:encoded'), excerpt: one(x, 'excerpt:encoded'), date: one(x, 'wp:post_date'), dateGmt: one(x, 'wp:post_date_gmt'),
      modifiedGmt: one(x, 'wp:post_modified_gmt'), commentStatus: one(x, 'wp:comment_status'), pingStatus: one(x, 'wp:ping_status'),
      slug: decodeURIComponent(one(x, 'wp:post_name')), status: one(x, 'wp:status'), parent: parseInt(one(x, 'wp:post_parent'), 10) || 0,
      menuOrder: parseInt(one(x, 'wp:menu_order'), 10) || 0, type: one(x, 'wp:post_type'), password: one(x, 'wp:post_password'),
      sticky: one(x, 'wp:is_sticky') === '1', attachmentUrl: one(x, 'wp:attachment_url'), meta, cats, comments,
    };
  });
  return { siteUrl, authors, terms, items };
}

// ───────── conversion helpers ─────────
const SKIP_TYPES = new Set(['revision', 'nav_menu_item', 'customize_changeset', 'oembed_cache', 'user_request', 'wp_block', 'wp_template', 'wp_template_part',
  'wp_global_styles', 'wp_navigation', 'wp_font_family', 'wp_font_face', 'custom_css', 'product', 'product_variation', 'shop_order', 'shop_order_refund',
  'shop_coupon', 'shop_order_placehold', 'acf-field-group', 'acf-field', 'acf-post-type', 'acf-taxonomy', 'acf-ui-options-page', 'scheduled-action']);
const SKIP_TAXES = new Set(['product_cat', 'product_tag', 'product_type', 'product_visibility', 'product_shipping_class', 'nav_menu', 'link_category', 'post_format']);
const SKIP_META = new Set(['_edit_lock', '_edit_last', '_thumbnail_id', '_wp_page_template', '_wp_old_slug', '_wp_old_date', '_encloseme', '_pingme', '_wp_trash_meta_status', '_wp_trash_meta_time', '_wp_desired_post_slug']);
const gmtDate = (gmt, local) => {
  const { fromLocal } = require('../../routes/frontend/lib/dates');
  if (gmt && !gmt.startsWith('0000')) { const d = new Date(`${gmt.replace(' ', 'T')}Z`); if (!Number.isNaN(d.getTime())) return d; }
  return (local && !local.startsWith('0000') && fromLocal(local)) || new Date();
};
const uploadsPath = (url) => (url.includes('/wp-content/uploads/') ? url.split('/wp-content/uploads/')[1].split('?')[0] : null);

// Same conversion as the database importer (wp-db.js contentMeta): visible meta + nested ACF values
function makeMetaConverter(registry) {
  const fields = acf.topLevelFields(registry.field_groups);
  const { keepOnImport } = require('../../lib/product-extras');
  return (pairs) => {
    const m = new Map(pairs.filter(([k]) => k && !SKIP_META.has(k)));
    const base = [];
    let id = 0;
    for (const [k, raw] of m) {
      if (k.startsWith('_')) continue;
      const v = acf.php(raw);
      const ref = m.get(`_${k}`);
      base.push({ id: ++id, key: ref && String(ref).startsWith('field_') ? `acf:${k}` : k, value: v === null ? raw : v });
    }
    let out = base;
    if (fields.length) {
      const { values, managedKeys } = acf.acfValues(m, fields);
      out = base.filter((x) => !managedKeys.has(x.key.replace(/^acf:/, '')));
      for (const [key, value] of Object.entries(values)) out.push({ id: ++id, key: `acf:${key}`, value });
    }
    const have = new Set(out.map((x) => x.key));
    for (const [key, raw] of m) if (keepOnImport(key) && !have.has(key)) { const v = acf.php(raw); out.push({ id: ++id, key, value: v === null ? raw : v }); }
    return out;
  };
}

// opts: { updateExisting, sameSite, dryRun, userId }. ctx: jobs ctx
async function importWxr(xml, opts, ctx) {
  const data = parseWxr(xml);
  const registry = await ct.getRegistry();
  const knownTypes = new Set(['post', 'page', 'attachment', ...registry.types.map((t) => t.name)]);
  const convertMeta = makeMetaConverter(registry);
  const items = data.items.filter((i) => !SKIP_TYPES.has(i.type));
  const skippedTypes = {};
  for (const i of data.items) if (SKIP_TYPES.has(i.type)) skippedTypes[i.type] = (skippedTypes[i.type] || 0) + 1;
  const counts = items.reduce((o, i) => ({ ...o, [i.type]: (o[i.type] || 0) + 1 }), {});
  ctx.log(`File from ${data.siteUrl || 'unknown site'}: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ') || 'no content'}`);
  if (Object.keys(skippedTypes).length) ctx.log(`Not imported here: ${Object.entries(skippedTypes).map(([k, v]) => `${v} ${k}`).join(', ')}${skippedTypes.product ? ' (use Products → Import for products)' : ''}`);
  const unknown = Object.keys(counts).filter((t) => !knownTypes.has(t));
  if (unknown.length) ctx.log(`Note: post type(s) ${unknown.join(', ')} are not set up in Tools → Content Types; they are imported but won't show in the menu until added there.`);
  ctx.log(`${opts.updateExisting ? 'Update existing' : 'Skip existing'} · match by ${opts.sameSite ? 'ID, then type + slug' : 'type + slug'}${opts.dryRun ? ' · TEST RUN (nothing is saved)' : ''}`);

  const result = { created: 0, updated: 0, skipped: 0, failed: 0, media: 0, terms: 0, comments: 0, rows: [] };
  const report = (item, action, id, message = '') => {
    result[action]++;
    if (result.rows.length < 1000) result.rows.push({ type: item.type, action, id, title: item.title || item.slug || `#${item.id}`, message });
    if (action === 'failed' || (action === 'skipped' && message)) ctx.log(`${item.type} "${item.title || item.slug}": ${action} — ${message}`);
  };

  // Terms (channel list first, then any found only on items)
  const termIds = new Map(); // "taxonomy|slug" → id
  const termDefs = new Map(data.terms.filter((t) => t.slug && !SKIP_TAXES.has(t.taxonomy)).map((t) => [`${t.taxonomy}|${t.slug}`, t]));
  for (const i of items) for (const c of i.cats) if (!SKIP_TAXES.has(c.taxonomy) && !termDefs.has(`${c.taxonomy}|${c.slug}`)) termDefs.set(`${c.taxonomy}|${c.slug}`, { taxonomy: c.taxonomy, slug: c.slug, name: c.name, parent: '', description: '' });
  const ensureTerm = async (key, depth = 0) => {
    if (termIds.has(key)) return termIds.get(key);
    const t = termDefs.get(key);
    if (!t) return null;
    const found = await prisma.term.findUnique({ where: { taxonomy_slug: { taxonomy: t.taxonomy, slug: t.slug } } });
    let id = found ? found.id : null;
    if (!id) {
      result.terms++;
      if (opts.dryRun) id = -1;
      else {
        const parentId = t.parent && depth < 20 ? (await ensureTerm(`${t.taxonomy}|${t.parent}`, depth + 1)) || 0 : 0;
        id = (await prisma.term.create({ data: { taxonomy: t.taxonomy, slug: t.slug, name: t.name || t.slug, description: t.description || '', parentId: Math.max(parentId, 0) } })).id;
      }
    }
    termIds.set(key, id);
    return id;
  };
  for (const key of termDefs.keys()) await ensureTerm(key);

  // Authors: same login here, else the user running the import
  const authorIds = new Map();
  for (const a of data.authors) {
    const u = a.login ? await prisma.user.findUnique({ where: { login: a.login }, select: { id: true } }) : null;
    authorIds.set(a.login, u ? u.id : opts.userId || null);
  }

  // Attachments → media rows (an existing file is reused; otherwise registered by its URL)
  const mediaIds = new Map(); // file attachment id → media id
  for (const it of items.filter((i) => i.type === 'attachment')) {
    if (!it.attachmentUrl) continue;
    const rel = uploadsPath(it.attachmentUrl);
    let m = await prisma.media.findFirst({ where: rel ? { OR: [{ path: rel }, { path: it.attachmentUrl }] } : { path: it.attachmentUrl }, select: { id: true } });
    if (!m && opts.sameSite && it.id) m = await prisma.media.findUnique({ where: { id: it.id }, select: { id: true } });
    if (m) { mediaIds.set(it.id, m.id); continue; }
    result.media++;
    if (opts.dryRun) { mediaIds.set(it.id, -it.id); continue; }
    const fileName = it.attachmentUrl.split('?')[0].split('/').pop() || 'file';
    const alt = (it.meta.find(([k]) => k === '_wp_attachment_image_alt') || [])[1] || '';
    const ext = (fileName.split('.').pop() || '').toLowerCase();
    const mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf', mp4: 'video/mp4' }[ext] || 'application/octet-stream';
    const created = await prisma.media.create({ data: { title: it.title || fileName, slug: it.slug || fileName, fileName, path: it.attachmentUrl, mimeType: mime, altText: alt, caption: it.excerpt || '', description: it.content || '' } });
    mediaIds.set(it.id, created.id);
  }

  // Posts / pages / custom types
  const postIds = new Map(); // file id → id here
  const parents = []; // [id here, file parent id]
  const content = items.filter((i) => i.type !== 'attachment');
  for (let n = 0; n < content.length; n++) {
    const it = content[n];
    ctx.progress(n + 1, content.length);
    try {
      let existing = null;
      if (opts.sameSite && it.id) {
        existing = await prisma.post.findUnique({ where: { id: it.id } });
        if (existing && existing.type !== it.type) existing = null;
      }
      if (!existing && it.slug) existing = await prisma.post.findFirst({ where: { type: it.type, slug: it.slug } });
      if (existing && !opts.updateExisting) { postIds.set(it.id, existing.id); report(it, 'skipped', existing.id, `already exists (#${existing.id})`); continue; }
      if (opts.dryRun) { postIds.set(it.id, existing ? existing.id : -it.id); report(it, existing ? 'updated' : 'created', existing ? existing.id : null); continue; }

      const thumb = parseInt((it.meta.find(([k]) => k === '_thumbnail_id') || [])[1], 10) || 0;
      let featuredMediaId = mediaIds.get(thumb) || 0;
      if (!featuredMediaId && thumb && opts.sameSite && (await prisma.media.findUnique({ where: { id: thumb }, select: { id: true } }))) featuredMediaId = thumb;
      const template = (it.meta.find(([k]) => k === '_wp_page_template') || [])[1] || '';
      const fmt = it.cats.find((c) => c.taxonomy === 'post_format');
      const termConnect = [];
      for (const c of it.cats) { const id = termIds.get(`${c.taxonomy}|${c.slug}`); if (id && id > 0) termConnect.push({ id }); }
      const fields = {
        type: it.type, title: it.title, content: it.content, excerpt: it.excerpt,
        status: ['publish', 'draft', 'pending', 'private', 'future', 'trash'].includes(it.status) ? it.status : 'draft',
        authorId: authorIds.get(it.creator) ?? opts.userId ?? null, menuOrder: it.menuOrder, featuredMediaId,
        template: template === 'default' ? '' : template, commentStatus: it.commentStatus || 'closed', pingStatus: it.pingStatus || 'closed',
        sticky: it.sticky, format: fmt ? fmt.slug.replace('post-format-', '') : 'standard', password: it.password,
        meta: convertMeta(it.meta), createdAt: gmtDate(it.dateGmt, it.date), updatedAt: it.modifiedGmt ? gmtDate(it.modifiedGmt) : new Date(),
      };
      let saved;
      if (existing) {
        saved = await prisma.post.update({ where: { id: existing.id }, data: { ...fields, terms: { set: termConnect } } });
      } else {
        const slug = await uniqueSlug(it.slug || it.title || 'post', async (s) => !!(await prisma.post.findFirst({ where: { type: it.type, slug: s }, select: { id: true } })));
        const keepId = opts.sameSite && it.id && !(await prisma.post.findUnique({ where: { id: it.id }, select: { id: true } }));
        saved = await prisma.post.create({ data: { ...(keepId ? { id: it.id } : {}), ...fields, slug, parentId: 0, terms: { connect: termConnect } } });
        // Comments (new posts only — an update leaves the existing discussion alone)
        const commentIds = new Map();
        for (const c of it.comments.filter((x) => ['', 'comment'].includes(x.type))) {
          const row = await prisma.comment.create({ data: {
            postId: saved.id, parentId: commentIds.get(c.parent) || 0, authorId: 0, authorName: c.author, authorEmail: c.email, authorUrl: c.url, content: c.content,
            status: { 1: 'approved', 0: 'hold', spam: 'spam', trash: 'trash' }[c.approved] || 'hold', createdAt: gmtDate(c.dateGmt, c.date),
          } });
          commentIds.set(c.id, row.id);
          result.comments++;
        }
      }
      postIds.set(it.id, saved.id);
      if (it.parent) parents.push([saved.id, it.parent]);
      report(it, existing ? 'updated' : 'created', saved.id);
    } catch (e) {
      report(it, 'failed', null, e.message);
    }
  }
  // Parent pages (after everything exists, so the order in the file doesn't matter)
  if (!opts.dryRun) {
    for (const [id, fileParent] of parents) {
      let parentId = postIds.get(fileParent);
      if (!parentId && opts.sameSite && (await prisma.post.findUnique({ where: { id: fileParent }, select: { id: true } }))) parentId = fileParent;
      if (parentId && parentId > 0) await prisma.post.update({ where: { id }, data: { parentId } });
    }
  }
  ctx.log(`${opts.dryRun ? 'Test run: would create' : 'Created'} ${result.created}, ${opts.dryRun ? 'would update' : 'updated'} ${result.updated}, skipped ${result.skipped}, failed ${result.failed}`
    + ` · ${result.media} new media, ${result.terms} new terms${opts.dryRun ? '' : `, ${result.comments} comments`}`);
  return result;
}

module.exports = { importWxr, parseWxr };
