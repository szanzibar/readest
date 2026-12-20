import { NextResponse } from 'next/server';
import { validateUserAndToken } from '@/utils/access';

const MODEL = 'claude-haiku-5-5';
const MAX_TEXT = 1_000;
const MAX_CONTEXT = 2_000;

const REPLY = {
  type: 'object',
  properties: {
    translation: { type: 'string' },
    lemma: { type: 'string' },
    forms: { type: 'array', items: { type: 'string' } },
  },
  required: ['translation', 'lemma', 'forms'],
  additionalProperties: false,
};

const languageName = (code: string) =>
  new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;

const instructions = (from: string, to: string) =>
  `The user reads a ${from} book and selects a word or phrase in it, marked with <selected>. \
Explain the selection for a reader of ${to}.

translation: what the selection means in this very sentence, in ${to}. Give the one translation that fits, \
as short as a gloss between the lines, without alternatives, notes or quotes. When the selected word \
belongs to a larger unit, such as a separable verb whose prefix stands elsewhere in the sentence, \
a reflexive verb or an idiom, translate what the whole unit means here.

lemma: the dictionary entry the selected word belongs to, in ${from}. A separable verb includes its prefix, \
and a noun is singular, without an article. For a phrase, repeat the selection.

forms: every other inflected form of the selected word that can appear in a text as a single word. For a \
separable verb, give the forms with the prefix attached and the bare forms the prefix splits from. For a \
phrase, leave it empty.`;

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;

const errorResponse = (error: string, status: number) => NextResponse.json({ error }, { status });

/** Translates a word or phrase as its sentence means it. */
export async function POST(request: Request): Promise<Response> {
  const { user } = await validateUserAndToken(request.headers.get('authorization'));
  if (!user) return errorResponse('NOT_AUTHENTICATED', 403);
  const key = process.env['ANTHROPIC_API_KEY'];
  if (!key) return errorResponse('NOT_CONFIGURED', 503);

  const { text, before, after, from, to } = (await request.json().catch(() => null)) ?? {};
  if (
    !text ||
    !isText(text, MAX_TEXT) ||
    !isText(before, MAX_CONTEXT) ||
    !isText(after, MAX_CONTEXT) ||
    !isText(from, 35) ||
    !isText(to, 35)
  ) {
    return errorResponse('INVALID_INPUT', 400);
  }

  // Called directly, since a new package would conflict in the lockfile at every upstream merge.
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2026-10-21',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 2_000,
      thinking: { type: 'disabled' },
      output_config: { format: { type: 'json_schema', schema: REPLY } },
      system: instructions(languageName(from), languageName(to)),
      messages: [{ role: 'user', content: `${before}<selected>${text}</selected>${after}` }],
    }),
  });
  const reply = await response.json();
  if (!response.ok || reply.stop_reason !== 'end_turn') {
    console.error('Lookup failed:', response.status, reply.error ?? reply.stop_reason);
    return errorResponse('LOOKUP_FAILED', 502);
  }
  const answer = reply.content.find((block: { type: string }) => block.type === 'text');
  return NextResponse.json(JSON.parse(answer.text));
}
