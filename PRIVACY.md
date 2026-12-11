# Tripwire — Privacy Policy

_Last updated: 10 December 2026_

Tripwire is a Forge app for Jira that turns conditional promises in comments
("remove the flag once PAY-12 is done") into tracked reminders.

## What data Tripwire processes

When a comment is added to a Jira issue, Tripwire reads the comment text to look
for conditional promises. For each promise it finds, it stores:

- the issue key where the promise was written and the comment ID
- the sentence containing the promise and a short task summary
- the condition (another issue key, a release version name, or a date)
- the Atlassian account ID of the comment author and of the person who armed it
- timestamps and the lifecycle state (detected, armed, fired, dismissed)

Comments with restricted visibility (role or group) are skipped and never stored.

## Where data is stored and processed

- All data is stored in **Forge storage**, hosted by Atlassian within the Atlassian
  cloud. Tripwire runs entirely on Atlassian infrastructure ("Runs on Atlassian").
- Comment text is analysed with **Forge LLMs**, an Atlassian-hosted language model
  service. No comment text is sent to any server operated by the app developer or
  any other third party.
- Tripwire has no external backend and makes no outbound requests outside Atlassian.

## How data is used

Stored data is used only to show tripwires in Jira, to fire them when their
condition is met (creating a follow-up issue, assigning it to the owner, linking
it to the source issue and mentioning the owner), and to answer the app's own
MCP tools and Rovo agent for users who use them.
Data is never sold, shared, or used for advertising or model training by the developer.

## Access

Tripwire only shows a tripwire to users who can view the related Jira issues,
using Jira's own permissions.

## Retention and deletion

Data remains in Forge storage while the app is installed, with these exceptions:

- When a comment is deleted, promises from it that nobody armed are deleted, and
  armed or fired promises from it lose their stored sentence.
- When an issue is deleted, every tripwire written on it is deleted.
- Promises from a comment that was deleted or later restricted are shown without
  their text to anyone who cannot read the comment, and are not quoted in
  follow-up tickets.

Uninstalling Tripwire from a site removes the app's stored data according to
Atlassian's Forge data retention policy.

## Contact

Questions about this policy: hisamabilkhoir99@gmail.com
