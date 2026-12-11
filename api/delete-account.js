// Exclui a conta autenticada do Supabase + conversas + assinatura
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

export default async function handler(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) {
    return res.status(500).json({ error: 'Supabase não configurado no servidor' });
  }

  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) {
    return res.status(401).json({ error: 'Token ausente' });
  }

  try {
    const userRes = await fetch(url + '/auth/v1/user', {
      headers: { apikey: key, Authorization: 'Bearer ' + token },
    });
    if (!userRes.ok) return res.status(401).json({ error: 'Sessão inválida' });
    const user = await userRes.json();
    if (!user || !user.id) return res.status(401).json({ error: 'Usuário não encontrado' });

    await fetch(url + '/rest/v1/conversations?user_id=eq.' + encodeURIComponent(user.id), {
      method: 'DELETE',
      headers: { apikey: key, Authorization: 'Bearer ' + key },
    });

    if (user.email) {
      await fetch(url + '/rest/v1/koalla_subscriptions?email=eq.' + encodeURIComponent(user.email.toLowerCase()), {
        method: 'DELETE',
        headers: { apikey: key, Authorization: 'Bearer ' + key },
      });
    }

    const delRes = await fetch(url + '/auth/v1/admin/users/' + encodeURIComponent(user.id), {
      method: 'DELETE',
      headers: { apikey: key, Authorization: 'Bearer ' + key },
    });

    if (!delRes.ok) {
      const txt = await delRes.text().catch(() => '');
      return res.status(500).json({ error: txt || 'Falha ao apagar usuário' });
    }

    return res.status(200).json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Erro interno' });
  }
}
