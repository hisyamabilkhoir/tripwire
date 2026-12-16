# Tripwire

**Alarms for conditional promises in Jira.**

> "Let's use a feature flag for now. We'll remove it once PAY-12 is done."

Teams write promises like this in Jira comments every day. Then other work piles up, PAY-12 ships months later, and nobody remembers the flag until it breaks something in production. Reminder apps know dates, not events, and nobody tracks hacks like this by hand.

Tripwire finds these promises when they are written, lets the team arm them, and fires a follow-up ticket when the condition actually happens.

Built for [Atlassian Codegeist 2026](https://codegeist2026.devpost.com/) on Forge.

[![Watch the Tripwire demo video on YouTube (3:46)](docs/screenshots/video.png)](https://youtu.be/RWe52a98ios)

- **Demo video (3:46):** [youtu.be/RWe52a98ios](https://youtu.be/RWe52a98ios)
- **Install (Jira Cloud):** [install link](https://developer.atlassian.com/console/install/d10066ef-539d-41fd-9482-9a3eb711dfa4?signature=AYABeI6PhjdWYVx0OKssfJVwQbgAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBWNmez5L8U8rmL7w86p5TTgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDEniqH5vstcbzfySqwIBEIA7Vm1eCBAXo34zwuvKEBWHytJwUzTjcAdag17mRATdlgJ%2BCHCEJWCgWoQeTTocU6dIp322bTDNTBR%2F%2FIsAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH0XMVuj%2FC9QNGmmol%2FXGJ%2FAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM3OFc668RSeIh9FdmAgEQgDtP3wAbKf%2FrvxLAJlMQ7Dnawz9GFGviPd6Sqx6%2BJLXSbxUUx9iagaIBH2T7yifthTdZS%2FTsAv6BTN7ByAAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAXh802PEvKPfzbwf1dq%2BycgAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAw7LzOwluuwV%2BEvPEMCARCAOxNrnANYjS%2Bvnl39PLy1zYS8lvs8%2FTbX6nT8KamVl0VGjagXcaY1jKh8%2FSoY6n32cBNWMHJ9K3dflUyUAgAAAAAMAAAQAAAAAAAAAAAAAAAAAPpINvBgA99Pq33znTghRiH%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLuyo%2BfESwMx1hhM4qPEwyEH1pLkoQsHVb6oB0iwezi%2BsZCLnXFMhDElJf349ckSqObOzRIWRBvHDCAVE1JHX6tTv8%3D&product=jira)
- **Privacy:** [PRIVACY.md](PRIVACY.md)

## How it works: detect, arm, fire

1. **Detect.** When someone comments on an issue, Tripwire reads the comment and looks for a conditional promise. It shows each one in the **Tripwire** issue panel as `DETECTED`, with the original sentence and the task.
2. **Arm.** A person reviews the promise and presses **Arm**. If the detection got the condition or the task wrong, **Edit** corrects it first. Nothing is tracked without a human decision. An armed tripwire can be disarmed again.
3. **Fire.** When the condition happens, Tripwire creates a follow-up Task in the same project. The task quotes the original promise, is assigned to the person who made it, is linked to the source issue, and carries the label `tripwire` so `labels = tripwire` finds every follow-up. Tripwire also @mentions that person on the source issue.

Promises do not quietly rot: a detection nobody armed for a week, and an armed promise still waiting after 30 days, each get one reminder that @mentions the author on the source issue.

A tripwire waits for exactly one of three conditions:

| Condition | Example comment | Fires on |
|---|---|---|
| Another issue is done | "Remove the flag once PAY-12 is done." | `avi:jira:updated:issue`, when the watched issue reaches the Done status category |
| A version is released | "Drop the shim after v2.4 is released." | `avi:jira:released:version` in the source issue's project (`v2.4` and `2.4` match) |
| A date arrives | "Keep the banner until 2027-01-15." | Hourly scheduled trigger, UTC |

Comments can be in English, Indonesian or a mix of both.

Two promises detected in one comment, waiting for a person to arm them:

![Issue panel with two detected promises](docs/screenshots/detected.png)

If the detection got the condition or the task wrong, Edit corrects it before arming:

<img src="docs/screenshots/edit.png" alt="Edit form for a detected promise: condition type, issue key and follow-up task" width="428">

After version 3.0 is released, one has fired and created its follow-up ticket:

![Issue panel with one armed and one fired tripwire](docs/screenshots/fired.png)

The follow-up ticket quotes the promise, is assigned to its author, links back to the source issue and carries the `tripwire` label:

![Follow-up ticket assigned to the promise author, linked to the source issue and labelled tripwire](docs/screenshots/follow-up.png)

## Where it lives in Jira

- **Issue panel**: the promises on this issue, with Arm, Edit, Dismiss and Disarm buttons. If the panel is not visible on an issue yet, click the apps icon below the issue title and choose **Tripwire**.
- **Global page** (Apps → Tripwire): every tripwire on the site with its state, condition and follow-up ticket, filterable by state.
- **Rovo MCP server**: AI coding agents (for example Claude Code) can work with tripwires while they write code.
  - `tripwire-arm` records a temporary hack the moment the agent adds it.
  - `tripwire-list` lists tripwires by issue or state.
  - `tripwire-check` shows which promises will fire before an issue is finished.
  - `tripwire-disarm` cancels a tripwire once the hack is gone, and says so in a comment on the issue.
- **Rovo agent** "Tripwire": ask Rovo in Jira "what fires when I finish this issue?" or "which promises are still armed?". It uses the same four actions.

The global page, filterable by state:

![Global page listing all tripwires on the site with a state filter](docs/screenshots/global-page.png)

The Tripwire Rovo agent answering "What fires when PLAT-33538 is done?":

<img src="docs/screenshots/rovo-agent.png" alt="Tripwire Rovo agent listing the armed tripwire that fires when PLAT-33538 is done" width="399">

Asked to disarm a promise, the agent shows a confirmation card first, then leaves a comment on the issue:

![Rovo confirmation card, the disarm result and the comment Tripwire leaves on the issue](docs/screenshots/rovo-disarm.png)

Claude Code arming a tripwire through the Rovo MCP server:

![Claude Code calling tripwire-arm](docs/screenshots/mcp.png)

## Detection

Promise extraction uses **Forge LLM** (`claude-haiku-5-5`) with a forced tool call that returns structured promises. It catches phrasings that keywords miss and ignores near misses such as "let me know when PAY-12 is done".

To keep this cheap and safe:

- A keyword pre-check skips the LLM for ordinary comments.
- Every LLM result must be grounded in the comment. The quote must appear verbatim and the issue key or version must occur in the text. A date must lie between today and five years ahead. Anything else is dropped, so a prompt injection or hallucination cannot invent a tripwire.
- Each site gets at most 300 LLM calls per day (UTC).
- If the LLM call fails or the daily limit is reached, a deterministic keyword parser takes over. It only finds promises that wait for another issue, not for a version or a date.

## Security and permissions

- Scopes: `read:jira-work`, `write:jira-work`, `storage:app`. No egress.
- The panel and global page only show tripwires whose source and watched issues the current user can see.
- A promise whose comment the viewer cannot read (deleted, or restricted to a role or group) is shown without its text. Restricted comments are never scanned in the first place.
- Arm, Edit, Dismiss and Disarm, in the UI and through MCP or Rovo, require permission to comment and create issues in the project.
- The follow-up ticket keeps the source issue's issue security level. If the app cannot set it, or the comment was deleted or restricted since, the ticket is created without the promise text.
- Deleting a comment removes its unarmed promises and the text of armed ones. Deleting a source issue removes its tripwires.
- Data stays in Forge storage on the customer's site. See [PRIVACY.md](PRIVACY.md).

## Reliability

- A storage lock makes concurrent events fire a tripwire once.
- The ticket key is saved as soon as the ticket exists. A fire attempt that crashes or times out is retried by the hourly run without creating a second ticket.
- When a watched issue moves to another project, its tripwires follow the new key. When it is deleted, armed tripwires are dismissed and their owners are told.
- Index keys in storage let issue events and the issue panel read only their own tripwires.
- Reminders are sent once per state (`remindedFor`), so the hourly run never repeats them. They never quote the promise or name its condition.

## Known limitations

- Forge has no event for edited comments, so a promise added by editing a comment is not detected.
- Showing a list checks each comment's visibility with one request per comment, which is slow for very long lists.

## Project layout

```
manifest.yml          Forge modules: issue panel, global page, triggers, scheduled trigger, Rovo MCP server, Rovo agent
src/triggers.js       Event handlers: comment -> DETECTED, issue done / version released / date -> FIRED
src/extract.js        Forge LLM extraction with keyword fallback
src/detect.js         Keyword parser, ADF-to-text, LLM result validation
src/condition.js      Condition helpers shared by backend and UI
src/jira.js           Jira REST calls: permissions, follow-up ticket (assign + link), mention comment
src/store.js          Forge KVS storage for tripwire records
src/resolver.js       UI actions: list, edit, arm, dismiss, disarm
src/mcp.js            Rovo MCP and Rovo agent actions: arm, list, check, disarm
src/frontend/         UI Kit issue panel and global page
test/                 Unit and flow tests with in-memory Forge fakes (npm test)
docs/                 Motion intro for the demo video
```

## Develop

Requirements: Node.js 24 and the [Forge CLI](https://developer.atlassian.com/platform/forge/getting-started/).

```sh
npm install
npm test
forge lint
forge deploy --non-interactive -e development
forge install --non-interactive --site <your-site>.atlassian.net --product jira --environment development
```

To use your own copy, run `forge register` first so the app gets an id in your Developer Space.

## License

[MIT](LICENSE)
