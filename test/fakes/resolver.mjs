// Fake @forge/resolver: getDefinitions() returns the defined functions by name.
export default class Resolver {
  defs = {};
  define(name, fn) { this.defs[name] = fn; }
  getDefinitions() { return this.defs; }
}
