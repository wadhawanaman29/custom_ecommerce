// practitioner-ack-log plugin: practitioner_log_insert($data) → PractitionerLog
const prisma = require('../../../db');

// PHP truthiness of a request value
const phpTruthy = (v) => !(v === undefined || v === null || v === false || v === 0 || v === '' || v === '0' || (Array.isArray(v) && !v.length));

// sanitize_email (simplified: strips characters WordPress does not allow; invalid → '')
function sanitizeEmail(v) {
  const s = String(v ?? '').trim();
  const at = s.lastIndexOf('@');
  if (s.length < 6 || at < 1) return '';
  const local = s.slice(0, at).replace(/[^a-zA-Z0-9!#$%&'*+/=?^_`{|}~.-]/g, '');
  const domain = s.slice(at + 1).split('.').map((p) => p.replace(/[^a-z0-9-]/gi, '').replace(/^-+|-+$/g, '')).filter(Boolean);
  if (!local || domain.length < 2) return '';
  return `${local}@${domain.join('.')}`;
}

// intval()
const intval = (v) => { const m = String(v ?? '').trim().match(/^[+-]?\d+/); return m ? parseInt(m[0], 10) : 0; };

function practitionerLogInsert(data) {
  return prisma.practitionerLog.create({
    data: {
      email: sanitizeEmail(data.email).slice(0, 255),
      productId: intval(data.productId),
      recommendedByPractitioner: phpTruthy(data.recommendedByPractitioner),
      usedUnderGuidance: phpTruthy(data.usedUnderGuidance),
      useResponsibly: phpTruthy(data.useResponsibly),
      acknowledgePolicy: phpTruthy(data.acknowledgePolicy),
      ipAddress: data.ipAddress === undefined || data.ipAddress === null || typeof data.ipAddress === 'object' ? '' : String(data.ipAddress).slice(0, 100),
    },
  }).catch((e) => { console.error('[practitioner_log_insert]', e.message); return null; });
}

module.exports = { practitionerLogInsert, phpTruthy, sanitizeEmail, intval };
