// Attachment helpers: the plugin's getImgs_Data / wp_get_attachment__d / getProductImgSrc,
// wp_get_attachment_image_src() and ACF's acf_get_attachment() array.
const prisma = require('../../../db');
const { mediaUrl } = require('../../../lib/format');
const { wpDateTime } = require('./dates');

// Registered image sizes on gr8health (WordPress defaults + WooCommerce). Used to emulate
// wp_get_attachment_image_src() fallbacks when a size file does not exist.
const SIZE_ORDER = ['thumbnail', 'medium', 'medium_large', 'large', '1536x1536', '2048x2048', 'woocommerce_thumbnail', 'woocommerce_single', 'woocommerce_gallery_thumbnail'];

const cache = new Map();
async function getMedia(id) {
  const n = parseInt(id, 10);
  if (!n) return null;
  if (cache.has(n)) return cache.get(n);
  const m = await prisma.media.findUnique({ where: { id: n } });
  if (cache.size > 5000) cache.clear();
  cache.set(n, m);
  return m;
}
async function getMediaMany(ids) {
  const want = [...new Set(ids.map((x) => parseInt(x, 10)).filter(Boolean))].filter((id) => !cache.has(id));
  if (want.length) {
    const rows = await prisma.media.findMany({ where: { id: { in: want } } });
    for (const r of rows) cache.set(r.id, r);
    for (const id of want) if (!cache.has(id)) cache.set(id, null);
  }
  return new Map(ids.map((id) => [parseInt(id, 10), cache.get(parseInt(id, 10)) || null]));
}
const clearMediaCache = () => cache.clear();

// URL of a size file: same folder as the original
function sizeUrl(media, file) {
  if (!file) return mediaUrl(media.path);
  const dir = media.path.includes('/') ? media.path.slice(0, media.path.lastIndexOf('/') + 1) : '';
  return mediaUrl(`${dir}${file}`);
}

// wp_get_attachment_image_src($id, $size) → [url, width, height, is_intermediate] | false
function imageSrc(media, size = 'full') {
  if (!media) return false;
  const sizes = media.sizes || {};
  if (size !== 'full' && sizes[size] && sizes[size].file) {
    return [sizeUrl(media, sizes[size].file), sizes[size].width || 0, sizes[size].height || 0, true];
  }
  return [mediaUrl(media.path), media.width || 0, media.height || 0, false];
}

// guid of the attachment (the plugin returns $attachment->guid, i.e. the original file URL)
const guid = (media) => (media ? mediaUrl(media.path) : '');

// wp_get_attachment__d($id) → { alt, src, title }
async function attachmentData(id) {
  const m = await getMedia(id);
  // the attachment guid keeps the uploaded file name: for big images WordPress' _wp_attached_file is
  // the "-scaled" copy, the guid is not (true for all 319 scaled attachments in the gr8health dump)
  const src = m ? mediaUrl(String(m.path).replace(/-scaled(\.[A-Za-z0-9]+)$/, '$1')) : '';
  return { alt: m ? m.altText || '' : '', src, title: m ? m.title || '' : '' };
}
// wp_get_attachment__d_sizebased($id) → medium_large src
async function attachmentDataSized(id, size = 'medium_large') {
  const m = await getMedia(id);
  const src = imageSrc(m, size);
  return { alt: m ? m.altText || '' : '', src: src ? src[0] : null, title: m ? m.title || '' : '' };
}

// getImgs_Data($image_id, $gallery_image_ids, $doNotSkipImage)
async function imagesData(imageId, galleryIds = [], doNotSkipImage = false, sized = false) {
  let ids = (galleryIds || []).map((x) => parseInt(x, 10)).filter(Boolean);
  const img = parseInt(imageId, 10) || 0;
  if (ids.length) {
    if (img && (!ids.includes(img) || doNotSkipImage)) ids = [img, ...ids];
  } else if (img) ids = [img];
  else return [];
  await getMediaMany(ids);
  return Promise.all(ids.map((id) => (sized ? attachmentDataSized(id, sized === true ? 'medium_large' : sized) : attachmentData(id))));
}

// getProductImgSrc($image_id) → guid or ''
async function productImgSrc(imageId) {
  if (!imageId) return '';
  return guid(await getMedia(imageId));
}

// acf_get_attachment($id) — the array ACF returns for image/file fields with return_format=array
async function acfAttachment(id) {
  const m = await getMedia(id);
  if (!m) return false;
  const url = mediaUrl(m.path);
  const [type, subtype] = String(m.mimeType || '').split('/');
  const sizes = {};
  for (const s of SIZE_ORDER) {
    const src = imageSrc(m, s);
    sizes[s] = src[0];
    sizes[`${s}-width`] = src[1];
    sizes[`${s}-height`] = src[2];
  }
  return {
    ID: m.id,
    id: m.id,
    title: m.title || '',
    filename: m.fileName || m.path.split('/').pop(),
    filesize: m.fileSize || 0,
    url,
    link: url,
    alt: m.altText || '',
    author: String(m.authorId || 0),
    description: m.description || '',
    caption: m.caption || '',
    name: m.slug || '',
    status: 'inherit',
    uploaded_to: 0,
    date: wpDateTime(m.createdAt),
    modified: wpDateTime(m.updatedAt),
    menu_order: 0,
    mime_type: m.mimeType || '',
    type: type || '',
    subtype: subtype || '',
    icon: '',
    width: m.width || 0,
    height: m.height || 0,
    sizes,
  };
}

module.exports = { getMedia, getMediaMany, clearMediaCache, imageSrc, guid, attachmentData, attachmentDataSized, imagesData, productImgSrc, acfAttachment, sizeUrl };
