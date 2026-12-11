// Consulta plano pago pelo e-mail (após webhook Cakto)
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

export default async function handler(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const email = String(req.query.email || '').toLowerCase().trim();
  if (!email || !email.includes('@')) {
    return res.status(400).json({ error: 'email obrigatório' });
  }

  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    return res.status(200).json({ plan: null, source: 'none' });
  }

  try {
    const endpoint =
      url.replace(/\/$/, '') +
      '/rest/v1/koalla_subscriptions?email=eq.' +
      encodeURIComponent(email) +
      '&select=plan,updated_at&limit=1';
    const r = await fetch(endpoint, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
      },
    });
    const rows = await r.json().catch(() => []);
    if (!r.ok || !Array.isArray(rows) || !rows.length) {
      return res.status(200).json({ plan: null, source: 'db' });
    }
    const plan = rows[0].plan;
    if (plan === 'vip' || plan === 'super' || plan === 'baby') {
      return res.status(200).json({ plan, source: 'db', updated_at: rows[0].updated_at });
    }
    return res.status(200).json({ plan: null, source: 'db' });
  } catch (e) {
    console.error(e);
    return res.status(200).json({ plan: null, source: 'error' });
  }
}
