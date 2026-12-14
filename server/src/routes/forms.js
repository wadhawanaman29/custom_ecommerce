// /wp-json/custom/v1/admin/forms/* — dashboard → Forms (replaces the old site's Gravity Forms screens):
// the storefront forms, their entries (new ones from lib/forms.js submitForm, old ones copied by
// "Import from old site") and each form's notification emails.
const express = require('express');
const { Prisma } = require('@prisma/client');
const prisma = require('../db');
const { ah, ApiError, badRequest, intParam } = require('../lib/http');
const { can } = require('../middleware/auth');
const options = require('../lib/options');
const { FORMS, formNotifications } = require('./frontend/lib/forms');

const router = express.Router();
const manage = can('manage_woocommerce');

// Forms that only exist on the old site (entries were imported, nothing submits to them any more)
const OLD_FORMS = { 3: 'test' };
const STATUSES = ['active', 'spam', 'trash'];
const PER_PAGE = 50;

const formTitle = (id) => (FORMS[id] ? FORMS[id].title : OLD_FORMS[id] || `Form #${id}`);

// Field columns of a form: { key: "<field or input id>", label }
function columnsOf(formId) {
  const form = FORMS[formId];
  if (!form) return [];
  const out = [];
  for (const f of form.fields) {
    if (f.inputs) for (const inp of f.inputs) out.push({ key: String(inp.id), label: `${f.label} (${inp.label})` });
    else out.push({ key: String(f.id), label: f.label });
  }
  return out;
}

// Every value of an entry as [{ key, label, value }]: the form's own fields first, then any other
// stored values (old entries can carry fields the form no longer has)
function valuesOf(entry) {
  const fields = entry.fields && typeof entry.fields === 'object' ? entry.fields : {};
  const cols = columnsOf(entry.formId);
  const known = new Set(cols.map((c) => c.key));
  const out = cols.map((c) => ({ key: c.key, label: c.label, value: fields[c.key] === undefined || fields[c.key] === null ? '' : String(fields[c.key]) }));
  for (const [k, v] of Object.entries(fields)) {
    if (known.has(k) || v === null || v === undefined || v === '' || typeof v === 'object') continue;
    out.push({ key: k, label: /^\d+(\.\d+)?$/.test(k) ? `Field ${k}` : k, value: String(v) });
  }
  return out;
}

const shape = (e) => ({
  id: e.id, form_id: e.formId, form_title: formTitle(e.formId), email: e.email, status: e.status,
  ip: e.ip, source_url: e.sourceUrl, date_created: e.createdAt, values: valuesOf(e),
});

// WHERE for the entries list. Search matches the email or any field value.
async function entryWhere(q) {
  const where = {};
  const formId = parseInt(q.form_id, 10);
  if (formId) where.formId = formId;
  where.status = STATUSES.includes(q.status) ? q.status : 'active';
  const search = String(q.search || '').trim();
  if (search) {
    const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await prisma.$queryRaw`SELECT id FROM FormEntry WHERE CAST(fields AS CHAR) LIKE ${like} ${formId ? Prisma.sql`AND formId = ${formId}` : Prisma.empty} LIMIT 10000`;
    where.OR = [{ email: { contains: search } }, { id: { in: rows.map((r) => Number(r.id)) } }];
  }
  return where;
}

// Forms with their fields, notification emails and entry counts per status
router.get('/', manage, ah(async (req, res) => {
  const counts = await prisma.formEntry.groupBy({ by: ['formId', 'status'], _count: { _all: true } });
  const latest = await prisma.formEntry.groupBy({ by: ['formId'], where: { status: 'active' }, _max: { createdAt: true } });
  const ids = [...new Set([...Object.keys(FORMS).map(Number), ...counts.map((c) => c.formId)])].sort((a, b) => a - b);
  const saved = (await options.getOption('form_notifications', {})) || {};
  const out = [];
  for (const id of ids) {
    const c = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    for (const r of counts) if (r.formId === id && c[r.status] !== undefined) c[r.status] = r._count._all;
    const last = latest.find((l) => l.formId === id);
    out.push({
      id, title: formTitle(id), in_use: !!FORMS[id], fields: columnsOf(id),
      notifications: FORMS[id] ? await formNotifications(id) : [], notifications_customised: Array.isArray(saved[id]),
      counts: c, last_entry: last ? last._max.createdAt : null,
    });
  }
  res.json(out);
}));

// Entries list: ?form_id=&status=active|spam|trash&search=&page=
router.get('/entries', manage, ah(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const where = await entryWhere(req.query);
  const [total, rows] = await Promise.all([
    prisma.formEntry.count({ where }),
    prisma.formEntry.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * PER_PAGE, take: PER_PAGE }),
  ]);
  res.set('X-WP-Total', String(total));
  res.set('X-WP-TotalPages', String(Math.ceil(total / PER_PAGE)));
  res.json(rows.map(shape));
}));

router.get('/entries/:id', manage, ah(async (req, res) => {
  const e = await prisma.formEntry.findUnique({ where: { id: intParam(req.params.id) } });
  if (!e) throw new ApiError(404, 'not_found', 'Entry not found.');
  res.json(shape(e));
}));

// { ids: [], action: 'trash' | 'spam' | 'restore' | 'delete' } — delete is permanent
router.post('/entries/bulk', manage, ah(async (req, res) => {
  const ids = (Array.isArray(req.body && req.body.ids) ? req.body.ids : []).map((x) => parseInt(x, 10)).filter(Boolean);
  const action = String((req.body && req.body.action) || '');
  if (!ids.length) throw badRequest('no_entries', 'Choose at least one entry.');
  const where = { id: { in: ids } };
  let n;
  if (action === 'delete') n = (await prisma.formEntry.deleteMany({ where })).count;
  else if (action === 'trash' || action === 'spam') n = (await prisma.formEntry.updateMany({ where, data: { status: action } })).count;
  else if (action === 'restore') n = (await prisma.formEntry.updateMany({ where, data: { status: 'active' } })).count;
  else throw badRequest('bad_action', 'Unknown action.');
  res.json({ updated: n });
}));

// CSV of a form's entries (same filters as the list, every page)
router.get('/:id/export', manage, ah(async (req, res) => {
  const formId = intParam(req.params.id);
  const where = await entryWhere({ ...req.query, form_id: formId });
  const rows = await prisma.formEntry.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  const shaped = rows.map(shape);
  // Columns: the form's fields, then any extra keys found in the entries
  const cols = columnsOf(formId);
  for (const e of shaped) for (const v of e.values) if (!cols.some((c) => c.key === v.key)) cols.push({ key: v.key, label: v.label });
  const esc = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const gmt = options.siteOffsetHours(await options.getOptions(['gmt_offset', 'timezone_string']));
  const local = (d) => new Date(d.getTime() + gmt * 3600000).toISOString().replace('T', ' ').slice(0, 19);
  let out = `﻿${['Entry ID', 'Date', ...cols.map((c) => c.label), 'Status', 'IP'].map(esc).join(',')}\n`;
  for (const e of shaped) {
    const byKey = new Map(e.values.map((v) => [v.key, v.value]));
    out += `${[e.id, local(e.date_created), ...cols.map((c) => byKey.get(c.key) || ''), e.status, e.ip].map(esc).join(',')}\n`;
  }
  const slug = formTitle(formId).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `form-${formId}`;
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${slug}-entries-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(out);
}));

// Notification emails of a form: { notifications: [{ isActive, to, subject }] }; { reset: true } goes
// back to the old site's settings
const EMAIL_RE = /^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/;
router.put('/:id/notifications', manage, ah(async (req, res) => {
  const formId = intParam(req.params.id);
  if (!FORMS[formId]) throw new ApiError(404, 'not_found', 'This form is not used by the storefront.');
  const saved = { ...((await options.getOption('form_notifications', {})) || {}) };
  if (req.body && req.body.reset) {
    delete saved[formId];
  } else {
    const list = Array.isArray(req.body && req.body.notifications) ? req.body.notifications : null;
    if (!list) throw badRequest('bad_request', 'Missing notifications.');
    const clean = list.map((n) => ({ isActive: !!n.isActive, to: String(n.to || '').trim(), subject: String(n.subject || '').trim() }));
    for (const n of clean) {
      if (!n.isActive && !n.to) continue;
      const parts = n.to.split(',').map((x) => x.trim()).filter(Boolean);
      if (!parts.length) throw badRequest('bad_email', 'Enter at least one email address to send to.');
      for (const p of parts) if (p !== '{admin_email}' && !EMAIL_RE.test(p)) throw badRequest('bad_email', `"${p}" is not a valid email address.`);
      n.to = parts.join(', ');
      if (!n.subject) throw badRequest('bad_subject', 'Enter a subject.');
    }
    saved[formId] = clean;
  }
  await options.setOption('form_notifications', saved);
  res.json({ notifications: await formNotifications(formId), notifications_customised: Array.isArray(saved[formId]) });
}));

module.exports = router;
