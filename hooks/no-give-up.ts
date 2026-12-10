// Hook for PostToolUseFailure, PostToolUse (MCP tools) and Stop: when Claude hits a missing capability or is about to
// give up, remind it to use Browser Hands or build the missing tool (skill self-tooling) instead of handing up.
// Never fires on the user's own refusals or on hook/policy blocks: those are decisions, not missing tools.
// Silent on any error of its own (exit 0, no output) so it can never break a session.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Installed from a local clone (or --plugin-dir) Claude Code runs the plugin straight from that folder: Claude can edit it,
// and its own tools live inside it. Installed from GitHub it is a copy that updates overwrite.
const ROOT = process.env.CLAUDE_PLUGIN_ROOT || resolve(import.meta.dirname, '..');
export const TOOLS = join(ROOT, 'tools');
const editable = () => existsSync(join(ROOT, '.git'));

const NO_ACCESS = /not connected|permission denied|access (?:is )?denied|\bEACCES\b|\bEPERM\b|forbidden|\b40[13]\b|unauthori[sz]ed|not allowed|(?:cannot|can't|could not|unable to) (?:access|open|reach|connect)|no access|blocked|chrome(?:-extension)?:\/\/|timed out|renderer may be frozen|not installed|command not found|is not recognized as|no such (?:tool|command|file or directory)|unknown (?:tool|command)|not supported|unsupported|not available|unavailable/i;
// The user's decision or a guard someone set up on purpose: respect it, never push past it.
const DECIDED = /user (?:doesn't|does not) want|(?:user|you) (?:denied|declined|rejected|refused|cancel+ed)|denied by (?:the )?user|(?:was|has been) denied|blocked by (?:a |the |your )?(?:hook|administrator|admin|organization)|(?:organization|enterprise|managed) policy|interrupted by (?:the )?user|captcha/i;
const GAVE_UP = [
  /\bI (?:can(?:'|’)t|cannot|am unable to|(?:'|’)m unable to|am not able to|don(?:'|’)t have (?:access|a way|the ability|a tool|permission)|have no (?:access|way))\b/i,
  /\b(?:isn(?:'|’)t|is not) possible\b/i,
  /\byou(?:(?:'|’)ll| will)? (?:need|have) to (?:do|click|open|enable|install|run|allow)\b.{0,60}\b(?:yourself|manually)\b/i,
  /(?:^|[^\p{L}])(?:nemohu|nemůžu|nedokážu|nelze|nejde to|není (?:to )?možné|nemám (?:přístup|možnost|oprávnění|nástroj|jak))(?![\p{L}])/iu,
  /(?:musíte|musíš|budete muset|budeš muset)\b.{0,60}(?:sám|sama|sami|ručně)/iu,
];

export const noAccess = (text: string) => NO_ACCESS.test(text) && !DECIDED.test(text);
// Quoted phrases and code are Claude describing or citing words (e.g. explaining this hook), not Claude giving up.
const QUOTED = /```[\s\S]*?```|`[^`\n]*`|„[^“\n]*“|“[^”\n]*”|"[^"\n]*"|«[^»\n]*»/g;
export const gaveUp = (text: string) => {
  const own = text.replace(QUOTED, ' ');
  return DECIDED.test(own) ? null : GAVE_UP.map((re) => own.match(re)?.[0].trim()).find(Boolean) ?? null;
};

// tools/*.ts (public, committed) + tools/local/*.ts (private, gitignored)
function selfTools(): string[] {
  const ls = (d: string, pre = '') => { try { return readdirSync(d).filter((f) => /.(ts|mjs|js|ps1|sh|py)$/.test(f)).map((f) => pre + f); } catch { return []; } };
  return [...ls(TOOLS), ...ls(join(TOOLS, 'local'), 'local/')].slice(0, 40);
}

export function reminder(why: string) {
  const tools = selfTools();
  return [
    `[never-give-up] ${why} That is a missing capability, not a dead end - don't give up or hand the step to the user yet:`,
    `1. Browser trouble: the built-in browser (mcp__Claude_Browser__* tools, if this session has them) needs no Chrome Allow prompt - try it first for web pages. For the user's real Chrome (Claude in Chrome not connected, chrome:// pages, frozen tab, upload dialog, [BLOCKED] output, extension state, trusted clicks): skill browser-hands, e.g. \`node "${join(ROOT, 'skills', 'browser-hands', 'cdp.ts')}" tabs\`.`,
    `2. No tool for it: skill self-tooling - write the smallest script that does it (TypeScript runs as \`node x.ts\`), run it, fix it until the result is really there, then use it. Reusable ones go into the plugin itself: ${TOOLS} (private ones in tools/local)${tools.length ? `; already there: ${tools.join(', ')}` : ''}.${!editable() ? ' This install is a read-only copy (no .git): tools added here are lost on update - tell the user to install the plugin from a clone (README).' : ' The plugin is a git clone you may change: fix or extend cdp.ts, the bridge, hooks and skills too.'}`,
    `Stop only if the block is the user's decision, a permission they denied, or a safety rule (credentials, payments, CAPTCHAs, destructive steps without consent) - then say so plainly.`,
  ].join('\n');
}

// Text of Claude's last reply: Stop input has it directly in newer Claude Code, else read the transcript (JSONL).
function lastReply(input: { last_assistant_message?: string; transcript_path?: string }): string {
  if (typeof input.last_assistant_message === 'string') return input.last_assistant_message;
  if (!input.transcript_path) return '';
  const lines = readFileSync(input.transcript_path, 'utf8').trimEnd().split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let e;
    try { e = JSON.parse(lines[i]); } catch { continue; }
    if (e.type !== 'assistant') continue;
    const content = e.message?.content;
    const text = typeof content === 'string' ? content : (content || []).filter((b: { type: string }) => b.type === 'text').map((b: { text: string }) => b.text).join('\n');
    if (text) return text;
  }
  return '';
}

// Returns the hook's stdout JSON, or null for "say nothing".
export function decide(input: Record<string, any>): object | null { // eslint-disable-line @typescript-eslint/no-explicit-any
  const ev = input.hook_event_name;
  if (ev === 'PostToolUseFailure') {
    const err = String(input.error ?? '');
    if (input.is_interrupt || !noAccess(err)) return null;
    return { hookSpecificOutput: { hookEventName: ev, additionalContext: reminder(`${input.tool_name} failed: "${err.slice(0, 160)}".`) } };
  }
  if (ev === 'PostToolUse') {
    const out = typeof input.tool_response === 'string' ? input.tool_response : JSON.stringify(input.tool_response ?? '');
    // shortcut: only short replies count as an error message; a long one is page/data content that merely mentions "blocked" etc.
    if (out.length > 1500 || !noAccess(out)) return null;
    return { hookSpecificOutput: { hookEventName: ev, additionalContext: reminder(`${input.tool_name} answered: "${out.slice(0, 160)}".`) } };
  }
  if (ev === 'Stop' || ev === 'SubagentStop') {
    if (input.stop_hook_active) return null; // asked once already: let it stop
    const hit = gaveUp(lastReply(input));
    if (!hit) return null;
    return { decision: 'block', reason: reminder(`Your last reply gives up ("${hit}").`) + '\nIf you already tried both, or it is one of those decisions, end with a short note on what you tried and what the user must do.' };
  }
  return null;
}

// Run as the hook (`node -e "import(...)"` leaves argv[1] empty) or directly; not when a test imports it.
if (!process.argv[1] || import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const r = decide(JSON.parse(readFileSync(0, 'utf8') || '{}'));
    if (r) process.stdout.write(JSON.stringify(r));
  } catch { /* never break the session */ }
}
