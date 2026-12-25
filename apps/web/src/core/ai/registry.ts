// The AI provider registry: what each provider is and can do, plus the embedding math that keeps every model in the
// one vector(1536) column. Pure data and functions; no SDKs, network or settings reads.

export const PROVIDER_IDS = [
  'anthropic',
  'openai',
  'google',
  'openrouter',
  'openai-compatible',
  'claude-sub',
] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

/** How a stored credential was obtained. `env` is read from the server environment and held by admins only. */
export const AUTH_KINDS = ['api_key', 'oauth', 'subscription_token', 'env'] as const;
export type AuthKind = (typeof AUTH_KINDS)[number];

export interface ProviderDescriptor {
  id: ProviderId;
  label: string;
  /** Which client speaks to it: the OpenAI SDK, the Anthropic SDK or the `claude` CLI. */
  transport: 'openai' | 'anthropic' | 'claude-cli';
  /** The ways a user can connect it. */
  auth: readonly Exclude<AuthKind, 'env'>[];
  /** True when it can be used with no secret at all. */
  secretOptional: boolean;
  /** Null for the CLI, and when the user supplies the URL. */
  baseUrl: string | null;
  userBaseUrl: boolean;
  chat: boolean;
  /** 'model' = depends on the chosen model. */
  vision: 'yes' | 'no' | 'model';
  embeddings: boolean;
  /** 'flat' bills nothing per call; 'reported' means its model list carries prices. */
  pricing: 'per-token' | 'flat' | 'reported';
  /** Offered only where the system AI policy allows subscription providers. */
  policyGated: boolean;
}

export const PROVIDERS: Readonly<Record<ProviderId, ProviderDescriptor>> = {
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic',
    transport: 'anthropic',
    auth: ['api_key'],
    secretOptional: false,
    baseUrl: 'https://api.anthropic.com',
    userBaseUrl: false,
    chat: true,
    vision: 'yes',
    embeddings: false,
    pricing: 'per-token',
    policyGated: false,
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    transport: 'openai',
    auth: ['api_key'],
    secretOptional: false,
    baseUrl: 'https://api.openai.com/v1',
    userBaseUrl: false,
    chat: true,
    vision: 'yes',
    embeddings: true,
    pricing: 'per-token',
    policyGated: false,
  },
  google: {
    id: 'google',
    label: 'Google AI Studio',
    transport: 'openai',
    auth: ['api_key'],
    secretOptional: false,
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    userBaseUrl: false,
    chat: true,
    vision: 'model',
    embeddings: true,
    pricing: 'per-token',
    policyGated: false,
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    transport: 'openai',
    auth: ['api_key', 'oauth'],
    secretOptional: false,
    baseUrl: 'https://openrouter.ai/api/v1',
    userBaseUrl: false,
    chat: true,
    vision: 'model',
    embeddings: true,
    pricing: 'reported',
    policyGated: false,
  },
  'openai-compatible': {
    id: 'openai-compatible',
    label: 'OpenAI-compatible endpoint',
    transport: 'openai',
    auth: ['api_key'],
    secretOptional: true,
    baseUrl: null,
    userBaseUrl: true,
    chat: true,
    vision: 'model',
    embeddings: true,
    pricing: 'per-token',
    policyGated: false,
  },
  'claude-sub': {
    id: 'claude-sub',
    label: 'Claude subscription',
    transport: 'claude-cli',
    auth: ['subscription_token'],
    secretOptional: false,
    baseUrl: null,
    userBaseUrl: false,
    chat: true,
    vision: 'no',
    embeddings: false,
    pricing: 'flat',
    policyGated: true,
  },
};

export const isProviderId = (id: string): id is ProviderId =>
  (PROVIDER_IDS as readonly string[]).includes(id);

// ---- embeddings --------------------------------------------------------------------------------------------

/** Width of the `embeddings.embedding` column. */
export const EMBEDDING_DIMS = 1536;

export interface EmbeddingModel {
  /** Who trained it: the same model served by two providers is one vector space. */
  family: 'openai' | 'google' | 'openai-compatible';
  model: string;
  nativeDims: number;
  /** Accepts a `dimensions` request that shortens the vector (Matryoshka truncation). */
  canReduce: boolean;
}

const openaiModels: EmbeddingModel[] = [
  { family: 'openai', model: 'text-embedding-3-small', nativeDims: 1536, canReduce: true },
  { family: 'openai', model: 'text-embedding-3-large', nativeDims: 3072, canReduce: true },
];

/** The models known ahead of time. Compatible endpoints describe theirs with `customEmbeddingModel`. */
export const EMBEDDING_MODELS: Readonly<Partial<Record<ProviderId, readonly EmbeddingModel[]>>> = {
  openai: openaiModels,
  // Unconfirmed: Google's native API shortens this model with `output_dimensionality`, but its OpenAI-compatible
  // endpoint does not document `dimensions`. If the parameter is ignored, a 3072-wide vector comes back and
  // fitTo1536 refuses it, so this fails closed. MU28 must check it live before offering the model. Shortened output
  // is not unit-length; that does not matter, because retrieval uses cosine distance. `gemini-embedding-2` is left
  // out on purpose: it is a different vector space, and it merges a list of inputs into one vector.
  google: [{ family: 'google', model: 'gemini-embedding-001', nativeDims: 3072, canReduce: true }],
  // OpenRouter serves these under `openai/` ids and accepts `dimensions`. Offer them only when its live model list
  // has them.
  openrouter: openaiModels,
};

/** Looks a model up by the id the provider uses for it; OpenRouter prefixes ids with the vendor. */
export function embeddingModel(provider: ProviderId, id: string): EmbeddingModel | null {
  const prefix = provider === 'openrouter' ? 'openai/' : '';
  return EMBEDDING_MODELS[provider]?.find((m) => `${prefix}${m.model}` === id) ?? null;
}

/** A compatible endpoint's model, or null when it can't fit the column (we can't assume it is reducible). */
export function customEmbeddingModel(model: string, nativeDims: number): EmbeddingModel | null {
  if (!model || !Number.isInteger(nativeDims) || nativeDims < 1 || nativeDims > EMBEDDING_DIMS) return null;
  return { family: 'openai-compatible', model, nativeDims, canReduce: false };
}

/**
 * The value stored in `embeddings.model`. Retrieval filters on it, so vectors from different spaces are never
 * compared. OpenAI 3-small keeps its bare model name, which is what rows written before this registry hold.
 * Older rows hold whatever bare model name was configured, so a legacy setup on another model (3-large, or an
 * OpenAI-compatible endpoint) does not map here. The owner-config backfill (MU32) and MU28 must map or re-embed those.
 */
export function spaceId(m: EmbeddingModel): string {
  if (m.family === 'openai' && m.model === 'text-embedding-3-small') return m.model;
  return `${m.family}:${m.model}:${Math.min(m.nativeDims, EMBEDDING_DIMS)}`;
}

/**
 * Zero-pads a shorter vector to the column width, which leaves dot products and norms, and so cosine distances,
 * unchanged. Longer vectors are refused: a reducible model must be asked for 1536 dimensions instead.
 */
export function fitTo1536(vector: readonly number[]): number[] {
  const { length } = vector;
  if (length === 0 || length > EMBEDDING_DIMS)
    throw new RangeError(`embedding has ${length} dimensions; expected 1 to ${EMBEDDING_DIMS}`);
  if (!vector.every(Number.isFinite)) throw new RangeError('embedding has a non-finite value');
  const out = new Array<number>(EMBEDDING_DIMS).fill(0);
  for (let i = 0; i < length; i++) out[i] = vector[i]!;
  return out;
}

// ---- prices ------------------------------------------------------------------------------------------------

export interface PriceHint {
  input: number;
  cachedInput: number;
  output: number;
}

/**
 * USD per 1M tokens, as a starting point for a user's own price table. The same list prices `lib/ai/settings`
 * defaults to (a test keeps them equal); a model not listed has no hint.
 */
export const PRICE_HINTS: Readonly<Record<string, PriceHint>> = {
  'gpt-5.6-sol': { input: 5, cachedInput: 0.5, output: 30 },
  'gpt-5.6-terra': { input: 2.5, cachedInput: 0.25, output: 15 },
  'gpt-5.6-luna': { input: 1, cachedInput: 0.1, output: 6 },
  'text-embedding-3-small': { input: 0.02, cachedInput: 0.02, output: 0 },
};
