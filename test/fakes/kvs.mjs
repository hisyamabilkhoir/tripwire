// In-memory @forge/kvs. Tests reset it through globalThis.__kvs.
const store = (globalThis.__kvs = new Map());

export const WhereConditions = { beginsWith: (prefix) => prefix };

export const kvs = {
  get: async (key) => structuredClone(store.get(key)),
  set: async (key, value) => { store.set(key, structuredClone(value)); },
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
