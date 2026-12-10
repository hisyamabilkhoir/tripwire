// Fake @forge/api: every Jira request goes to globalThis.__jira(as, method, path, body),
// which the test installs. It returns { status, body }.
export const route = (strings, ...values) => strings.reduce((s, str, i) => s + str + (i < values.length ? values[i] : ''), '');

const client = (as) => ({
  requestJira: async (path, opts = {}) => {
    const method = opts.method ?? 'GET';
    const { status = 200, body = null } = await globalThis.__jira(as, method, path, opts.body ? JSON.parse(opts.body) : undefined);
    return { ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
  },
});

export default { asApp: () => client('app'), asUser: () => client('user') };
