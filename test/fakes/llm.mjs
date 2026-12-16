// Fake @forge/llm: fails unless a test sets globalThis.__llm, so extraction falls back to the keyword parser.
export const chat = async (req) => {
  if (globalThis.__llm) return globalThis.__llm(req);
  throw new Error('LLM not available in tests');
};
