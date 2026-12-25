// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { aiSettingsSchema } from '@/lib/ai/settings';
import {
  customEmbeddingModel,
  EMBEDDING_DIMS,
  embeddingModel,
  fitTo1536,
  isProviderId,
  PRICE_HINTS,
  PROVIDER_IDS,
  PROVIDERS,
  spaceId,
} from './registry';

describe('provider descriptors', () => {
  it('lists the v1 providers, each keyed by its own id', () => {
    expect([...PROVIDER_IDS].sort()).toEqual(
      ['anthropic', 'claude-sub', 'google', 'openai', 'openai-compatible', 'openrouter'].sort(),
    );
    for (const id of PROVIDER_IDS) expect(PROVIDERS[id].id).toBe(id);
  });

  it('knows only its own ids', () => {
    expect(isProviderId('openai')).toBe(true);
    expect(isProviderId('toString')).toBe(false);
    expect(isProviderId('claude-api')).toBe(false);
  });

  it('offers sign-in for OpenRouter only, and a subscription token for claude-sub only', () => {
    const withAuth = (kind: string) =>
      PROVIDER_IDS.filter((id) => (PROVIDERS[id].auth as readonly string[]).includes(kind));
    expect(withAuth('oauth')).toEqual(['openrouter']);
    expect(withAuth('subscription_token')).toEqual(['claude-sub']);
    expect(withAuth('env')).toEqual([]);
    expect(PROVIDER_IDS.filter((id) => PROVIDERS[id].secretOptional)).toEqual(['openai-compatible']);
    expect(PROVIDER_IDS.filter((id) => PROVIDERS[id].policyGated)).toEqual(['claude-sub']);
  });

  it('takes a user base URL for compatible endpoints only, and uses fixed https ones elsewhere', () => {
    expect(PROVIDER_IDS.filter((id) => PROVIDERS[id].userBaseUrl)).toEqual(['openai-compatible']);
    expect(PROVIDERS.google.baseUrl).toBe('https://generativelanguage.googleapis.com/v1beta/openai/');
    expect(PROVIDERS.openrouter.baseUrl).toBe('https://openrouter.ai/api/v1');
    for (const id of PROVIDER_IDS) {
      const { baseUrl, transport, userBaseUrl } = PROVIDERS[id];
      if (userBaseUrl || transport === 'claude-cli') expect(baseUrl).toBeNull();
      else expect(baseUrl).toMatch(/^https:\/\//);
    }
  });

  it('reaches each provider over its transport', () => {
    expect(PROVIDERS.anthropic.transport).toBe('anthropic');
    expect(PROVIDERS['claude-sub'].transport).toBe('claude-cli');
    for (const id of ['openai', 'google', 'openrouter', 'openai-compatible'] as const)
      expect(PROVIDERS[id].transport).toBe('openai');
  });

  it('flags chat, vision and embeddings', () => {
    for (const id of PROVIDER_IDS) expect(PROVIDERS[id].chat).toBe(true);
    expect(PROVIDER_IDS.filter((id) => !PROVIDERS[id].embeddings).sort()).toEqual([
      'anthropic',
      'claude-sub',
    ]);
    expect(PROVIDERS.anthropic.vision).toBe('yes');
    expect(PROVIDERS.openai.vision).toBe('yes');
    expect(PROVIDERS['claude-sub'].vision).toBe('no');
    expect(PROVIDERS['openai-compatible'].vision).toBe('model');
  });
});

describe('embedding models', () => {
  it('declares native dimensions and reducibility', () => {
    expect(embeddingModel('openai', 'text-embedding-3-small')).toMatchObject({
      nativeDims: 1536,
      canReduce: true,
    });
    expect(embeddingModel('openai', 'text-embedding-3-large')).toMatchObject({
      nativeDims: 3072,
      canReduce: true,
    });
    expect(embeddingModel('google', 'gemini-embedding-001')).toMatchObject({
      nativeDims: 3072,
      canReduce: true,
    });
  });

  it('serves the OpenAI family through OpenRouter under vendor-prefixed ids', () => {
    expect(embeddingModel('openrouter', 'openai/text-embedding-3-large')).toEqual({
      family: 'openai',
      model: 'text-embedding-3-large',
      nativeDims: 3072,
      canReduce: true,
    });
    expect(embeddingModel('openrouter', 'text-embedding-3-large')).toBeNull();
    expect(embeddingModel('openrouter', 'other/text-embedding-3-large')).toBeNull();
  });

  it('knows nothing about unlisted models or providers without embeddings', () => {
    expect(embeddingModel('openai', 'gemini-embedding-001')).toBeNull();
    expect(embeddingModel('anthropic', 'text-embedding-3-small')).toBeNull();
    expect(embeddingModel('claude-sub', 'text-embedding-3-small')).toBeNull();
    expect(embeddingModel('openai-compatible', 'text-embedding-3-small')).toBeNull();
  });

  it('accepts a compatible endpoint model only when it fits the column', () => {
    expect(customEmbeddingModel('nomic-embed-text', 768)).toEqual({
      family: 'openai-compatible',
      model: 'nomic-embed-text',
      nativeDims: 768,
      canReduce: false,
    });
    expect(customEmbeddingModel('at-the-limit', EMBEDDING_DIMS)).not.toBeNull();
    expect(customEmbeddingModel('too-wide', EMBEDDING_DIMS + 1)).toBeNull();
    for (const bad of [0, -1, 1.5, Number.NaN]) expect(customEmbeddingModel('x', bad)).toBeNull();
    expect(customEmbeddingModel('', 768)).toBeNull();
  });
});

describe('spaceId', () => {
  it('keeps the legacy literal for OpenAI 3-small, so existing rows stay valid', () => {
    const legacy = aiSettingsSchema.parse({}).models.embeddings;
    expect(spaceId(embeddingModel('openai', 'text-embedding-3-small')!)).toBe(legacy);
    expect(spaceId(embeddingModel('openrouter', 'openai/text-embedding-3-small')!)).toBe(legacy);
  });

  it('is family:model:dims otherwise, with the dimensions actually produced', () => {
    expect(spaceId(embeddingModel('openai', 'text-embedding-3-large')!)).toBe(
      'openai:text-embedding-3-large:1536',
    );
    expect(spaceId(embeddingModel('google', 'gemini-embedding-001')!)).toBe(
      'google:gemini-embedding-001:1536',
    );
    expect(spaceId(customEmbeddingModel('nomic-embed-text', 768)!)).toBe(
      'openai-compatible:nomic-embed-text:768',
    );
  });

  it('does not give a compatible endpoint the legacy space by model name', () => {
    expect(spaceId(customEmbeddingModel('text-embedding-3-small', 1536)!)).toBe(
      'openai-compatible:text-embedding-3-small:1536',
    );
  });
});

describe('fitTo1536', () => {
  const cosine = (a: number[], b: number[]) => {
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i]! * b[i]!;
      na += a[i]! ** 2;
      nb += b[i]! ** 2;
    }
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
  };

  // Seeded (mulberry32), so a failure reproduces.
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it('preserves cosine similarity exactly, for random vectors of random lengths', () => {
    const next = random(1);
    for (let run = 0; run < 200; run++) {
      const dims = 1 + Math.floor(next() * EMBEDDING_DIMS);
      const vec = () => Array.from({ length: dims }, () => next() * 2 - 1);
      const a = vec();
      const b = vec();
      const pa = fitTo1536(a);
      const pb = fitTo1536(b);
      expect(pa).toHaveLength(EMBEDDING_DIMS);
      expect(cosine(pa, pb)).toBe(cosine(a, b));
    }
  });

  it('pads with zeros and leaves its input alone', () => {
    const input = [1, -2, 3];
    const out = fitTo1536(input);
    expect(out.slice(0, 3)).toEqual(input);
    expect(out.slice(3).every((v) => v === 0)).toBe(true);
    expect(input).toEqual([1, -2, 3]);
  });

  it('returns a full-size vector unchanged', () => {
    const input = Array.from({ length: EMBEDDING_DIMS }, (_, i) => i);
    expect(fitTo1536(input)).toEqual(input);
  });

  it('refuses vectors that are too long, empty or not finite, rather than truncating', () => {
    expect(() => fitTo1536(new Array(EMBEDDING_DIMS + 1).fill(1))).toThrow(/1537/);
    expect(() => fitTo1536([])).toThrow(RangeError);
    expect(() => fitTo1536([1, Number.NaN])).toThrow(RangeError);
    expect(() => fitTo1536([Number.POSITIVE_INFINITY])).toThrow(RangeError);
  });
});

describe('price hints', () => {
  it('match the defaults the current settings ship with', () => {
    expect(PRICE_HINTS).toEqual(aiSettingsSchema.parse({}).prices);
  });

  it('mark the providers that bill flat or report their own prices', () => {
    expect(PROVIDER_IDS.filter((id) => PROVIDERS[id].pricing === 'flat')).toEqual(['claude-sub']);
    expect(PROVIDER_IDS.filter((id) => PROVIDERS[id].pricing === 'reported')).toEqual(['openrouter']);
  });
});
