// Promise extraction with Forge LLM, falling back to the keyword parser.
// The LLM catches phrasings the keywords miss ("flag ini cuma sampai PAY-12 beres")
// and drops false positives ("kabari kalau PAY-12 done"). A human still presses Arm.
import { chat } from '@forge/llm';
import { detectPromises, cleanLlmPromises, ISSUE_KEY } from './detect';
import { todayUtc } from './condition';
import { takeLlmCall } from './store';

const MODEL = 'claude-haiku-5-5';
// Forge bills every LLM call to the app developer, so each site gets a daily limit (UTC day).
export const LLM_CALLS_PER_DAY = 300;

const TOOL = {
  type: 'function',
  function: {
    name: 'record_promises',
    description: 'Record every conditional promise found in the comment (may be none).',
    parameters: {
      type: 'object',
      properties: {
        promises: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              conditionType: { type: 'string', enum: ['issue', 'version', 'date'], description: 'What ends the wait: another issue being done, a release version shipping, or a calendar date' },
              watchKey: { type: 'string', description: 'For conditionType issue: Jira key of the issue whose completion triggers the promise' },
              version: { type: 'string', description: 'For conditionType version: version name exactly as written, e.g. "2.4" or "v3.0"' },
              date: { type: 'string', description: 'For conditionType date: YYYY-MM-DD, resolving relative dates against today' },
              task: { type: 'string', description: 'Short imperative of what must be done then, in the comment\'s language' },
              quote: { type: 'string', description: 'The exact sentence from the comment containing the promise' },
            },
            required: ['conditionType', 'task', 'quote'],
          },
        },
      },
      required: ['promises'],
    },
  },
};

const SYSTEM = `You find conditional promises in Jira comments: a temporary workaround or deferred task
that someone commits to doing once a condition is met. The condition is one of:
- issue: ANOTHER Jira issue (key in the text, not the current issue) is finished (done, merged, live...)
- version: a release version is shipped ("after v2.4 is released", "setelah rilis 3.0")
- date: a calendar date arrives ("until Jan 15", "sampai akhir bulan", "after Q1")
Comments may be English, Indonesian or mixed. Ignore requests for notifications, questions and plain references.`;

// Cheap pre-check so ordinary comments never reach the (billed) LLM.
const HINT = /\b(kalau|kalo|jika|bila|setelah|sesudah|begitu|sampai|nunggu|menunggu|sebelum|tanggal|tgl|rilis|once|when|after|if|until|till|by|before|release[sd]?|deadline)\b/i;

/** Returns [{ watchKey, task?, sentence }] like detectPromises, but LLM-powered. */
export async function extractPromises(text, selfKey) {
  // Cost guard: no other issue key and no condition-like word, no LLM call.
  const otherKeys = [...text.matchAll(ISSUE_KEY)].filter((m) => m[1] !== selfKey);
  if (!otherKeys.length && !HINT.test(text)) return [];
  const today = todayUtc();
  try {
    if (!(await takeLlmCall(today, LLM_CALLS_PER_DAY))) {
      console.warn('Daily LLM limit reached, using keyword parser');
      return detectPromises(text, selfKey);
    }
    const res = await chat({
      model: MODEL,
      max_completion_tokens: 400,
      tools: [TOOL],
      tool_choice: { type: 'function', function: { name: 'record_promises' } },
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: `Current issue: ${selfKey}\nComment:\n${text.slice(0, 4000)}` },
      ],
    });
    const call = res.choices?.[0]?.message?.tool_calls?.[0];
    const args = typeof call?.function?.arguments === 'string' ? JSON.parse(call.function.arguments) : call?.function?.arguments;
    return cleanLlmPromises(args?.promises, text, selfKey, today);
  } catch (err) {
    // Metadata only: the response may echo comment content.
    console.warn('LLM extraction failed, using keyword parser', err.name, err.context?.status ?? '');
    return detectPromises(text, selfKey);
  }
}
