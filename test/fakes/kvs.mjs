// In-memory @forge/kvs. Tests reset it through globalThis.__kvs.
const store = (globalThis.__kvs = new Map());

export const WhereConditions = { beginsWith: (prefix) => prefix };

export const kvs = {
  get: async (key) => structuredClone(store.get(key)),
  set: async (key, value, options) => {
    // Checked and written in one step, like the real FAIL_IF_EXISTS policy.
    if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) throw Object.assign(new Error('Key exists'), { code: 'KEY_ALREADY_EXISTS' });
    store.set(key, structuredClone(value));
  },
  delete: async (key) => { store.delete(key); },
  query: () => {
    let prefix = '';
    const q = {
      where: (_field, p) => { prefix = p; return q; },
      limit: () => q,
      cursor: () => q,
      getMany: async () => ({
        results: [...store].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
      }),
    };
    return q;
  },
};
