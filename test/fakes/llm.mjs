// Fake @forge/llm: always fails, so extraction falls back to the keyword parser.
export const chat = async () => { throw new Error('LLM not available in tests'); };
