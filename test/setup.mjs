// Preload for the flow tests: run with `node --import ./test/setup.mjs --test test/`.
// Swaps the @forge/* packages for in-memory fakes and lets Node's ESM loader
// resolve the extensionless imports that Forge's bundler accepts ('./store').
import { register } from 'node:module';

register('./hooks.mjs', import.meta.url);
