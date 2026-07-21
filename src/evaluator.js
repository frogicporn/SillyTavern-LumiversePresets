/**
 * Macro evaluator — pure module, no SillyTavern imports (node-testable).
 *
 * An independent, original implementation of a macro language compatible with
 * Lumiverse presets. It contains no code from the Lumiverse project; the
 * observable language behavior it targets is:
 * - {{if cond}}…{{elseif cond}}…{{else}}…{{/if}}, {{unless}}, inline {{if cond::then}}
 * - Comparisons in conditions (==, !=, >=, <=, >, <), leftmost operator wins
 * - Falsy set: "", "0", "false", "null", "undefined", "no", "off"
 * - Var scopes: plain vars are per-generation ephemeral (seeded from preset
 *   sliders), @chatvars persist per chat, $gvars are global
 * - Unknown macros pass through as literal text
 *
 * The importer rewrites owned macros to an "lv:" prefix so SillyTavern's own
 * engine never touches them; this evaluator only acts on lv:-prefixed macros.
 */

import { LIB_INDEX, LIB_HEADS } from './macro-lib.js';

export const LV_PREFIX = 'lv:';

const FALSY = new Set(['', '0', 'false', 'null', 'undefined', 'no', 'off']);
const COMPARISON_OPS = ['==', '!=', '>=', '<=', '>', '<'];

/** Heads the importer rewrites to lv: and this evaluator owns. */
export const OWNED_HEADS = new Set([
    // control flow
    'if', 'elseif', 'else', 'unless',
    // ephemeral (generation-scoped) vars — Lumiverse "local" scope
    'setvar', 'getvar', 'addvar', 'incvar', 'decvar', 'hasvar', 'deletevar', 'var',
    // chat-persisted vars
    'setchatvar', 'getchatvar', 'addchatvar', 'incchatvar', 'decchatvar', 'haschatvar', 'deletechatvar',
    // global vars (incl. ST-style aliases)
    'setgvar', 'getgvar', 'addgvar', 'incgvar', 'decgvar', 'hasgvar', 'deletegvar',
    'setglobalvar', 'getglobalvar', 'addglobalvar', 'incglobalvar', 'decglobalvar',
    // lumia / loom (pack system)
    'lumiadef', 'lumiabehavior', 'lumiapersonality', 'lumiaquirks', 'lumiaself',
    'lumiaooc', 'lumiaoocerotic', 'lumiaooceroticbleed', 'lumiaooctrigger',
    'lumiacouncilinst', 'lumiacouncildeliberation', 'lumiacouncilresult',
    'lumiacouncilmodeactive', 'lumiacounciltoolsactive', 'lumiacounciltoolslist',
    'lumiastatesynthesis', 'lumiamessagecount', 'randomlumia',
    'loomstyle', 'loomutils', 'loomretrofits', 'loomsovhand', 'loomsovhandactive',
    'loomsummary', 'loomsummaryprompt', 'loomcontinueprompt', 'loomcouncilresult',
    'loomlastusermessage', 'loomlastcharmessage', 'loomlastmessagename',
    // chain-of-thought formatting
    'reasoningprefix', 'reasoningsuffix',
    // identity helpers ST lacks
    'isnarrator', 'groupothers', 'isgroupchat',
    // logic primitives seen in preset corpus
    'not',
    // internal sentinels (importer-generated; resolve to nothing if left behind)
    'append', 'blk',
    // server-backed Lumiverse state → stubs
    'arc', 'memorysalience', 'relationships', 'entities', 'entitycount',
    'entityfacts', 'entityname', 'cortexactive', 'charactercolors',
    'memories', 'memoriescount', 'memoriesactive', 'memoriesraw',
    'databank', 'databankactive', 'databankcount', 'databankraw',
    'isMultiplayer'.toLowerCase(), 'players', 'playercount', 'currentplayer', 'hostname',
]);
// the stateless macro library (logic/math/strings/lists/iteration/…) is owned too
for (const h of LIB_HEADS) OWNED_HEADS.add(h);

/** Owned heads that are stubs (empty until a real backend exists). */
export const STUB_HEADS = new Set([
    'arc', 'memorysalience', 'relationships', 'entities', 'entitycount',
    'entityfacts', 'entityname', 'cortexactive', 'charactercolors',
    'memories', 'memoriescount', 'memoriesactive', 'memoriesraw',
    'databank', 'databankactive', 'databankcount', 'databankraw',
    'ismultiplayer', 'players', 'playercount', 'currentplayer', 'hostname',
    'lumiastatesynthesis', 'lumiamessagecount',
]);

/** ST-native heads the importer leaves for SillyTavern, mapped to canonical casing.
 * (random/pick are NOT native passthroughs: Lumiverse's numeric-range semantics
 * differ from ST's, so the library owns them.) */
export const NATIVE_HEADS = new Map([
    'user', 'char', 'group', 'description', 'personality', 'scenario', 'persona',
    'mesExamples', 'input', 'lastMessage', 'lastUserMessage', 'lastCharMessage',
    'date', 'time', 'weekday', 'isotime', 'isodate', 'datetimeformat', 'idle_duration',
    'roll', 'trim', 'newline', 'noop', 'original', 'model', 'charVersion',
].map(h => [h.toLowerCase(), h]));

/** Find the next balanced {{...}} starting at or after `from`. */
export function findMacro(text, from = 0) {
    const start = text.indexOf('{{', from);
    if (start === -1) return null;
    let depth = 0;
    let i = start;
    while (i < text.length - 1) {
        if (text[i] === '{' && text[i + 1] === '{') { depth++; i += 2; continue; }
        if (text[i] === '}' && text[i + 1] === '}') {
            depth--; i += 2;
            if (depth === 0) return { start, end: i, inner: text.slice(start + 2, i - 2) };
            continue;
        }
        i++;
    }
    return null; // unbalanced tail — caller treats rest as text
}

/**
 * Parse a macro's inner text into head info.
 * Returns { lv, flags, comment, closing, shorthand, head, rest }
 * where `rest` is the raw text after the head token (args, unsplit).
 */
export function parseHead(rawInner) {
    let inner = rawInner.trim();
    const lv = inner.toLowerCase().startsWith(LV_PREFIX);
    if (lv) inner = inner.slice(LV_PREFIX.length);
    let flags = '';
    while (inner.startsWith('#')) { // '#' = preserve-whitespace flag
        flags += inner[0];
        inner = inner.slice(1);
    }
    if (inner.startsWith('//')) return { lv, flags, comment: true };
    let closing = false;
    if (inner.startsWith('/')) { closing = true; inner = inner.slice(1); }
    if (/^[.$@]/.test(inner)) {
        const m = inner.match(/^([.$@])([a-zA-Z][\w-]*\w|[a-zA-Z])/);
        if (m) return { lv, flags, closing, shorthand: m[1], head: m[2], rest: inner.slice(m[0].length) };
    }
    const m = inner.match(/^([a-zA-Z][\w-]*(?:\.[a-zA-Z][\w-]*)*)/);
    if (!m) return { lv, flags, closing, head: '', rest: inner };
    let rest = inner.slice(m[1].length);
    if (rest.startsWith('::')) rest = rest.slice(2);
    else if (rest.startsWith(':')) rest = rest.slice(1);
    else rest = rest.replace(/^\s+/, '');
    return { lv, flags, closing, head: m[1], rest };
}

/** Split argument text on top-level '::' (nesting-aware). */
export function splitArgs(text) {
    const args = [];
    let depth = 0, cur = '', i = 0;
    while (i < text.length) {
        if (text[i] === '{' && text[i + 1] === '{') { depth++; cur += '{{'; i += 2; continue; }
        if (text[i] === '}' && text[i + 1] === '}') { depth--; cur += '}}'; i += 2; continue; }
        if (depth === 0 && text[i] === ':' && text[i + 1] === ':') { args.push(cur); cur = ''; i += 2; continue; }
        cur += text[i]; i++;
    }
    args.push(cur);
    return args;
}

function toNum(v) {
    const n = parseFloat(v);
    return Number.isNaN(n) ? null : n;
}

function isFalsy(value) {
    return FALSY.has(String(value).trim().toLowerCase());
}

/**
 * @param {object} adapter — host bindings:
 *   getChatVar(n), setChatVar(n,v), getGlobalVar(n), setGlobalVar(n,v),
 *   getSliders() → {name:value}, lumia(head, args) → string|null,
 *   reasoningFmt(kind, raw) → string, groupOthers() → string,
 *   report(kind, head) — telemetry for stubs/unknowns
 */
export function createEvaluator(adapter) {
    const a = {
        getChatVar: () => '', setChatVar: () => {},
        getGlobalVar: () => '', setGlobalVar: () => {},
        getSliders: () => ({}), lumia: () => null,
        reasoningFmt: (kind) => (kind === 'prefix' ? '<think>' : '</think>'),
        groupOthers: () => '', report: () => {},
        ...adapter,
    };

    function newState() {
        const vars = new Map();
        const sliders = a.getSliders() || {};
        for (const [k, v] of Object.entries(sliders)) vars.set(k, String(v));
        return { vars };
    }

    function readVar(scope, name, state) {
        if (scope === '@') return String(a.getChatVar(name) ?? '');
        if (scope === '$') return String(a.getGlobalVar(name) ?? '');
        return state.vars.has(name) ? state.vars.get(name) : '';
    }

    function writeVar(scope, name, value, state) {
        if (scope === '@') a.setChatVar(name, value);
        else if (scope === '$') a.setGlobalVar(name, value);
        else state.vars.set(name, String(value));
    }

    /** Resolve bare .x / $x / @x tokens inside condition text. */
    function resolveShorthands(text, state) {
        return text.replace(/(^|[\s(!])([.$@])([a-zA-Z][\w-]*)/g,
            (m, pre, scope, name) => pre + readVar(scope, name, state));
    }

    /** Truthiness of an already-resolved condition string (comparison-aware). */
    function conditionValueTruthy(cond) {
        // unresolved macros mean the value couldn't be determined — falsy
        if (cond.includes('{{') && cond.includes('}}')) return false;
        let truthy;
        // leftmost comparison operator, longest at that position
        let best = null;
        for (const op of COMPARISON_OPS) {
            const idx = cond.indexOf(op);
            if (idx === -1) continue;
            if (!best || idx < best.idx || (idx === best.idx && op.length > best.op.length)) best = { op, idx };
        }
        if (best) {
            const lv = cond.slice(0, best.idx).trim();
            const rv = cond.slice(best.idx + best.op.length).trim();
            const ln = toNum(lv), rn = toNum(rv);
            const numeric = ln !== null && rn !== null;
            switch (best.op) {
                case '==': truthy = numeric ? ln === rn : lv.toLowerCase() === rv.toLowerCase(); break;
                case '!=': truthy = numeric ? ln !== rn : lv.toLowerCase() !== rv.toLowerCase(); break;
                case '>=': truthy = numeric ? ln >= rn : lv >= rv; break;
                case '<=': truthy = numeric ? ln <= rn : lv <= rv; break;
                case '>': truthy = numeric ? ln > rn : lv > rv; break;
                case '<': truthy = numeric ? ln < rn : lv < rv; break;
            }
        } else {
            truthy = !isFalsy(cond);
        }
        return truthy;
    }

    function evalCondition(raw, state) {
        let cond = raw.trim();
        let inverted = false;
        if (cond.startsWith('!')) { inverted = true; cond = cond.slice(1).trim(); }
        cond = evalText(cond, state);
        cond = resolveShorthands(cond, state).trim();
        const truthy = conditionValueTruthy(cond);
        return inverted ? !truthy : truthy;
    }

    /** True when a parsed head opens a scoped block ({{if cond}} with no '::' branch args). */
    function isScopedOpen(h) {
        return h.lv && !h.comment && !h.closing && !h.shorthand
            && (h.head === 'if' || h.head === 'unless')
            && splitArgs(h.rest ?? '').length === 1;
    }

    function isBlockClose(h) {
        return h.lv && !h.comment && h.closing && (h.head === 'if' || h.head === 'unless');
    }

    function findBlockEnd(text, from) {
        let depth = 1;
        let pos = from;
        while (true) {
            const m = findMacro(text, pos);
            if (!m) return null;
            const h = parseHead(m.inner);
            if (isScopedOpen(h)) depth++;
            else if (isBlockClose(h)) {
                depth--;
                if (depth === 0) return { body: text.slice(from, m.start), closeEnd: m.end };
            }
            pos = m.end;
        }
    }

    /**
     * Find the matching {{lv:/name}} for a library scoped macro, counting
     * nested opens of the same macro (aliases resolve to the same definition).
     * Limitation: an inline (closer-less) use of the same macro inside its own
     * scoped body will miscount — rare enough to accept.
     */
    function findLibBlockEnd(text, from, def) {
        let depth = 1;
        let pos = from;
        while (true) {
            const m = findMacro(text, pos);
            if (!m) return null;
            const h = parseHead(m.inner);
            if (h.lv && !h.comment && !h.shorthand && h.head) {
                const hDef = LIB_INDEX.get(h.head.toLowerCase().split('.')[0]);
                if (hDef === def) {
                    if (h.closing) {
                        depth--;
                        if (depth === 0) return { body: text.slice(from, m.start), closeEnd: m.end };
                    } else {
                        depth++;
                    }
                }
            }
            pos = m.end;
        }
    }

    /** Top-level scoped child blocks of the given head names inside a body (for scoped switch). */
    function scopedChildren(body, names, state) {
        const out = [];
        let pos = 0;
        while (true) {
            const m = findMacro(body, pos);
            if (!m) break;
            const h = parseHead(m.inner);
            const base = (h.head || '').toLowerCase().split('.')[0];
            if (h.lv && !h.comment && !h.closing && names.includes(base)) {
                const def = LIB_INDEX.get(base);
                const block = def ? findLibBlockEnd(body, m.end, def) : null;
                if (block) {
                    const argsRaw = h.rest ?? '';
                    out.push({ head: base, args: argsRaw === '' ? [] : splitArgs(argsRaw), body: block.body });
                    pos = block.closeEnd;
                    continue;
                }
            }
            pos = m.end;
        }
        return out;
    }

    /** Run a library macro with the shared handler context. */
    function runLibMacro(def, h, state, scoped) {
        const argsRaw = h.rest ?? '';
        const rawArgs = argsRaw === '' ? [] : splitArgs(argsRaw);
        let resolvedCache = null;
        const resolvedAll = () => (resolvedCache ??= rawArgs.map(s => evalText(s, state)));
        const ctx = {
            raw: (i) => rawArgs[i] ?? '',
            rawCount: rawArgs.length,
            arg: (i) => resolvedAll()[i] ?? '',
            argInt: (i, d = 0) => {
                const n = parseInt(resolvedAll()[i], 10);
                return Number.isNaN(n) ? d : n;
            },
            argNum: (i) => parseFloat(resolvedAll()[i]),
            all: () => [...resolvedAll()],
            count: rawArgs.length,
            resolve: (s) => evalText(s ?? '', state),
            hasBody: !!scoped,
            bodyRaw: scoped ? scoped.body : '',
            body: () => evalText(scoped ? scoped.body : '', state),
            truthy: (s) => conditionValueTruthy(String(s ?? '').trim()),
            cond: (s) => evalCondition(String(s ?? ''), state),
            vars: {
                get: (n) => state.vars.has(n) ? state.vars.get(n) : '',
                set: (n, v) => state.vars.set(n, String(v)),
                has: (n) => state.vars.has(n),
                del: (n) => state.vars.delete(n),
            },
            sliderDefaults: a.getSliderDefaults?.() || {},
            blocks: (names) => scopedChildren(scoped ? scoped.body : '', names, state),
        };
        try {
            return String(def.fn(ctx) ?? '');
        } catch (err) {
            a.report('error', `${h.head}: ${err.message}`);
            return '';
        }
    }

    /** Split a block body into branches on top-level elseif/else. */
    function splitBranches(body) {
        const branches = []; // {cond: undefined|string|null, text} — undefined = opener branch, null = else
        let depth = 0, pos = 0, segStart = 0, curCond = undefined;
        const push = (end) => branches.push({ cond: curCond, text: body.slice(segStart, end) });
        while (true) {
            const m = findMacro(body, pos);
            if (!m) break;
            const h = parseHead(m.inner);
            if (isScopedOpen(h)) depth++;
            else if (isBlockClose(h)) depth--;
            else if (depth === 0 && h.lv && !h.comment && !h.closing) {
                if (h.head === 'elseif') { push(m.start); segStart = m.end; curCond = h.rest ?? ''; }
                else if (h.head === 'else' && (h.rest ?? '') === '') { push(m.start); segStart = m.end; curCond = null; }
            }
            pos = m.end;
        }
        push(body.length);
        return branches;
    }

    function handleMacro(h, state) {
        const fullHead = (h.head || '').toLowerCase();
        const head = fullHead.split('.')[0]; // dotted props: lumiaDef.len, randomLumia.name
        const headProp = fullHead.includes('.') ? fullHead.slice(head.length + 1) : '';
        const argsRaw = h.rest ?? '';

        if (h.comment) return '';
        if (h.shorthand) return readVar(h.shorthand, h.head, state);

        // resolve nested macros inside args before splitting, except var names are plain
        const resolveArgs = () => splitArgs(argsRaw).map(s => evalText(s, state));

        const scopeOf = (hd) => hd.includes('chatvar') ? '@' : (hd.includes('gvar') || hd.includes('globalvar')) ? '$' : '.';
        const bare = head.replace(/(chat|g|global)?var$/, 'var');

        switch (bare) {
            case 'setvar': {
                const [name, ...vals] = resolveArgs();
                writeVar(scopeOf(head), name.trim(), vals.join('::'), state);
                return '';
            }
            case 'getvar': case 'var': {
                const args = resolveArgs();
                const name = (args[0] ?? '').trim();
                if ((args[1] ?? '').trim().toLowerCase() === 'ison') {
                    // multiselect AND-query: 'true' iff every listed key is selected
                    const wanted = (args[2] ?? '').split(',').map(s => s.trim()).filter(Boolean);
                    if (!wanted.length) return 'true';
                    const current = new Set(readVar('.', name, state).split(',').map(s => s.trim()).filter(Boolean));
                    return wanted.every(k => current.has(k)) ? 'true' : 'false';
                }
                return readVar(scopeOf(head), name, state);
            }
            case 'addvar': {
                const [name, val] = resolveArgs();
                const cur = toNum(readVar(scopeOf(head), name.trim(), state)) ?? 0;
                writeVar(scopeOf(head), name.trim(), String(cur + (toNum(val) ?? 0)), state);
                return '';
            }
            case 'incvar': case 'decvar': {
                const [name] = resolveArgs();
                const cur = toNum(readVar(scopeOf(head), name.trim(), state)) ?? 0;
                writeVar(scopeOf(head), name.trim(), String(bare === 'incvar' ? cur + 1 : cur - 1), state);
                return '';
            }
            case 'hasvar': {
                const [name] = resolveArgs();
                const scope = scopeOf(head);
                if (scope === '.') return state.vars.has(name.trim()) ? 'true' : 'false';
                return readVar(scope, name.trim(), state) !== '' ? 'true' : 'false';
            }
            case 'deletevar': {
                const [name] = resolveArgs();
                const scope = scopeOf(head);
                if (scope === '.') state.vars.delete(name.trim());
                else writeVar(scope, name.trim(), '', state);
                return '';
            }
        }

        if (head === 'reasoningprefix' || head === 'reasoningsuffix') {
            return a.reasoningFmt(head === 'reasoningprefix' ? 'prefix' : 'suffix', resolveArgs()[0] === 'raw');
        }
        if (head === 'isnarrator') return '';
        if (head === 'groupothers') return a.groupOthers();
        if (head === 'isgroupchat') return a.isGroupChat?.() ? 'true' : 'false';
        if (head === 'append' || head === 'blk') return ''; // sentinel leftovers

        // stateless library (inline form; scoped forms are handled in evalText)
        const libDef = LIB_INDEX.get(head);
        if (libDef) return runLibMacro(libDef, h, state, null);

        if (STUB_HEADS.has(head)) { a.report('stub', head); return ''; }

        if (head.startsWith('lumia') || head.startsWith('loom') || head === 'randomlumia') {
            const args = resolveArgs().filter(s => s !== '');
            if (headProp) args.unshift(headProp); // {{lumiaDef.len}} → ('lumiadef', ['len'])
            const out = a.lumia(head, args);
            if (out === null || out === undefined) { a.report('stub', head); return ''; }
            return out;
        }

        a.report('unknown', head);
        return '';
    }

    /** Evaluate all lv: macros in a text with the given generation state. */
    function evalText(text, state) {
        if (!text || !text.includes('{{')) return text ?? '';
        let out = '';
        let pos = 0;
        while (true) {
            const m = findMacro(text, pos);
            if (!m) { out += text.slice(pos); break; }
            out += text.slice(pos, m.start);
            const h = parseHead(m.inner);
            if (!h.lv) { out += text.slice(m.start, m.end); pos = m.end; continue; }

            if (!h.closing && (h.head === 'if' || h.head === 'unless') && !h.comment && !h.shorthand) {
                const args = splitArgs(h.rest ?? '');
                if (args.length >= 2) {
                    // inline {{lv:if cond::then::else?}}
                    const truthy = evalCondition(args[0], state);
                    const chosen = h.head === 'unless' ? !truthy : truthy;
                    const branch = chosen ? args[1] : (args[2] ?? '');
                    const res = evalText(branch, state);
                    out += h.flags.includes('#') ? res : res.trim();
                    pos = m.end; continue;
                }
                const block = findBlockEnd(text, m.end);
                if (!block) { pos = m.end; continue; } // unclosed — drop the opener
                const branches = splitBranches(block.body);
                let result = '';
                for (const br of branches) {
                    let hit;
                    if (br.cond === undefined) hit = evalCondition(h.rest, state); // first branch uses opener's condition
                    else if (br.cond === null) hit = true; // else
                    else hit = evalCondition(br.cond, state); // elseif
                    if (h.head === 'unless' && br.cond === undefined) hit = !hit;
                    if (hit) { result = evalText(br.text, state); break; }
                }
                out += h.flags.includes('#') ? result : result.trim();
                pos = block.closeEnd; continue;
            }

            // library macros with scoped bodies ({{lv:foreach::…}}…{{lv:/foreach}})
            if (!h.closing && !h.comment && !h.shorthand && h.head) {
                const def = LIB_INDEX.get(h.head.toLowerCase().split('.')[0]);
                if (def?.scoped) {
                    const block = findLibBlockEnd(text, m.end, def);
                    if (block) {
                        out += runLibMacro(def, h, state, { body: block.body });
                        pos = block.closeEnd;
                        continue;
                    }
                    if (def.scoped === 'required') { pos = m.end; continue; } // body missing — drop
                }
            }

            if (h.closing) { pos = m.end; continue; } // stray closer
            out += handleMacro(h, state);
            pos = m.end;
        }
        return out;
    }

    const APPEND_RE = /\{\{lv:append::(user|assistant)::(\d+)\}\}/i;
    const BLK_RE = /\{\{lv:blk\}\}/i;
    const msgText = (m) => typeof m.content === 'string'
        ? m.content
        : Array.isArray(m.content) ? (m.content.find(p => p?.type === 'text')?.text ?? '') : '';

    /**
     * Lumiverse append-role semantics: messages carrying an {{lv:append::role::depth}}
     * sentinel are removed and their content merged into the depth-th-from-last
     * CHAT-HISTORY message of that role ("\n" separator, group contents joined
     * directly). Preset-block messages (tagged {{lv:blk}}) are not valid targets.
     * No target → the append is dropped, exactly like Lumiverse.
     */
    function applyAppends(chat) {
        const appends = []; // in original order
        for (let i = chat.length - 1; i >= 0; i--) {
            const text = msgText(chat[i]);
            const m = APPEND_RE.exec(text);
            if (!m) continue;
            appends.unshift({
                baseRole: m[1].toLowerCase(),
                depth: Number(m[2]),
                content: text.replace(APPEND_RE, ''),
            });
            chat.splice(i, 1);
        }
        if (!appends.length) return;

        const groups = new Map();
        for (const ap of appends) {
            const key = `${ap.baseRole}:${ap.depth}`;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(ap);
        }
        for (const group of groups.values()) {
            const targetRole = group[0].baseRole;
            const targetDepth = group[0].depth;
            const combined = group.map(g => g.content).join('');
            let skipped = 0;
            for (let i = chat.length - 1; i >= 0; i--) {
                const msg = chat[i];
                if (msg.role !== targetRole || msg.tool_calls) continue;
                if (BLK_RE.test(msgText(msg))) continue; // preset block, not history
                if (skipped < targetDepth) { skipped++; continue; }
                appendToMessage(msg, combined);
                break;
            }
            // target not found → dropped silently (matches Lumiverse behavior)
        }
    }

    function appendToMessage(msg, extra) {
        if (typeof msg.content === 'string') {
            msg.content += '\n' + extra;
            return;
        }
        if (!Array.isArray(msg.content)) return;
        const textPart = msg.content.find(p => p?.type === 'text');
        if (textPart) textPart.text += '\n' + extra;
        else msg.content.unshift({ type: 'text', text: extra });
    }

    /**
     * Evaluate an array of chat-completion messages in place (shared state,
     * in order). Applies Lumiverse append-role relocation first, then evaluates;
     * removes messages that become empty. Returns the state.
     */
    function evaluateMessages(chat) {
        applyAppends(chat);
        const state = newState();
        for (const msg of chat) {
            const kind = typeof msg.content;
            if (kind === 'string') {
                msg.content = evalText(msg.content, state);
            } else if (Array.isArray(msg.content)) {
                msg.content.forEach(part => {
                    if (typeof part?.text === 'string') part.text = evalText(part.text, state);
                });
            }
        }
        for (let i = chat.length - 1; i >= 0; i--) {
            const c = chat[i];
            if (typeof c.content === 'string' && c.content.trim() === '' && !c.tool_calls) chat.splice(i, 1);
        }
        return state;
    }

    return { evalText, evaluateMessages, newState, evalCondition, _internals: { splitBranches, findBlockEnd } };
}
