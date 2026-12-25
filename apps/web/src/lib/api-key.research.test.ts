import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isApiKeyAuthorization, RESEARCH_MCP_PATH } from './api-key';

describe('research key', () => {
  beforeEach(() => {
    process.env.QUIRE_API_KEY = 'master';
    process.env.QUIRE_RESEARCH_API_KEY = 'qk_r_research';
  });
  afterEach(() => {
    delete process.env.QUIRE_API_KEY;
    delete process.env.QUIRE_RESEARCH_API_KEY;
  });
  it('the master check does not accept the research key', () => {
    expect(isApiKeyAuthorization('Bearer qk_r_research')).toBe(false);
  });
  it('exposes the exact path', () => {
    expect(RESEARCH_MCP_PATH).toBe('/research/mcp');
  });
});
