// Node module resolve hook used by setup.mjs.
const FAKES = ['@forge/api', '@forge/kvs', '@forge/resolver', '@forge/llm'];

export async function resolve(specifier, context, next) {
  if (FAKES.includes(specifier)) {
    return { url: new URL(`./fakes/${specifier.split('/')[1]}.mjs`, import.meta.url).href, shortCircuit: true };
  }
  // Forge source uses './store' style imports; try the .js file when the bare path fails.
  if (/^\.\.?\//.test(specifier) && !/\.[cm]?jsx?$/.test(specifier)) {
    try { return await next(`${specifier}.js`, context); } catch { /* fall through */ }
  }
  return next(specifier, context);
}
