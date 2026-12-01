// Shared helpers for the CONTENT / CMS endpoints (pages, blog posts, menus, home page):
// Yoast SEO head data (the plugin's getMetaData), the_content filter chain, get_the_category,
// get_avatar_url with defaults, get_the_excerpt and a few WP lookups.
const crypto = require('crypto');
const prisma = require('../../../db');
const options = require('../../../lib/options');
const { list, metaGet } = require('./meta');
const media = require('./media');
const { stripTags, htmlDecode, FRONTEND_APP_URL, SITE_APP_URL } = require('./wp');
const { phpDate } = require('./dates');

const AVTAR_URL = `${FRONTEND_APP_URL}demo-profile-img.jpg`;

// ───────────────────────── permalinks ─────────────────────────
// get_permalink() with the "/%postname%/" structure (pages keep their parent path)
async function postLink(post) {
  if (!post) return false;
  if (post.type === 'page') {
    if (post.id === Number(await options.getOption('page_on_front', 0))) return `${SITE_APP_URL}/`;
    const parts = [post.slug];
    let parent = post.parentId;
    for (let i = 0; parent && i < 10; i++) {
      const pp = await prisma.post.findUnique({ where: { id: parent }, select: { slug: true, parentId: true } });
      if (!pp) break;
      parts.unshift(pp.slug);
      parent = pp.parentId;
    }
    return `${SITE_APP_URL}/${parts.join('/')}/`;
  }
  if (post.type === 'post') return `${SITE_APP_URL}/${post.slug}/`;
  return `${SITE_APP_URL}/${post.type}/${post.slug}/`;
}

// get_category_link(): /category/<parent>/<child>/
async function categoryLink(term) {
  const parts = [term.slug];
  let parent = term.parentId;
  for (let i = 0; parent && i < 10; i++) {
    const t = await prisma.term.findUnique({ where: { id: parent }, select: { slug: true, parentId: true } });
    if (!t) break;
    parts.unshift(t.slug);
    parent = t.parentId;
  }
  return `${SITE_APP_URL}/category/${parts.join('/')}/`;
}

// ───────────────────────── Yoast ─────────────────────────
const SEPARATORS = {
  'sc-dash': '-', 'sc-ndash': '–', 'sc-mdash': '—', 'sc-colon': ':', 'sc-middot': '·', 'sc-bull': '•', 'sc-star': '*',
  'sc-smstar': '⋆', 'sc-pipe': '|', 'sc-tilde': '~', 'sc-laquo': '«', 'sc-raquo': '»', 'sc-lt': '<', 'sc-gt': '>',
};

async function yoastTitles() {
  const t = await options.getOption('wpseo_titles', null);
  return t && typeof t === 'object' ? t : {};
}

// Yoast's %%excerpt%% for a post: manual excerpt, else the first ~156 chars of the content cut at a word
function yoastExcerpt(post) {
  if (post.excerpt && String(post.excerpt).trim() !== '') return stripTags(post.excerpt);
  if (!post.content) return '';
  let content = String(post.content).replace(/\[\/?[^\]]+\]/g, ''); // strip_shortcodes
  content = stripTags(content);
  if (content.length <= 156) return content;
  // wp_html_excerpt($content, 156) trimmed to a word boundary
  let ex = [...content].slice(0, 157).join(''); // cut at 156 chars, keeping a word that ends exactly there
  const sp = ex.lastIndexOf(' ');
  if (sp > 0) ex = ex.slice(0, sp);
  return ex;
}

// WPSEO_Replace_Vars::replace for the variables used on this site
async function yoastReplace(template, vars) {
  if (template === null || template === undefined || template === '') return '';
  const titles = await yoastTitles();
  const sep = SEPARATORS[titles.separator || 'sc-dash'] || '-';
  const sitename = (titles.website_name) || htmlDecode(await options.getOption('blogname', '')) || '';
  const map = {
    sep, sitename, sitedesc: htmlDecode(await options.getOption('blogdescription', '')) || '', page: '',
    title: vars.title ?? '', term_title: vars.term_title ?? '', excerpt: vars.excerpt ?? '', excerpt_only: vars.excerpt ?? '',
    category: vars.category ?? '', primary_category: vars.category ?? '', name: vars.name ?? '',
    currentyear: phpDate('Y'), currentmonth: phpDate('F'), currentday: phpDate('j'), currentdate: phpDate('F j, Y'),
    term_description: vars.term_description ?? '', category_description: vars.term_description ?? '', tag_description: vars.term_description ?? '',
  };
  let out = String(template).replace(/%%([a-z_]+)%%/gi, (m, v) => (Object.prototype.hasOwnProperty.call(map, v) ? map[v] : ''));
  out = out.replace(/\s+/g, ' ').trim();
  // remove separators duplicated by empty variables ("A - - B" → "A - B") and dangling ones
  const s = sep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  out = out.replace(new RegExp(`(${s})(\\s*${s})+`, 'g'), '$1');
  out = out.replace(new RegExp(`^\\s*${s}\\s*|\\s*${s}\\s*$`, 'g'), '');
  return out.trim();
}

// getMetaData($pid): content_score / focuskw from post meta, title/description/og_url as Yoast's
// get_head would print them for the post's permalink.
async function seoMetaForPost(post) {
  const meta = post.meta;
  const titles = await yoastTitles();
  const t = post.type;
  const title = htmlDecode(post.title);
  const vars = { title, excerpt: yoastExcerpt(post) };
  let seoTitle = metaGet(meta, '_yoast_wpseo_title', '');
  seoTitle = await yoastReplace(seoTitle || titles[`title-${t}`] || '%%title%% %%sep%% %%sitename%%', vars);
  const ogMeta = metaGet(meta, '_yoast_wpseo_opengraph-title', '');
  const ogTitle = ogMeta ? await yoastReplace(ogMeta, vars) : seoTitle;
  let desc = metaGet(meta, '_yoast_wpseo_metadesc', '');
  desc = await yoastReplace(desc || titles[`metadesc-${t}`] || '', vars);
  const canonical = metaGet(meta, '_yoast_wpseo_canonical', '');
  return {
    content_score: String(metaGet(meta, '_yoast_wpseo_content_score', '')),
    metadesc: desc === '' ? null : desc,
    focuskw: String(metaGet(meta, '_yoast_wpseo_focuskw', '')),
    title: ogTitle,
    og_title: ogTitle,
    og_url: canonical || await postLink(post),
  };
}

// getMetaData($catId, true) for a blog category. Note the plugin reads content_score/focuskw with
// get_post_meta($termId) — i.e. from whatever POST has the term's id.
async function seoMetaForCategory(term) {
  const titles = await yoastTitles();
  const tm = await options.getOption('wpseo_taxonomy_meta', {});
  const own = ((tm && tm.category) || {})[term.id] || {};
  const vars = { term_title: htmlDecode(term.name), title: htmlDecode(term.name), term_description: stripTags(term.description || ''), excerpt: '' };
  const seoTitle = await yoastReplace(own.wpseo_title || titles['title-tax-category'] || '%%term_title%% %%sep%% %%sitename%%', vars);
  const ogTitle = own['wpseo_opengraph-title'] ? await yoastReplace(own['wpseo_opengraph-title'], vars) : seoTitle;
  const desc = await yoastReplace(own.wpseo_desc || titles['metadesc-tax-category'] || '', vars);
  const samePost = await prisma.post.findUnique({ where: { id: term.id }, select: { meta: true } });
  const pm = samePost ? samePost.meta : [];
  return {
    content_score: String(metaGet(pm, '_yoast_wpseo_content_score', '')),
    metadesc: desc === '' ? null : desc,
    focuskw: String(metaGet(pm, '_yoast_wpseo_focuskw', '')),
    title: ogTitle,
    og_title: ogTitle,
    og_url: own.wpseo_canonical || await categoryLink(term),
  };
}

// ───────────────────────── posts / terms ─────────────────────────
// get_the_category($id): category terms ordered by name
async function postCategories(postId) {
  const rows = await prisma.term.findMany({ where: { taxonomy: 'category', posts: { some: { id: postId } } } });
  return rows.sort((a, b) => cmpName(a.name, b.name));
}
// MySQL utf8mb4_unicode-ish ordering (case-insensitive)
const cmpName = (a, b) => {
  const x = String(a).toLowerCase(); const y = String(b).toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
};

// get_field('color', 'category_<id>')
async function categoryColor(term) {
  if (!term) return null;
  const acf = require('./acf');
  return acf.getField('color', acf.term(term));
}

// wp_get_attachment_image_src(get_post_thumbnail_id($id), 'single-post-thumbnail')[0], or ''
async function thumbnailUrl(post, size = 'single-post-thumbnail') {
  if (!post.featuredMediaId) return '';
  const m = await media.getMedia(post.featuredMediaId);
  if (!m) return '';
  const src = media.imageSrc(m, size);
  return src ? src[0] : '';
}

// get_avatar_url($userId, ['default' => AVTAR_URL, 'size' => N]) with the wp-user-avatars plugin
function avatar(user, { size = 96, def = null } = {}) {
  const meta = list(user && user.meta);
  const av = (meta.find((m) => m.key === 'wp_user_avatars') || {}).value;
  if (av && typeof av === 'object' && av.full) {
    if (av[size]) return av[size];
    return String(av.full).replace(/(\.[a-z]+)$/i, `-${size}x${size}$1`);
  }
  const hash = crypto.createHash('md5').update(String((user && user.email) || '').trim().toLowerCase()).digest('hex');
  const d = def ? encodeURIComponent(def) : 'mm';
  return `https://secure.gravatar.com/avatar/${hash}?s=${size}&d=${d}&r=g`;
}

// get_the_excerpt($post): a manual excerpt is returned as stored (texturize runs on the_excerpt
// only); otherwise wp_trim_excerpt of the rendered content (55 words + ' [&hellip;]')
function excerpt(post) {
  if (post.excerpt && String(post.excerpt) !== '') return String(post.excerpt);
  let text = String(post.content || '');
  text = stripShortcodes(text);
  text = excerptRemoveBlocks(text);
  text = theContent(text);
  text = text.replace(/\]\]>/g, ']]&gt;');
  text = stripTags(text);
  const words = text.split(/[\n\r\t ]+/).filter(Boolean);
  if (words.length > 55) return `${words.slice(0, 55).join(' ')} [&hellip;]`;
  return words.join(' ');
}

// strip_shortcodes() for the registered shortcodes found in content
const stripShortcodes = (t) => String(t)
  .replace(/\[(caption|wp_caption)([^\]]*)\]([\s\S]*?)\[\/\1\]/g, '')
  .replace(/\[(woocommerce_[a-z_]+|ti_wishlistsview)(?=[\s\]/])[^\]]*\]/g, '');

// excerpt_remove_blocks(): keep only text-ish blocks (and those nested in columns/group)
const EXCERPT_BLOCKS = ['core/freeform', 'core/heading', 'core/html', 'core/list', 'core/media-text', 'core/paragraph', 'core/preformatted', 'core/pullquote', 'core/quote', 'core/table', 'core/verse'];
const EXCERPT_WRAPPERS = ['core/columns', 'core/column', 'core/group'];
function excerptRemoveBlocks(content) {
  if (!content.includes('<!-- wp:')) return content;
  const root = parseBlocks(content);
  let out = '';
  const walk = (blocks, nested) => {
    for (const b of blocks) {
      if (typeof b === 'string') { if (!nested) out += b; continue; }
      if (EXCERPT_BLOCKS.includes(b.name)) out += renderBlock(b);
      else if (EXCERPT_WRAPPERS.includes(b.name)) walk(b.parts.filter((p) => typeof p !== 'string'), true);
    }
  };
  walk(root.parts, false);
  return out;
}

// ───────────────────────── the_content ─────────────────────────
// Faithful-enough port of WordPress' wpautop() (wp-includes/formatting.php)
const ALLBLOCKS = '(?:table|thead|tfoot|caption|col|colgroup|tbody|tr|td|th|div|dl|dd|dt|ul|ol|li|pre|form|map|area|blockquote|address|style|p|h[1-6]|hr|fieldset|legend|section|article|aside|hgroup|header|footer|nav|figure|figcaption|details|menu|summary)';
function wpautop(text, br = true) {
  let pee = String(text ?? '');
  const preTags = {};
  if (pee.trim() === '') return '';
  pee = `${pee}\n`;
  if (pee.includes('<pre')) {
    const parts = pee.split('</pre>');
    const last = parts.pop();
    pee = '';
    parts.forEach((part, i) => {
      const start = part.indexOf('<pre');
      if (start === -1) { pee += part; return; }
      const name = `<pre wp-pre-tag-${i}></pre>`;
      preTags[name] = `${part.slice(start)}</pre>`;
      pee += part.slice(0, start) + name;
    });
    pee += last;
  }
  pee = pee.replace(/<br\s*\/?>\s*<br\s*\/?>/g, '\n\n');
  pee = pee.replace(new RegExp(`(<${ALLBLOCKS}[\\s/>])`, 'g'), '\n\n$1');
  pee = pee.replace(new RegExp(`(</${ALLBLOCKS}>)`, 'g'), '$1\n\n');
  pee = pee.replace(/<hr\s*?\/?>/g, '<hr />\n\n');
  pee = pee.replace(/\r\n|\r/g, '\n');
  // wp_replace_in_html_tags: newlines inside tags → placeholder
  pee = pee.replace(/<[^>]*>/g, (tag) => tag.replace(/\n/g, ' <!-- wpnl --> '));
  if (pee.includes('<option')) {
    pee = pee.replace(/\s*<option/g, '<option').replace(/<\/option>\s*/g, '</option>');
  }
  if (pee.includes('</object>')) {
    pee = pee.replace(/(<object[^>]*>)\s*/g, '$1').replace(/\s*<\/object>/g, '</object>').replace(/\s*(<\/?(?:param|embed)[^>]*>)\s*/g, '$1');
  }
  if (pee.includes('<source') || pee.includes('<track')) {
    pee = pee.replace(/([<\[](?:audio|video)[^>\]]*[>\]])\s*/g, '$1').replace(/\s*([<\[]\/(?:audio|video)[>\]])/g, '$1').replace(/\s*(<(?:source|track)[^>]*>)\s*/g, '$1');
  }
  if (pee.includes('<figcaption')) {
    pee = pee.replace(/\s*(<figcaption[^>]*>)/g, '$1').replace(/<\/figcaption>\s*/g, '</figcaption>');
  }
  pee = pee.replace(/\n\n+/g, '\n\n');
  const pees = pee.split(/\n\s*\n/).filter((x) => x !== '');
  pee = '';
  for (const tinkle of pees) pee += `<p>${tinkle.replace(/^\s+|\s+$/g, '')}</p>\n`;
  pee = pee.replace(/<p>\s*<\/p>/g, '');
  pee = pee.replace(/<p>([^<]+)<\/(div|address|form)>/g, '<p>$1</p></$2>');
  pee = pee.replace(new RegExp(`<p>\\s*(</?${ALLBLOCKS}[^>]*>)\\s*</p>`, 'g'), '$1');
  pee = pee.replace(/<p>(<li.+?)<\/p>/g, '$1');
  pee = pee.replace(/<p><blockquote([^>]*)>/gi, '<blockquote$1><p>');
  pee = pee.replace(/<\/blockquote><\/p>/g, '</p></blockquote>');
  pee = pee.replace(new RegExp(`<p>\\s*(</?${ALLBLOCKS}[^>]*>)`, 'g'), '$1');
  pee = pee.replace(new RegExp(`(</?${ALLBLOCKS}[^>]*>)\\s*</p>`, 'g'), '$1');
  if (br) {
    pee = pee.replace(/<(script|style|svg|math)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g, (m) => m.replace(/\n/g, '<WPPreserveNewline />'));
    pee = pee.replace(/<br>|<br\/>/g, '<br />');
    pee = pee.replace(/(<br \/>)?\s*\n/g, (m, b) => (b ? m : '<br />\n'));
    pee = pee.replace(/<WPPreserveNewline \/>/g, '\n');
  }
  pee = pee.replace(new RegExp(`(</?${ALLBLOCKS}[^>]*>)\\s*<br />`, 'g'), '$1');
  pee = pee.replace(/<br \/>(\s*<\/?(?:p|li|div|dl|dd|dt|th|pre|td|ul|ol)[^>]*>)/g, '$1');
  pee = pee.replace(/\n<\/p>$/g, '</p>');
  for (const [k, v] of Object.entries(preTags)) pee = pee.replace(k, v);
  if (pee.includes('<!-- wpnl -->')) pee = pee.replace(/ <!-- wpnl --> |<!-- wpnl -->/g, '\n');
  return pee;
}

// ── wptexturize() port (WordPress 6.x, default en quotes) ──
const SP = '(?:[\\r\\n\\t ]|\\u00a0|&nbsp;)';
const ZEND = '(?=\\n?$)'; // PHP \Z
const OPEN_Q = '&#8220;'; const CLOSE_Q = '&#8221;'; const CLOSE_SQ = '&#8217;'; const OPEN_SQ = '&#8216;'; const APOS = '&#8217;';
const PRIME = '&#8242;'; const DPRIME = '&#8243;'; const EN = '&#8211;'; const EM = '&#8212;';
const APOS_FLAG = '<!--apos-->'; const OSQ_FLAG = '<!--osq-->'; const OQ_FLAG = '<!--oq-->';
const COCKNEY = ["'tain't", "'twere", "'twas", "'tis", "'twill", "'til", "'bout", "'nuff", "'round", "'cause", "'em"];
const STATIC = [['...', '&#8230;'], ['``', OPEN_Q], ["''", CLOSE_Q], [' (tm)', ' &#8482;'], ...COCKNEY.map((c) => [c, c.replace(/'/g, '&#8217;')])];
const DYN_APOS = [
  [new RegExp(`'(\\d\\d)'(?=${ZEND}|[.,:;!?)}\\-\\]]|&gt;|${SP})`, 'g'), `${APOS_FLAG}$1${CLOSE_SQ}`],
  [new RegExp(`'(\\d\\d)"(?=${ZEND}|[.,:;!?)}\\-\\]]|&gt;|${SP})`, 'g'), `${APOS_FLAG}$1${CLOSE_Q}`],
  [new RegExp(`'(?=\\d\\d(?:${ZEND}|(?![%\\d]|[.,]\\d)))`, 'g'), APOS_FLAG],
  [new RegExp(`(?<=^|${SP})'(\\d[.,\\d]*)'`, 'g'), `${OSQ_FLAG}$1${CLOSE_SQ}`],
  [new RegExp(`(?<=^|[([{"\\-]|&lt;|${SP})'`, 'g'), OSQ_FLAG],
  [new RegExp(`(?<!${SP})'(?!${ZEND}|[.,:;!?"'(){}[\\]\\-]|&[lg]t;|${SP})`, 'g'), APOS_FLAG],
];
const DYN_QUOTE = [
  [new RegExp(`(?<=^|${SP})"(\\d[.,\\d]*)"`, 'g'), `${OQ_FLAG}$1${CLOSE_Q}`],
  [new RegExp(`(?<=^|[([{\\-]|&lt;|${SP})"(?!${SP})`, 'g'), OQ_FLAG],
];
const DYN_DASH = [
  [/---/g, EM],
  [new RegExp(`(?<=^|${SP})--(?=$|${SP})`, 'g'), EM],
  [/(?<!xn)--/g, EN],
  [new RegExp(`(?<=^|${SP})-(?=$|${SP})`, 'g'), EN],
];
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const countMatches = (s, re) => (s.match(re) || []).length;

function texturizePrimes(haystack, needle, prime, openQuote, closeQuote) {
  const flag = '<!--wp-prime-or-quote-->';
  const quotePattern = new RegExp(`${reEsc(needle)}(?=${ZEND}|[.,:;!?)}\\-\\]]|&gt;|${SP})`, 'g');
  const primePattern = new RegExp(`(?<=\\d)${reEsc(needle)}`, 'g');
  const flagAfterDigit = new RegExp(`(?<=\\d)${reEsc(flag)}`, 'g');
  const flagNoDigit = new RegExp(`(?<!\\d)${reEsc(flag)}`, 'g');
  const sentences = haystack.split(openQuote);
  for (let key = 0; key < sentences.length; key++) {
    let s = sentences[key];
    if (!s.includes(needle)) continue;
    if (key !== 0 && !s.includes(closeQuote)) {
      const count = countMatches(s, quotePattern);
      s = s.replace(quotePattern, flag);
      if (count > 1) {
        const count2 = countMatches(s, flagNoDigit);
        s = s.replace(flagNoDigit, closeQuote);
        if (count2 === 0) {
          const pos = s.includes(`${flag}.`) ? s.lastIndexOf(`${flag}.`) : s.lastIndexOf(flag);
          s = s.slice(0, pos) + closeQuote + s.slice(pos + flag.length);
        }
        s = s.replace(primePattern, prime).replace(flagAfterDigit, prime).split(flag).join(closeQuote);
      } else if (count === 1) {
        s = s.split(flag).join(closeQuote).replace(primePattern, prime);
      } else {
        s = s.replace(primePattern, prime);
      }
    } else {
      s = s.replace(primePattern, prime).replace(quotePattern, closeQuote);
    }
    if (needle === '"' && s.includes('"')) s = s.split('"').join(closeQuote);
    sentences[key] = s;
  }
  return sentences.join(openQuote);
}

// texturize one text chunk (no tags)
function texturize(text) {
  let curl = String(text);
  for (const [a, b] of STATIC) curl = curl.split(a).join(b);
  if (curl.includes("'")) {
    for (const [re, rep] of DYN_APOS) curl = curl.replace(re, rep);
    curl = texturizePrimes(curl, "'", PRIME, OSQ_FLAG, CLOSE_SQ);
    curl = curl.split(APOS_FLAG).join(APOS).split(OSQ_FLAG).join(OPEN_SQ);
  }
  if (curl.includes('"')) {
    for (const [re, rep] of DYN_QUOTE) curl = curl.replace(re, rep);
    curl = texturizePrimes(curl, '"', DPRIME, OQ_FLAG, CLOSE_Q);
    curl = curl.split(OQ_FLAG).join(OPEN_Q);
  }
  if (curl.includes('-')) for (const [re, rep] of DYN_DASH) curl = curl.replace(re, rep);
  if (/(?<=\d)x\d/.test(curl)) curl = curl.replace(/\b(0[\d.,]+|[1-9][\d.,]*)x(\d[\d.,]*)\b/g, '$1&#215;$2');
  return curl.replace(/&(?!#(?:\d+|x[a-f0-9]+);|[a-z1-4]{1,8};)/gi, '&#038;');
}

// wptexturize($html): texturize text between tags/comments/shortcodes, skipping
// pre/code/kbd/style/script/tt elements and [code] shortcodes
const TEX_SPLIT = /(<!--[\s\S]*?(?:-->|$)|<[^>]*>?|\[\[?\/?[a-zA-Z0-9_-]+(?=[\s\]/])(?:[^[\]<>]+|<[^[\]>]*>)*\]\]?)/;
const NO_TEX = ['pre', 'code', 'kbd', 'style', 'script', 'tt'];
function pushPop(text, stack, disabled) {
  let opening; let off;
  if (text[1] !== '/') { opening = true; off = 1; } else if (!stack.length) return; else { opening = false; off = 2; }
  const sp = text.indexOf(' ');
  const tag = sp === -1 ? text.slice(off, -1) : text.slice(off, sp);
  if (disabled.includes(tag)) { if (opening) stack.push(tag); else if (stack[stack.length - 1] === tag) stack.pop(); }
}
function texturizeHtml(html) {
  const text = String(html ?? '');
  if (text === '') return text;
  const parts = text.split(TEX_SPLIT);
  const noTags = []; const noSc = [];
  let out = '';
  for (let curl of parts) {
    if (curl === undefined || curl === '') continue;
    const first = curl[0];
    if (first === '<') {
      if (!curl.startsWith('<!--')) {
        curl = curl.replace(/&(?!#(?:\d+|x[a-f0-9]+);|[a-z1-4]{1,8};)/gi, '&#038;');
        pushPop(curl, noTags, NO_TEX);
      }
    } else if (curl.trim() === '') {
      // whitespace only
    } else if (first === '[' && /^\[\[?\/?[a-zA-Z0-9_-]+(?=[\s\]/])/.test(curl)) {
      if (!(curl.startsWith('[[') && curl.endsWith(']]')) && !curl.endsWith('/]')) pushPop(`<${curl.slice(1, -1)}>`, noSc, ['code']);
    } else if (!noTags.length && !noSc.length) {
      curl = texturize(curl);
    }
    out += curl;
  }
  return out;
}

// ── do_blocks(): parse block comments, render the few dynamic/filtered core blocks ──
function parseBlocks(html) {
  const re = /<!--\s+(\/)?wp:([a-z][a-z0-9_-]*(?:\/[a-z][a-z0-9_-]*)?)\s+(\{[\s\S]*?\}\s+)?(\/)?-->/g;
  const root = { name: null, attrs: {}, parts: [] };
  const stack = [root];
  let last = 0; let m;
  while ((m = re.exec(html))) {
    const cur = stack[stack.length - 1];
    if (m.index > last) cur.parts.push(html.slice(last, m.index));
    last = re.lastIndex;
    const [, closer, rawName, json, void_] = m;
    const name = rawName.includes('/') ? rawName : `core/${rawName}`;
    let attrs = {};
    if (json) { try { attrs = JSON.parse(json); } catch { attrs = {}; } }
    if (closer) { if (stack.length > 1) stack.pop(); continue; }
    const block = { name, attrs, parts: [] };
    cur.parts.push(block);
    if (!void_) stack.push(block);
  }
  if (last < html.length) stack[stack.length - 1].parts.push(html.slice(last));
  return root;
}
function renderBlock(b) {
  let html = b.parts.map((p) => (typeof p === 'string' ? p : renderBlock(p))).join('');
  if (b.name === 'core/shortcode') html = wpautop(html);
  if (b.name === 'core/list') html = html.replace(/<(ul|ol)\b([^>]*)>/, (t, tag, attrs) => {
    if (/\sclass="/.test(attrs)) return /\bwp-block-list\b/.test(attrs) ? t : `<${tag}${attrs.replace(/\sclass="([^"]*)"/, (x, c) => ` class="${c ? `${c} ` : ''}wp-block-list"`)}>`;
    return `<${tag} class="wp-block-list"${attrs}>`;
  });
  return html;
}
const doBlocks = (html) => renderBlock(parseBlocks(html));

// shortcode_unautop: unwrap paragraphs around standalone shortcodes
const shortcodeUnautop = (pee) => pee.replace(/<p>\s*(\[[a-zA-Z0-9_-]+[^\]]*\](?:[\s\S]*?\[\/[a-zA-Z0-9_-]+\])?)\s*<\/p>/g, '$1');

// ── wp_filter_content_tags(): width/height, srcset/sizes, decoding/loading, auto sizes ──
// wp_constrain_dimensions($w, $h, $maxW) (no max height)
function constrainDimensions(cw, ch, maxW) {
  let ratio = 1; let didW = false;
  if (maxW > 0 && cw > 0 && cw > maxW) { ratio = maxW / cw; didW = true; }
  let w = Math.max(1, Math.round(cw * ratio)); const h = Math.max(1, Math.round(ch * ratio));
  if (didW && w === maxW - 1) w = maxW;
  return [w, h];
}
// wp_image_matches_ratio()
function matchesRatio(sw, sh, tw, th) {
  let c; let e;
  if (sw > tw) { c = constrainDimensions(sw, sh, tw); e = [tw, th]; } else { c = constrainDimensions(tw, th, sw); e = [sw, sh]; }
  return Math.abs(c[0] - e[0]) <= 1 && Math.abs(c[1] - e[1]) <= 1;
}
const attr = (tag, name) => { const m = tag.match(new RegExp(` ${name}="([^"]*)"`)); return m ? m[1] : null; };
// sizes of an attachment as WordPress metadata: [{file,width,height}] + the full size last
function metaSizes(m) {
  const sizes = Object.values(m.sizes || {}).filter((x) => x && x.file).map((x) => ({ file: x.file, width: Number(x.width) || 0, height: Number(x.height) || 0, mime: x['mime-type'] }));
  const base = m.path.split('/').pop();
  const thumb = (m.sizes || {}).thumbnail;
  if (!(thumb && thumb['mime-type'] === 'image/gif')) sizes.push({ file: base, width: m.width || 0, height: m.height || 0 });
  return sizes;
}
// wp_calculate_image_srcset()
function imageSrcset(w, h, src, m) {
  if (w < 1) return false;
  const dir = m.path.includes('/') ? m.path.slice(0, m.path.lastIndexOf('/') + 1) : '';
  const sources = new Map(); let srcMatched = false; let first = null;
  for (const img of metaSizes(m)) {
    let isSrc = false;
    if (!srcMatched && src.includes(dir + img.file)) { srcMatched = true; isSrc = true; }
    if (img.width > 2048 && !isSrc) continue;
    if (matchesRatio(w, h, img.width, img.height)) {
      const url = media.sizeUrl(m, img.file);
      if (isSrc) { first = [img.width, url]; sources.delete(img.width); } else if (first && first[0] === img.width) first[1] = url; else sources.set(img.width, url);
    }
  }
  const list = first ? [first, ...sources] : [...sources];
  if (!srcMatched || list.length < 2) return false;
  return list.map(([wd, url]) => `${url} ${wd}w`).join(', ');
}
function addSrcsetAndSizes(tag, m) {
  if (!m || !m.sizes || !Object.keys(m.sizes).length) return tag;
  const src = attr(tag, 'src');
  if (!src) return tag;
  const edit = m.path.match(/-e[0-9]{13}/);
  if (edit && !src.split('/').pop().includes(edit[0])) return tag;
  let w = parseInt(attr(tag, 'width'), 10) || 0; let h = parseInt(attr(tag, 'height'), 10) || 0;
  if (!w || !h) {
    const fn = src.split('/').pop();
    const hit = metaSizes(m).find((x) => x.file === fn);
    if (hit) { w = hit.width; h = hit.height; }
  }
  if (!w || !h) return tag;
  const srcset = imageSrcset(w, h, src, m);
  if (!srcset) return tag;
  return tag.replace(/<img ([^>]+?)[/ ]*>/, `<img $1 srcset="${srcset}" sizes="(max-width: ${w}px) 100vw, ${w}px" />`);
}
function filterContentTags(html, mediaById) {
  return html.replace(/<(img|iframe)\s[^>]+>/gi, (tag, name) => {
    let t = tag;
    if (name.toLowerCase() === 'img') {
      const idm = t.match(/wp-image-(\d+)/i);
      const m = idm && mediaById ? mediaById.get(Number(idm[1])) : null;
      if (m) {
        if (!/ width=/.test(t) && !/ height=/.test(t)) {
          const src = attr(t, 'src') || '';
          const hit = metaSizes(m).find((x) => x.file === src.split('/').pop());
          if (hit && hit.width && hit.height) t = t.replace('<img', `<img width="${hit.width}" height="${hit.height}" `);
        }
        if (!/ srcset=/.test(t) && !/ sizes=/.test(t)) t = addSrcsetAndSizes(t, m);
      }
      // Outside the main loop (REST) WordPress lazy-loads every image that has dimensions
      if (!/\sdecoding=/.test(t)) t = t.replace(/^<img/i, '<img decoding="async"');
      if (!/\sloading=/.test(t) && / width=/.test(t) && / height=/.test(t)) t = t.replace(/^<img/i, '<img loading="lazy"');
      if (/\sloading="lazy"/.test(t) && / sizes="/.test(t) && !/ sizes="\s*auto/.test(t)) t = t.replace(/ sizes="/, ' sizes="auto, ');
    } else if (!/\sloading=/.test(t) && / width=/.test(t) && / height=/.test(t)) {
      t = t.replace(/^<iframe/i, '<iframe loading="lazy"');
    }
    return t;
  });
}

// do_shortcode() for the shortcodes registered on gr8health that appear in content
function captionShortcode(attrs, inner) {
  const a = {};
  for (const m of String(attrs).matchAll(/([a-z_]+)="([^"]*)"/gi)) a[m[1].toLowerCase()] = m[2];
  let body = inner || '';
  let caption = a.caption || '';
  if (!caption) {
    const mm = body.match(/((?:<a [^>]+>\s*)?<img [^>]+>(?:\s*<\/a>)?)([\s\S]*)/i);
    if (mm) { body = mm[1]; caption = mm[2].trim(); }
  }
  const width = parseInt(a.width, 10) || 0;
  if (width < 1 || !caption) return body;
  // img_caption_shortcode() without html5 caption theme support (headless-theme): <div> + <p>
  const id = a.id ? a.id.replace(/[^\w-]/g, '') : '';
  const capIdVal = id ? `caption-${id.replace(/_/g, '-')}` : '';
  if (capIdVal) body = body.replace(/<img /, `<img aria-describedby="${capIdVal}" `);
  const idAttr = id ? `id="${id}" ` : '';
  const capId = capIdVal ? `id="${capIdVal}" ` : '';
  const cls = `wp-caption ${a.align || 'alignnone'}${a.class ? ` ${a.class}` : ''}`.trim();
  return `<div ${idAttr}style="width: ${width + 10}px" class="${cls}">${body}<p ${capId}class="wp-caption-text">${caption}</p></div>`;
}
function doShortcode(html) {
  if (!html.includes('[')) return html;
  return html
    .replace(/\[(caption|wp_caption)([^\]]*)\]([\s\S]*?)\[\/\1\]/g, (m, n, attrs, inner) => captionShortcode(attrs, inner))
    // WooCommerce page shortcodes in a REST request: no cart/session → only my_account prints its wrapper
    .replace(/\[(woocommerce_[a-z_]+|ti_wishlistsview)(?=[\s\]/])[^\]]*\]/g, (m, n) => (n === 'woocommerce_my_account' ? '<div class="woocommerce"></div>' : ''));
}

// convert_smilies is a no-op for content without smiley codes in text; capital_P_dangit
const capitalPDangit = (t) => t.replace(/(\s|[(>&#8216;&#8220;"']|^)Wordpress\b/g, '$1WordPress');

// apply_filters('the_content', $content) — do_blocks, wptexturize, convert_smilies, wpautop,
// shortcode_unautop, prepend_attachment, wp_filter_content_tags, do_shortcode, convert_chars
// mediaById: Map of attachments for wp-image-N images (theContentAsync loads it); without it no srcset
function theContent(content, { noShortcodes = false, mediaById = null } = {}) {
  let c = String(content ?? '');
  const hasBlocks = c.includes('<!-- wp:');
  if (hasBlocks) c = doBlocks(c);
  c = texturizeHtml(c);
  if (!hasBlocks) c = wpautop(c);
  c = shortcodeUnautop(c);
  c = capitalPDangit(c);
  if (!noShortcodes) c = doShortcode(c);
  c = filterContentTags(c, mediaById);
  return c;
}
async function theContentAsync(content) {
  const ids = [...String(content ?? '').matchAll(/wp-image-(\d+)/gi)].map((m) => Number(m[1]));
  const mediaById = ids.length ? await media.getMediaMany(ids) : null;
  return theContent(content, { mediaById });
}

module.exports = {
  AVTAR_URL, postLink, categoryLink, yoastReplace, yoastExcerpt, seoMetaForPost, seoMetaForCategory, postCategories, categoryColor,
  thumbnailUrl, avatar, excerpt, theContent, theContentAsync, wpautop, texturizeHtml, texturize, cmpName,
};
