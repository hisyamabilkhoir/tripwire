// A tripwire waits for exactly one condition, stored on the record as one of:
//   watchKey:     'PAY-12'      fires when that issue reaches Done
//   watchVersion: '2.4'         fires when a version of that name is released
//                               in the source issue's project
//   watchDate:    '2027-01-15'  fires once that day arrives (UTC)
// Pure helpers, shared by backend and UI.

/** Human-readable condition, e.g. "PAY-12 is done". */
export function conditionText(tw) {
  if (tw.watchVersion) return `version ${tw.watchVersion} is released`;
  if (tw.watchDate) return `${tw.watchDate} arrives`;
  return `${tw.watchKey} is done`;
}

/** Version names compare loosely: "v2.4", "2.4" and "V2.4 " match. */
export const sameVersion = (a, b) => normVersion(a) === normVersion(b);
export const normVersion = (v) => String(v ?? '').trim().toLowerCase().replace(/^v(?=\d)/, '');

/** Today as YYYY-MM-DD in UTC. */
export const todayUtc = (now = new Date()) => now.toISOString().slice(0, 10);

/** True for a real calendar date written as YYYY-MM-DD. */
export function isIsoDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s ?? '')) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}
