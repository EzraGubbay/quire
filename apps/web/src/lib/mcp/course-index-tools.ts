// MCP transport limit for one put_course_index call. It exists only because of MCP's inline tool-argument
// size (mirrors the upload cap); the domain cap on stored data (INDEX_MAX_BYTES in @quire/shared) is higher.
// Read at call time so a restart (or a test) picks up env changes.
const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? n : d;
};

export const indexLimits = () => ({ maxBytes: num(process.env.MCP_INDEX_MAX_BYTES, 512 * 1024) });
