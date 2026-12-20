// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ user: { id: 'user-1' } as { id: string } | undefined }));
vi.mock('@/utils/access', () => ({
  validateUserAndToken: vi.fn(async () => ({ user: h.user })),
}));

import { POST } from '@/app/api/lookup/route';

const INPUT = { text: 'warf', before: 'Magnet ', after: ' den Sack zu.', from: 'de', to: 'en' };
const ANSWER = { translation: 'slammed shut', lemma: 'zuwerfen', forms: ['wirft'] };

const post = (body: unknown) =>
  POST(new Request('https://host/api/lookup', { method: 'POST', body: JSON.stringify(body) }));
const answer = (stop_reason: string, text = JSON.stringify(ANSWER)) =>
  Response.json({ stop_reason, content: [{ type: 'text', text }] });

describe('POST /api/lookup', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    h.user = { id: 'user-1' };
    vi.stubEnv('ANTHROPIC_API_KEY', 'key');
    vi.stubGlobal('fetch', fetchMock.mockReset());
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('asks about the selection within its sentence', async () => {
    fetchMock.mockResolvedValue(answer('end_turn'));
    const response = await post(INPUT);
    expect(await response.json()).toEqual(ANSWER);
    const request = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(request.messages[0].content).toBe('Magnet <selected>warf</selected> den Sack zu.');
    expect(request.system).toContain('German');
  });

  it('spends nothing on a stranger or an oversized request', async () => {
    expect((await post({ ...INPUT, before: 'x'.repeat(2_001) })).status).toBe(400);
    h.user = undefined;
    expect((await post(INPUT)).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports an answer that was refused or cut off', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockResolvedValue(answer('refusal', ''));
    expect((await post(INPUT)).status).toBe(502);
  });
});
