import { NextResponse } from 'next/server';
import { validateUserAndToken } from '@/utils/access';

const MODEL = 'claude-haiku-5-5';
const MAX_TEXT = 1_000;
const MAX_CONTEXT = 2_000;

interface Prompt {
  system: string;
  content: string;
  /** The fields to answer with; plain text is the translation. */
  fields?: Record<string, object>;
}

const languageName = (code: string) =>
  new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;

const wordPrompt = (from: string, to: string) =>
  `The user reads a ${from} book and taps a word in it, marked with <selected>. \
Explain it for a reader of ${to}.

lemma: the dictionary entry the word belongs to in this sentence, in ${from}. A verb whose prefix stands \
elsewhere in the sentence includes it: in "Er hörte mit dem Rauchen auf" both "hörte" and "auf" belong to \
"aufhören". A noun is singular, without an article. Leave out reflexive pronouns: "sich" in "Er irrte sich" \
belongs to "irren".

translation: what the word means in this very sentence, in ${to}, as short as a gloss between the lines. \
Give the one wording that fits best, in the tense and person of the sentence, without alternatives, notes or \
quotes. A verb with its separated prefix, a reflexive verb and an idiom only have their meaning together, so \
for any word of them translate the whole: "geht" in "Das geht mir auf die Nerven" is "gets on my nerves". \
Any other word stands for itself, so a pronoun is just a pronoun.`;

const phrasePrompt = (from: string, to: string) =>
  `The user reads a ${from} book and selects a part of it, marked with <selected>. Translate only that part \
into ${to}, as it is meant in its sentence. Answer with the one wording that reads best, in the tense and \
person of the sentence, without alternatives or notes. Keep only the punctuation and quotation marks inside \
the selection, so a part of a sentence stays a part: no capital, full stop or quotes that it doesn't have.`;

const formsPrompt = (from: string) =>
  `List every form of a ${from} dictionary entry that stands in books as one word, each once: all persons, \
tenses, participles and moods of a verb, all cases and numbers of a noun, all endings of an adjective. Where \
the prefix of a verb separates, write it behind an ellipsis and without a pronoun: "hörte … auf" for \
"aufhören", next to "aufgehört" and "aufzuhören". For an article, pronoun, preposition, conjunction or \
auxiliary verb the list is empty, since every reader knows those.`;

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;

const promptFor = (input: Record<string, unknown> | null): Prompt | null => {
  const { text, before, after, from, to, lemma } = input ?? {};
  if (!from || !isText(from, 35)) return null;
  if (lemma && isText(lemma, MAX_TEXT)) {
    return {
      system: formsPrompt(languageName(from)),
      content: lemma,
      fields: { forms: { type: 'array', items: { type: 'string' } } },
    };
  }
  if (!text || !isText(text, MAX_TEXT) || !to || !isText(to, 35)) return null;
  if (!isText(before, MAX_CONTEXT) || !isText(after, MAX_CONTEXT)) return null;
  const content = `${before}<selected>${text}</selected>${after}`;
  const languages = [languageName(from), languageName(to)] as const;
  // Without the reminder it translates the whole sentence.
  return /\s/.test(text)
    ? { system: phrasePrompt(...languages), content: `${content}\n\nTranslate only: ${text}` }
    : {
        system: wordPrompt(...languages),
        content,
        fields: { lemma: { type: 'string' }, translation: { type: 'string' } },
      };
};

const errorResponse = (error: string, status: number) => NextResponse.json({ error }, { status });

/**
 * Translates a word or phrase as its sentence means it: `{ translation, lemma? }`, the lemma for a
 * single word. For a `lemma` it lists the word's `{ forms }`, a separable verb's as "hörte … auf".
 */
export async function POST(request: Request): Promise<Response> {
  const { user } = await validateUserAndToken(request.headers.get('authorization'));
  if (!user) return errorResponse('NOT_AUTHENTICATED', 403);
  const key = process.env['ANTHROPIC_API_KEY'];
  if (!key) return errorResponse('NOT_CONFIGURED', 503);
  const prompt = promptFor(await request.json().catch(() => null));
  if (!prompt) return errorResponse('INVALID_INPUT', 400);
  const { system, content, fields } = prompt;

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
      ...(fields && {
        output_config: {
          format: {
            type: 'json_schema',
            schema: {
              type: 'object',
              properties: fields,
              required: Object.keys(fields),
              additionalProperties: false,
            },
          },
        },
      }),
      system,
      messages: [{ role: 'user', content }],
    }),
  });
  const reply = await response.json();
  if (!response.ok || reply.stop_reason !== 'end_turn') {
    console.error('Lookup failed:', response.status, reply.error ?? reply.stop_reason);
    return errorResponse('LOOKUP_FAILED', 502);
  }
  const { text } = reply.content.find((block: { type: string }) => block.type === 'text');
  return NextResponse.json(fields ? JSON.parse(text) : { translation: text.trim() });
}
