import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from './server';
import {
  MODEL_FAST,
  MODEL_INTERMEDIATE,
  MODEL_ADVANCED,
  hasImages,
  resolveModelQueue,
} from './api/chat.js';

async function withServer(fn: (baseUrl: string) => Promise<void>) {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('GET /api/chat returns OpenRouter health JSON, CORS, and Permissions-Policy headers', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/chat`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.equal(res.headers.get('permissions-policy'), 'microphone=*');
    const data = (await res.json()) as {
      ok: boolean;
      hasKey: boolean;
      provider: string;
      models: string[];
      visionModels: string[];
    };
    assert.equal(data.ok, true);
    assert.equal(typeof data.hasKey, 'boolean');
    assert.equal(data.provider, 'openrouter');
    assert.deepEqual(data.models, [
      'google/gemini-3.5-flash-lite',
      'google/gemini-3.8-flash',
      'google/gemini-4-hydrogen',
    ]);
    assert.deepEqual(data.visionModels, [
      'google/gemini-3.8-flash',
      'google/gemini-4-hydrogen',
    ]);
  });
});

test('POST /api/chat validates missing OPENROUTER_API_KEY cleanly', async () => {
  const prevKey = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  try {
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'oi' }] }),
      });
      assert.equal(res.status, 500);
      const data = (await res.json()) as { error: string };
      assert.equal(data.error, 'OPENROUTER_API_KEY missing');
    });
  } finally {
    if (prevKey !== undefined) process.env.OPENROUTER_API_KEY = prevKey;
  }
});

test('OpenRouter routing supports 3 Gemini tiers and auto-switches to vision models for images', () => {
  assert.equal(MODEL_FAST, 'google/gemini-3.5-flash-lite');
  assert.equal(MODEL_INTERMEDIATE, 'google/gemini-3.8-flash');
  assert.equal(MODEL_ADVANCED, 'google/gemini-4-hydrogen');

  const textQueue = resolveModelQueue('google/gemini-3.5-flash-lite', false);
  assert.equal(textQueue[0], 'google/gemini-3.5-flash-lite');
  assert.ok(textQueue.includes('openrouter/free'));

  const visionQueueFromLite = resolveModelQueue('google/gemini-3.5-flash-lite', true);
  assert.equal(visionQueueFromLite[0], 'google/gemini-3.8-flash');
  assert.equal(visionQueueFromLite[1], 'google/gemini-4-hydrogen');
  assert.ok(!visionQueueFromLite.includes('google/gemini-3.5-flash-lite'));

  const visionQueueFromHydrogen = resolveModelQueue('google/gemini-4-hydrogen', true);
  assert.equal(visionQueueFromHydrogen[0], 'google/gemini-4-hydrogen');
  assert.equal(visionQueueFromHydrogen[1], 'google/gemini-3.8-flash');

  assert.equal(hasImages([{ role: 'user', content: 'olá' }]), false);
  assert.equal(
    hasImages([{ role: 'user', content: [{ type: 'text', text: 'veja' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } }] }]),
    true
  );
});

test('GET /api/my-plan validates email and returns fallback when service role missing', async () => {
  await withServer(async (baseUrl) => {
    const badRes = await fetch(`${baseUrl}/api/my-plan?email=invalid`);
    assert.equal(badRes.status, 400);

    const okRes = await fetch(`${baseUrl}/api/my-plan?email=test@example.com`);
    assert.equal(okRes.status, 200);
    const data = (await okRes.json()) as { plan: string | null; source: string };
    assert.equal(data.plan, null);
  });
});

test('GET and POST /api/cakto-webhook handle health and secret checks', async () => {
  const prevSecret = process.env.CAKTO_WEBHOOK_SECRET;
  process.env.CAKTO_WEBHOOK_SECRET = 'test-secret-123';
  try {
    await withServer(async (baseUrl) => {
      const getRes = await fetch(`${baseUrl}/api/cakto-webhook`);
      assert.equal(getRes.status, 200);
      const getData = (await getRes.json()) as { ok: boolean };
      assert.equal(getData.ok, true);

      const badSecretRes = await fetch(`${baseUrl}/api/cakto-webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: 'wrong', event: 'purchase_approved' }),
      });
      assert.equal(badSecretRes.status, 401);

      const goodSecretRes = await fetch(`${baseUrl}/api/cakto-webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret: 'test-secret-123',
          event: 'purchase_approved',
          data: { customer: { email: 'buyer@example.com' }, checkoutUrl: 'https://pay.cakto.com.br/ub9t4fv_1066983' },
        }),
      });
      assert.equal(goodSecretRes.status, 200);
      const payload = (await goodSecretRes.json()) as { ok: boolean; plan: string; email: string };
      assert.equal(payload.ok, true);
      assert.equal(payload.plan, 'vip');
      assert.equal(payload.email, 'buyer@example.com');
    });
  } finally {
    if (prevSecret === undefined) delete process.env.CAKTO_WEBHOOK_SECRET;
    else process.env.CAKTO_WEBHOOK_SECRET = prevSecret;
  }
});

test('POST /api/delete-account rejects missing server config or missing token', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/delete-account`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    assert.ok(res.status === 401 || res.status === 500);
  });
});
