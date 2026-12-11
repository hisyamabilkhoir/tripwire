// Small wrappers around the Jira REST API. Triggers have no user, so these
// run as the app (asApp). Resolvers use asUser for permission checks instead.
import api, { route } from '@forge/api';
import { conditionText, sameVersion, todayUtc } from './condition';

async function jira(method, path, body) {
  const res = await api.asApp().requestJira(path, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`Jira ${method} failed: ${res.status} ${await res.text()}`);
  // Some endpoints (e.g. 201 on POST /issueLink) answer with an empty body.
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/** Can the current user see this issue? asUser applies Jira's own permissions. */
export async function userCanSee(issueKey) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`);
  return res.ok;
}

/**
 * Keeps only tripwires whose source AND watched issue the current user can view
 * (state FIRED would otherwise reveal that a hidden issue is done).
 * `known` lists keys already proven visible, e.g. the issue a panel is open on.
 */
// shortcut: one request per distinct key; batch via JQL search if lists grow large.
export async function filterVisible(tripwires, known = []) {
  const keys = [...new Set(tripwires.flatMap((tw) => [tw.sourceKey, tw.watchKey]).filter(Boolean))];
  const visible = new Set(known);
  await Promise.all(keys.filter((k) => !visible.has(k)).map(async (k) => { if (await userCanSee(k)) visible.add(k); }));
  // Version and date conditions live in the source project, covered by the source check.
  const shown = tripwires.filter((tw) => visible.has(tw.sourceKey) && (!tw.watchKey || visible.has(tw.watchKey)));
  // A comment restricted or deleted after detection must not keep showing its text.
  // shortcut: one request per comment; cache per render if lists grow large.
  return Promise.all(shown.map(redactComment));
}

/** Hides the quote and task when the current user cannot read the source comment. */
export async function redactComment(tw) {
  return !tw.commentId || (await userCanSeeComment(tw.sourceKey, tw.commentId)) ? tw : { ...tw, quote: HIDDEN, task: HIDDEN };
}

/** Shown in place of a promise whose comment the viewer cannot read. */
export const HIDDEN = '(comment deleted or restricted)';

/**
 * Does the current user hold all these project permissions on the issue?
 * Writes happen as the app, so arming must be limited to users who could
 * comment and create issues themselves.
 */
export async function userHas(issueKey, permissions) {
  const res = await api.asUser().requestJira(
    route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=${permissions.join(',')}`,
  );
  if (!res.ok) return false;
  const { permissions: got } = await res.json();
  return permissions.every((p) => got[p]?.havePermission);
}

/** Comments on an issue as the app, e.g. to record an agent-armed tripwire. */
export const addComment = (issueKey, text) =>
  jira('POST', route`/rest/api/3/issue/${issueKey}/comment`, {
    body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
  });

export const getComment = (issueKey, commentId) =>
  jira('GET', route`/rest/api/3/issue/${issueKey}/comment/${commentId}`);

/** True when the issue sits in Jira's "Done" status category (any workflow). */
export async function isDone(issueKey) {
  const issue = await jira('GET', route`/rest/api/3/issue/${issueKey}?fields=status`);
  return issue.fields.status.statusCategory.key === 'done';
}

/** Id of the issue a key resolves to (Jira resolves old keys of moved issues), or null. */
export async function issueIdOf(issueKey) {
  try {
    return (await jira('GET', route`/rest/api/3/issue/${issueKey}?fields=summary`)).id ?? null;
  } catch {
    return null;
  }
}

/** Project key of an issue key, e.g. PAY for PAY-7. */
export const projectOf = (issueKey) => issueKey.split('-')[0];

/** Project key for a numeric project id (version events carry only the id). */
export async function projectKeyById(projectId) {
  return (await jira('GET', route`/rest/api/3/project/${projectId}`)).key;
}

/** Has a version with this name been released in the project? */
export async function isVersionReleased(projectKey, name) {
  const versions = await jira('GET', route`/rest/api/3/project/${projectKey}/versions`);
  return versions.some((v) => v.released && sameVersion(v.name, name));
}

/** Is the tripwire's condition already satisfied right now? */
export async function isMet(tw) {
  if (tw.watchVersion) return isVersionReleased(projectOf(tw.sourceKey), tw.watchVersion);
  if (tw.watchDate) return tw.watchDate <= todayUtc();
  return isDone(tw.watchKey);
}

/** Smart-link card to an issue; ADF needs an absolute URL. */
async function issueLink(key) {
  const { baseUrl } = await jira('GET', route`/rest/api/3/serverInfo`);
  return { type: 'inlineCard', attrs: { url: `${baseUrl}/browse/${key}` } };
}

/**
 * Can the current user read this comment? Covers deleted comments and
 * comments restricted to a role or group the user is not in.
 */
export async function userCanSeeComment(issueKey, commentId) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment/${commentId}`);
  return res.ok;
}

/** Is the promise's comment still there and visible to everyone who can see the issue? */
async function commentStillPublic(tw) {
  if (!tw.commentId) return true; // armed via MCP: the quote is the agent's own text
  try {
    return !(await getComment(tw.sourceKey, tw.commentId)).visibility;
  } catch {
    return false; // deleted
  }
}

/** A non-sub-task issue type id for the project, used when it has no "Task" type. */
async function fallbackIssueType(project) {
  const meta = await jira('GET', route`/rest/api/3/issue/createmeta/${project}/issuetypes`);
  const type = (meta.issueTypes ?? meta.values ?? []).find((t) => !t.subtask);
  if (!type) throw new Error(`No usable issue type in project ${project}`);
  return { id: type.id };
}

/** Creates an issue, preferring the "Task" type. */
async function createIssue(fields) {
  try {
    return await jira('POST', route`/rest/api/3/issue`, { fields: { ...fields, issuetype: { name: 'Task' } } });
  } catch {
    return jira('POST', route`/rest/api/3/issue`, { fields: { ...fields, issuetype: await fallbackIssueType(fields.project.key) } });
  }
}

const paragraph = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

/**
 * Creates the follow-up ticket and returns its key.
 *
 * The ticket lands in the source project as the app. To avoid leaking the promise:
 * - a source issue with an issue security level passes that level on; if the app
 *   cannot set it, the ticket is created without the quote and task instead;
 * - a promise whose comment was deleted or restricted since is never quoted.
 */
export async function createFollowUp(tw) {
  const project = projectOf(tw.sourceKey);
  const src = await jira('GET', route`/rest/api/3/issue/${tw.sourceKey}?fields=security`);
  const security = src.fields?.security ? { id: src.fields.security.id } : undefined;

  const redacted = {
    project: { key: project },
    summary: `[Tripwire] Follow-up for ${tw.sourceKey}`,
    description: { type: 'doc', version: 1, content: [paragraph(`Tripwire fired: ${conditionText(tw)}. The promise is on ${tw.sourceKey}; open it there.`)] },
  };
  if (!(await commentStillPublic(tw))) return (await createIssue(redacted)).key;

  const full = {
    project: { key: project },
    summary: `[Tripwire] ${tw.task || tw.quote}`.slice(0, 250),
    description: {
      type: 'doc', version: 1,
      content: [
        paragraph(`Tripwire fired: ${conditionText(tw)}. This promise was written on ${tw.sourceKey}:`),
        { type: 'blockquote', content: [paragraph(tw.quote)] },
      ],
    },
  };
  if (!security) return (await createIssue(full)).key;
  try {
    return (await createIssue({ ...full, security })).key;
  } catch (err) {
    console.warn('Could not set issue security on follow-up, creating it without the quote', tw.id, err.message);
    return (await createIssue(redacted)).key;
  }
}

/**
 * Ties the follow-up ticket back to the promise: assigns it to the person who made
 * the promise, adds a "Relates" issue link to the source issue, and labels it
 * "tripwire" so teams can find every follow-up with JQL (labels = tripwire).
 * Both steps are best effort and never throw: the ticket already exists, and an owner
 * who cannot be assigned (no permission, deactivated) must not block the firing.
 * Safe to repeat on a retry: assigning is idempotent and Jira ignores a duplicate link.
 */
export async function connectFollowUp(tw, followUpKey) {
  try {
    if (tw.ownerAccountId) await jira('PUT', route`/rest/api/3/issue/${followUpKey}/assignee`, { accountId: tw.ownerAccountId });
  } catch (err) {
    console.warn('Could not assign follow-up to the promise owner', tw.id, err.message);
  }
  try {
    // shortcut: assumes the default "Relates" link type exists; look it up via /issueLinkType if sites rename it.
    await jira('POST', route`/rest/api/3/issueLink`, {
      type: { name: 'Relates' },
      inwardIssue: { key: followUpKey },
      outwardIssue: { key: tw.sourceKey },
    });
  } catch (err) {
    console.warn('Could not link follow-up to its source issue', tw.id, err.message);
  }
  try {
    // Added after creation, not on create: a project whose screen lacks the Labels field
    // would otherwise reject the whole ticket.
    await jira('PUT', route`/rest/api/3/issue/${followUpKey}`, { update: { labels: [{ add: 'tripwire' }] } });
  } catch (err) {
    console.warn('Could not label follow-up', tw.id, err.message);
  }
}

/** @mentions the promise owner on the source issue. Never throws: the ticket already exists. */
export async function pingOwner(tw, followUpKey, text = `Tripwire fired: ${conditionText(tw)}, so your promise is due. Follow-up: `) {
  try {
    await jira('POST', route`/rest/api/3/issue/${tw.sourceKey}/comment`, {
      body: {
        type: 'doc', version: 1,
        content: [{
          type: 'paragraph',
          content: [
            { type: 'mention', attrs: { id: tw.ownerAccountId } },
            { type: 'text', text: ` ${text}` },
            ...(followUpKey ? [await issueLink(followUpKey)] : []),
          ],
        }],
      },
    });
  } catch (err) {
    console.warn('Tripwire ping failed', tw.id, err.message);
  }
}
