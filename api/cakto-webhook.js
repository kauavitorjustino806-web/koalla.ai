// Cakto -> libera plano Vip/Super automaticamente
// Env: CAKTO_WEBHOOK_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY

const VIP_CODES = ['ub9t4fv'];
const SUPER_CODES = ['dfy8o6g'];

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS, GET');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function detectPlan(data) {
  const safeData = Object.assign({}, data || {});
  delete safeData.customer;
  delete safeData.buyer;
  delete safeData.shipping;
  delete safeData.address;

  const blob = JSON.stringify(safeData).toLowerCase();
  for (const code of SUPER_CODES) {
    if (blob.includes(code)) return 'super';
  }
  for (const code of VIP_CODES) {
    if (blob.includes(code)) return 'vip';
  }

  const productText = (
    (data?.product?.name || '') + ' ' +
    (data?.offer?.name || '') + ' ' +
    (data?.plan?.name || '') + ' ' +
    (data?.checkoutUrl || '')
  ).toLowerCase();

  if (productText.includes('super')) return 'super';
  if (productText.includes('vip')) return 'vip';
  return null;
}

async function upsertPlan(email, plan, orderId) {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.warn('Supabase service role não configurada — plano não persistido:', email, plan);
    return { ok: false, reason: 'no_supabase' };
  }
  const endpoint = url.replace(/\/$/, '') + '/rest/v1/koalla_subscriptions';
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=representation',
    },
    body: JSON.stringify({
      email: String(email).toLowerCase().trim(),
      plan,
      cakto_order_id: orderId || null,
      updated_at: new Date().toISOString(),
    }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    console.error('Supabase upsert fail', res.status, txt);
    return { ok: false, reason: txt || String(res.status) };
  }
  return { ok: true };
}

export default async function handler(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method === 'GET') {
    return res.status(200).json({
      ok: true,
      message: 'Webhook Cakto ativo. Use POST (purchase_approved).',
    });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body || '{}'); } catch (_) { body = {}; }
  }
  body = body || {};

  const secret = String(process.env.CAKTO_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    return res.status(500).json({ error: 'CAKTO_WEBHOOK_SECRET não configurada no Vercel' });
  }
  if (String(body.secret || '').trim() !== secret) {
    return res.status(401).json({ error: 'Secret inválido' });
  }

  const event = String(body.event || '');
  const data = body.data || {};
  const email = (data.customer && data.customer.email) || data.email || null;

  if (event === 'purchase_approved' || event === 'subscription_renewed' || event === 'subscription_created') {
    const plan = detectPlan(data);
    if (!email || !plan) {
      console.warn('Webhook sem email/plano', { email, plan, event });
      return res.status(200).json({ ok: true, ignored: true, reason: 'missing email or plan' });
    }
    const saved = await upsertPlan(email, plan, data.id || data.refId);
    return res.status(200).json({ ok: true, email, plan, saved: saved.ok });
  }

  if (event === 'refund' || event === 'chargeback' || event === 'subscription_canceled' || event === 'subscription_expired') {
    if (email) await upsertPlan(email, 'baby', data.id || null);
    return res.status(200).json({ ok: true, event, email, plan: 'baby' });
  }

  return res.status(200).json({ ok: true, event, ignored: true });
}
