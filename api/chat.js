// Koalla -> OpenRouter (https://openrouter.ai/api/v1/chat/completions)
// Env: OPENROUTER_API_KEY (server-side, sem prefixo VITE_)

export const config = { maxDuration: 60 };

export const MODEL_FAST = 'google/gemini-3.5-flash-lite';
export const MODEL_INTERMEDIATE = 'google/gemini-3.8-flash';
export const MODEL_ADVANCED = 'google/gemini-4-hydrogen';

export const GEMINI_TIERS = [
  MODEL_FAST,
  MODEL_INTERMEDIATE,
  MODEL_ADVANCED,
];

export const VISION_TIERS = [
  MODEL_INTERMEDIATE,
  MODEL_ADVANCED,
];

export const FALLBACKS = [
  MODEL_FAST,
  MODEL_INTERMEDIATE,
  MODEL_ADVANCED,
  'google/gemma-4-31b-it:free',
  'openrouter/free',
  'nvidia/nemotron-3.5-lightning:free',
];

export const VISION = [
  MODEL_INTERMEDIATE,
  MODEL_ADVANCED,
  'google/gemma-4-31b-it:free',
  'google/gemma-4-26b-a4b-it:free',
  'openrouter/free',
];

const MODEL_ALIASES = {
  'gemini-3.5-flash-lite': MODEL_FAST,
  'nvidia/nemotron-3.5-lightning:free': MODEL_FAST,
  'nvidia/nemotron-3.5-lightning': MODEL_FAST,
  'gemini-3.8-flash': MODEL_INTERMEDIATE,
  'google/gemma-4-31b-it:free': MODEL_INTERMEDIATE,
  'google/gemma-4-31b-it': MODEL_INTERMEDIATE,
  'gemini-4-hydrogen': MODEL_ADVANCED,
  'z-ai/glm-5.2:free': MODEL_ADVANCED,
  'z-ai/glm-5.2': MODEL_ADVANCED,
  'nvidia/nemotron-3-ultra-550b-a55b:free': MODEL_ADVANCED,
};

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS, GET');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

export function normalizeModelId(modelId) {
  const raw = String(modelId || '').trim();
  if (!raw) return '';
  if (Object.prototype.hasOwnProperty.call(MODEL_ALIASES, raw)) {
    return MODEL_ALIASES[raw];
  }
  if (GEMINI_TIERS.includes(raw) || raw === 'openrouter/free' || raw.endsWith(':free')) {
    return raw;
  }
  return '';
}

export function hasImages(messages) {
  try {
    for (const m of messages || []) {
      if (Array.isArray(m && m.images) && m.images.length > 0) return true;
      if (Array.isArray(m && m.content)) {
        for (const p of m.content) {
          if (p && (p.type === 'image_url' || p.image_url)) return true;
        }
      }
    }
  } catch (_) {}
  return false;
}

export function resolveModelQueue(requestedModel, hasImage) {
  const normalized = normalizeModelId(requestedModel);
  const queue = [];
  const seen = new Set();
  const push = (id) => {
    if (id && !seen.has(id)) {
      seen.add(id);
      queue.push(id);
    }
  };

  if (hasImage) {
    if (normalized && VISION.includes(normalized)) push(normalized);
    VISION.forEach(push);
    return queue;
  }

  if (normalized) push(normalized);
  FALLBACKS.forEach(push);
  return queue;
}

function stripReasoning(s) {
  if (!s) return '';
  s = String(s);
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, '');
  s = s.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '');
  s = s.replace(/```(?:thinking|reasoning)[\s\S]*?```/gi, '');
  if (/^\s*(?:racioc[ií]nio|reasoning)\s*[:：]/i.test(s)) {
    const parts = s.split(/\n\s*\n/);
    if (parts.length >= 2) s = parts[parts.length - 1];
  }
  return s.trim();
}

function pickText(data) {
  try {
    const c0 = data && data.choices && data.choices[0];
    if (!c0) return '';
    let content = c0.message && c0.message.content;
    if (Array.isArray(content)) {
      content = content.map((p) => (typeof p === 'string' ? p : (p && p.text) || '')).join('');
    }
    if ((content == null || String(content).trim() === '') && c0.text) content = c0.text;
    return content != null ? String(content).trim() : '';
  } catch (_) {
    return '';
  }
}

export default async function handler(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  const apiKey = (process.env.OPENROUTER_API_KEY || '').trim();

  if (req.method === 'GET') {
    return res.status(200).json({
      ok: true,
      hasKey: !!apiKey,
      provider: 'openrouter',
      models: GEMINI_TIERS,
      visionModels: VISION_TIERS,
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!apiKey) {
    return res.status(500).json({ error: 'OPENROUTER_API_KEY missing' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) { body = {}; }
  }
  body = body || {};
  const messagesIn = body.messages;
  if (!Array.isArray(messagesIn) || !messagesIn.length) {
    return res.status(400).json({ error: 'messages required' });
  }

  const messages = messagesIn
    .map((m) => ({
      role: m.role === 'model' ? 'assistant' : (m.role || 'user'),
      content: m.content,
    }))
    .filter((m) => {
      if (Array.isArray(m.content)) return m.content.length > 0;
      return m.content != null && String(m.content).trim() !== '';
    });

  if (!messages.length) {
    return res.status(400).json({ error: 'empty messages' });
  }

  const vision = hasImages(messages);
  const queue = resolveModelQueue(body.model, vision);

  const referer = process.env.VERCEL_URL
    ? `https://${process.env.VERCEL_URL}`
    : (process.env.APP_URL || 'https://koalla.vercel.app');
  const startedAt = Date.now();
  let lastErr = 'fail';

  const maxTokens = typeof body.max_tokens === 'number'
    ? Math.max(body.max_tokens, 2048)
    : (vision ? 2500 : 2048);

  for (const model of queue) {
    if (Date.now() - startedAt > 48000) break;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), vision ? 15000 : 12000);

    try {
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
          'HTTP-Referer': referer,
          'X-Title': 'Koalla',
        },
        body: JSON.stringify({
          model,
          messages,
          temperature: typeof body.temperature === 'number' ? body.temperature : 0.6,
          max_tokens: maxTokens,
        }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);

      const data = await r.json().catch(() => ({}));
      if (r.ok) {
        const text = stripReasoning(pickText(data));
        if (text) {
          return res.status(200).json({
            model,
            choices: [{ message: { role: 'assistant', content: text } }],
          });
        }
        lastErr = 'empty:' + model;
        continue;
      }
      lastErr = ((data.error && (data.error.message || data.error)) || ('HTTP ' + r.status)) + ':' + model;
      if (r.status === 401 || r.status === 403) {
        return res.status(r.status).json({ error: 'invalid key' });
      }
    } catch (e) {
      clearTimeout(timer);
      lastErr = ((e && e.name === 'AbortError') ? 'timeout' : ((e && e.message) || 'network')) + ':' + model;
    }
  }

  return res.status(502).json({ error: String(lastErr).slice(0, 200) });
}
