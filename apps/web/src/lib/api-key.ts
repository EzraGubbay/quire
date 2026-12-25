import { bearerMatches } from '@/core/identity/caller';

/** The only path the research key authenticates. Exact match: never a prefix. */
export { RESEARCH_MCP_PATH } from '@/core/identity/caller';

/** True when an Authorization header carries the configured QUIRE_API_KEY. An unset or empty key never matches. */
export function isApiKeyAuthorization(header: string | null): boolean {
  return bearerMatches(header, process.env.QUIRE_API_KEY);
}

/** True for QUIRE_RESEARCH_LIMITED_KEY: the research MCP must then serve only LIMITED_RESEARCH_SCOPE. */
export function isLimitedResearchKeyAuthorization(header: string | null): boolean {
  return bearerMatches(header, process.env.QUIRE_RESEARCH_LIMITED_KEY);
}
