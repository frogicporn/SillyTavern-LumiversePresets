/**
 * Lumiverse stateless macro library — logic, math, strings, lists, iteration,
 * formatting, entropy, prompt-vars. Behavior reimplemented from the Lumiverse
 * macro documentation and observed semantics in original code.
 *
 * Contract: every macro returns a string. Boolean macros return "true" for
 * true and "" for false (composable with {{if}} conditions). Lists are
 * comma-separated strings; items are trimmed and blanks dropped.
 *
 * Handler ctx:
 *   args        — eagerly resolved argument strings
 *   rawArgs     — unresolved argument strings (for lazy macros)
 *   resolve(s)  — evaluate macros in a string against the current state
 *   isScoped    — true when the macro has a {{lv:/name}} body
 *   body        — raw body text (unresolved; resolve() as needed)
 *   isTruthy(s) — Lumiverse condition truthiness (comparisons NOT applied)
 *   evalCondition(s) — full {{if}}-style condition evaluation
 *   vars        — { get(name), set(name, value), has(name), del(name) } ephemeral scope
 *   sliders     — preset variable values {name: value}
 */

const MAX_LIST_ITEMS = 1000;
const MAX_REPEAT = 1000;

// ---------- list helpers ----------
function parseDelimitedList(str, delimiter) {
    if (!str || str.trim() === '') return [];
    const parts = delimiter === '' ? [str] : str.split(delimiter);
    return parts.map(s => s.trim()).filter(s => s !== '');
}
const parseList = (s) => parseDelimitedList(s ?? '', ',');
const formatList = (items) => items.join(', ');
const toNumbers = (items) => items.map(Number).filter(n => !Number.isNaN(n) && Number.isFinite(n));

function resolveIndex(raw, length) {
    if (Number.isNaN(raw)) return -1;
    return raw < 0 ? length + raw : raw;
}

function fmtNum(n) {
    if (!Number.isFinite(n)) return '0';
    return String(parseFloat(n.toFixed(6)));
}

// ---------- safe arithmetic (original recursive-descent, no eval) ----------
export function safeCalc(expr) {
    const s = String(expr ?? '').replace(/\s+/g, '');
    if (!s) return 0;
    let pos = 0, depth = 0;
    const guard = (fn) => {
        if (++depth > 100) throw new Error('calc too deep');
        try { return fn(); } finally { depth--; }
    };
    const primary = () => guard(() => {
        if (s[pos] === '(') {
            pos++;
            const v = expr_();
            if (s[pos] === ')') pos++;
            return v;
        }
        const start = pos;
        while (pos < s.length && /[0-9.]/.test(s[pos])) pos++;
        const n = parseFloat(s.slice(start, pos));
        return Number.isNaN(n) ? 0 : n;
    });
    const unary = () => guard(() => {
        if (s[pos] === '-') { pos++; return -unary(); }
        if (s[pos] === '+') { pos++; return unary(); }
        return primary();
    });
    const term = () => guard(() => {
        let left = unary();
        while (pos < s.length) {
            const c = s[pos];
            if (c === '*') { pos++; left *= unary(); }
            else if (c === '/') { pos++; const r = unary(); left = r !== 0 ? left / r : 0; }
            else if (c === '%') { pos++; const r = unary(); left = r !== 0 ? left % r : 0; }
            else break;
        }
        return left;
    });
    const expr_ = () => guard(() => {
        let left = term();
        while (pos < s.length) {
            if (s[pos] === '+') { pos++; left += term(); }
            else if (s[pos] === '-') { pos++; left -= term(); }
            else break;
        }
        return left;
    });
    try { return expr_(); } catch { return 0; }
}

// ---------- loop variable bindings ----------
const LOOP_SUFFIXES = ['', '_index', '_number', '_count', '_first', '_last'];

function withLoopVars(ctx, varName, items, perItem) {
    const keys = LOOP_SUFFIXES.map(sfx => varName + sfx);
    const saved = new Map(keys.map(k => [k, ctx.vars.has(k) ? ctx.vars.get(k) : undefined]));
    const results = [];
    try {
        for (let i = 0; i < items.length; i++) {
            ctx.vars.set(varName, items[i]);
            ctx.vars.set(varName + '_index', String(i));
            ctx.vars.set(varName + '_number', String(i + 1));
            ctx.vars.set(varName + '_count', String(items.length));
            ctx.vars.set(varName + '_first', i === 0 ? 'true' : '');
            ctx.vars.set(varName + '_last', i === items.length - 1 ? 'true' : '');
            results.push(perItem(items[i], i));
        }
    } finally {
        for (const [k, prev] of saved) {
            if (prev === undefined) ctx.vars.del(k);
            else ctx.vars.set(k, prev);
        }
    }
    return results;
}

function iterArgs(ctx) {
    const list = ctx.resolve(ctx.rawArgs[0] ?? '').trim();
    const varName = ctx.resolve(ctx.rawArgs[1] ?? '').trim() || 'item';
    const delimiter = ctx.rawArgs[2] !== undefined ? ctx.resolve(ctx.rawArgs[2]) : ',';
    let items = parseDelimitedList(list, delimiter);
    if (items.length > MAX_LIST_ITEMS) items = items.slice(0, MAX_LIST_ITEMS);
    return { items, varName };
}

/** Scoped body evaluated as an {{if}}-style condition per item. */
function bodyTruthy(ctx) {
    return ctx.evalCondition(ctx.resolve(ctx.body).trim());
}

const bool = (v) => (v ? 'true' : '');

// ---------- the library ----------
// def: { fn, aliases?, lazy? (receive raw args), scoped? ('optional'|'required') }
export const MACRO_LIB = {
    // ===== logic =====
    switch: {
        lazy: true, scoped: 'optional',
        fn(ctx) {
            const value = ctx.resolve(ctx.rawArgs[0] ?? '').trim();
            if (ctx.isScoped && ctx.body) {
                // body holds {{lv:case::v}}…{{lv:/case}} blocks and optional {{lv:default}}…{{lv:/default}}
                let dflt = null;
                for (const blk of ctx.scopedChildren(ctx.body, ['case', 'default'])) {
                    if (blk.head === 'case') {
                        for (const arg of blk.args) {
                            if (ctx.resolve(arg).trim() === value) return ctx.resolve(blk.body);
                        }
                    } else {
                        dflt = blk.body;
                    }
                }
                return dflt !== null ? ctx.resolve(dflt) : '';
            }
            for (let i = 1; i + 1 < ctx.rawArgs.length; i += 2) {
                if (ctx.resolve(ctx.rawArgs[i]).trim() === value) return ctx.resolve(ctx.rawArgs[i + 1]);
            }
            const remaining = ctx.rawArgs.length - 1;
            if (remaining > 0 && remaining % 2 === 1) return ctx.resolve(ctx.rawArgs[ctx.rawArgs.length - 1]);
            return '';
        },
    },
    case: { lazy: true, scoped: 'optional', fn: () => '' },
    default: {
        aliases: ['fallback', 'coalesce'], lazy: true, scoped: 'optional',
        fn(ctx) {
            if (ctx.isScoped && ctx.rawArgs.length === 0) return ctx.resolve(ctx.body);
            const value = ctx.resolve(ctx.rawArgs[0] ?? '');
            if (ctx.isTruthy(value)) return value;
            return ctx.resolve(ctx.rawArgs[1] ?? '');
        },
    },
    and: {
        lazy: true,
        fn(ctx) {
            if (!ctx.rawArgs.length) return '';
            for (const a of ctx.rawArgs) if (!ctx.isTruthy(ctx.resolve(a))) return '';
            return 'true';
        },
    },
    or: {
        lazy: true,
        fn(ctx) {
            if (!ctx.rawArgs.length) return '';
            for (const a of ctx.rawArgs) if (ctx.isTruthy(ctx.resolve(a))) return 'true';
            return '';
        },
    },
    not: { fn: (ctx) => bool(!ctx.isTruthy(ctx.args[0] ?? '')) },
    empty: { aliases: ['isEmpty'], fn: (ctx) => bool((ctx.args[0] ?? '') === '') },
    blank: { aliases: ['isBlank'], fn: (ctx) => bool((ctx.args[0] ?? '').trim() === '') },
    number: {
        aliases: ['isNumber', 'numeric'],
        fn: (ctx) => {
            const v = (ctx.args[0] ?? '').trim();
            return bool(v !== '' && Number.isFinite(Number(v)));
        },
    },
    integer: { aliases: ['isInteger', 'int'], fn: (ctx) => bool(/^[-+]?\d+$/.test((ctx.args[0] ?? '').trim())) },
    matches: {
        fn: (ctx) => {
            try { return bool(new RegExp(ctx.args[1] ?? '', ctx.args[2] ?? '').test(ctx.args[0] ?? '')); }
            catch { return ''; }
        },
    },
    startswith: { aliases: ['starts_with'], fn: (ctx) => bool((ctx.args[0] ?? '').startsWith(ctx.args[1] ?? '')) },
    endswith: { aliases: ['ends_with'], fn: (ctx) => bool((ctx.args[0] ?? '').endsWith(ctx.args[1] ?? '')) },
    eq: {
        fn: (ctx) => {
            const a = (ctx.args[0] ?? '').trim(), b = (ctx.args[1] ?? '').trim();
            const na = parseFloat(a), nb = parseFloat(b);
            if (!Number.isNaN(na) && !Number.isNaN(nb)) return bool(na === nb);
            return bool(a === b);
        },
    },
    ne: {
        fn: (ctx) => {
            const a = (ctx.args[0] ?? '').trim(), b = (ctx.args[1] ?? '').trim();
            const na = parseFloat(a), nb = parseFloat(b);
            if (!Number.isNaN(na) && !Number.isNaN(nb)) return bool(na !== nb);
            return bool(a !== b);
        },
    },
    gt: { fn: (ctx) => cmp(ctx, (a, b) => a > b) },
    lt: { fn: (ctx) => cmp(ctx, (a, b) => a < b) },
    gte: { fn: (ctx) => cmp(ctx, (a, b) => a >= b) },
    lte: { fn: (ctx) => cmp(ctx, (a, b) => a <= b) },

    // ===== math =====
    calc: { aliases: ['math', 'evaluate'], fn: (ctx) => fmtNum(safeCalc(ctx.args[0] ?? '')) },
    min: {
        fn: (ctx) => {
            const nums = ctx.args.map(parseFloat).filter(n => !Number.isNaN(n));
            return nums.length ? fmtNum(Math.min(...nums)) : '0';
        },
    },
    max: {
        fn: (ctx) => {
            const nums = ctx.args.map(parseFloat).filter(n => !Number.isNaN(n));
            return nums.length ? fmtNum(Math.max(...nums)) : '0';
        },
    },
    clamp: {
        fn: (ctx) => {
            const v = parseFloat(ctx.args[0]) || 0, lo = parseFloat(ctx.args[1]) || 0, hi = parseFloat(ctx.args[2]) || 0;
            return fmtNum(Math.min(Math.max(v, lo), hi));
        },
    },
    abs: { fn: (ctx) => fmtNum(Math.abs(parseFloat(ctx.args[0]) || 0)) },
    floor: { fn: (ctx) => String(Math.floor(parseFloat(ctx.args[0]) || 0)) },
    ceil: { fn: (ctx) => String(Math.ceil(parseFloat(ctx.args[0]) || 0)) },
    mod: {
        fn: (ctx) => {
            const a = parseFloat(ctx.args[0]) || 0, b = parseFloat(ctx.args[1]) || 0;
            return b !== 0 ? fmtNum(a % b) : '0';
        },
    },
    round: {
        fn: (ctx) => {
            const v = parseFloat(ctx.args[0]) || 0;
            const dec = parseInt(ctx.args[1], 10) || 0;
            const f = Math.pow(10, dec);
            return fmtNum(Math.round(v * f) / f);
        },
    },

    // ===== strings =====
    len: { aliases: ['length'], scoped: 'optional', fn: (ctx) => String((ctx.isScoped ? ctx.resolve(ctx.body) : ctx.args[0] ?? '').length) },
    upper: { aliases: ['uppercase', 'toUpper'], scoped: 'optional', fn: (ctx) => (ctx.isScoped ? ctx.resolve(ctx.body) : ctx.args[0] ?? '').toUpperCase() },
    lower: { aliases: ['lowercase', 'toLower'], scoped: 'optional', fn: (ctx) => (ctx.isScoped ? ctx.resolve(ctx.body) : ctx.args[0] ?? '').toLowerCase() },
    capitalize: {
        aliases: ['titlecase'], scoped: 'optional',
        fn: (ctx) => {
            const t = ctx.isScoped ? ctx.resolve(ctx.body) : (ctx.args[0] ?? '');
            return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
        },
    },
    replace: {
        scoped: 'optional',
        fn: (ctx) => {
            const find = ctx.args[0] ?? '', repl = ctx.args[1] ?? '';
            const text = ctx.isScoped ? ctx.resolve(ctx.body) : (ctx.args[2] ?? '');
            return find ? text.replaceAll(find, repl) : text;
        },
    },
    substr: {
        aliases: ['substring'],
        fn: (ctx) => {
            const text = ctx.args[0] ?? '';
            const start = parseInt(ctx.args[1], 10) || 0;
            const end = ctx.args[2] !== undefined && ctx.args[2] !== '' ? parseInt(ctx.args[2], 10) : undefined;
            return text.substring(start, end);
        },
    },
    split: {
        fn: (ctx) => {
            const parts = (ctx.args[0] ?? '').split(ctx.args[1] ?? ',');
            const i = parseInt(ctx.args[2], 10) || 0;
            return parts[i < 0 ? parts.length + i : i]?.trim() ?? '';
        },
    },
    join: {
        fn: (ctx) => {
            const sep = ctx.args[0] ?? ', ';
            return ctx.args.slice(1).map(a => a.trim()).filter(a => a !== '').join(sep);
        },
    },
    repeat: {
        scoped: 'optional',
        fn: (ctx) => {
            const count = Math.min(Math.max(parseInt(ctx.args[0], 10) || 0, 0), MAX_REPEAT);
            const text = ctx.isScoped ? ctx.resolve(ctx.body) : (ctx.args[1] ?? '');
            return text.repeat(count);
        },
    },
    wrap: {
        scoped: 'optional',
        fn: (ctx) => {
            const text = ctx.isScoped ? ctx.resolve(ctx.body) : (ctx.args[2] ?? '');
            if (!text) return '';
            return (ctx.args[0] ?? '') + text + (ctx.args[1] ?? '');
        },
    },
    regex: {
        scoped: 'optional',
        fn: (ctx) => {
            const pattern = ctx.args[0] ?? '', repl = ctx.args[1] ?? '';
            const text = ctx.isScoped ? ctx.resolve(ctx.body) : (ctx.args[2] ?? '');
            const flags = (ctx.isScoped ? ctx.args[2] : ctx.args[3]) ?? 'g';
            if (!pattern) return text;
            try { return text.replace(new RegExp(pattern, flags), repl); }
            catch { return text; }
        },
    },
    tokencount: { aliases: ['token_count', 'tokens'], scoped: 'optional', fn: (ctx) => String(Math.ceil((ctx.isScoped ? ctx.resolve(ctx.body) : ctx.args[0] ?? '').length / 4)) },
    truncate: {
        scoped: 'optional',
        fn: (ctx) => {
            const text = ctx.isScoped ? ctx.resolve(ctx.body) : (ctx.args[0] ?? '');
            const maxTokens = parseInt(ctx.isScoped ? ctx.args[0] : ctx.args[1], 10) || 100;
            const maxChars = maxTokens * 4;
            if (text.length <= maxChars) return text;
            const cut = text.substring(0, maxChars);
            const lastSpace = cut.lastIndexOf(' ');
            return (lastSpace > maxChars * 0.8 ? cut.substring(0, lastSpace) : cut) + '...';
        },
    },
    reverse: { fn: (ctx) => [...(ctx.args[0] ?? '')].reverse().join('') },

    // ===== lists =====
    range: {
        fn: (ctx) => {
            const single = ctx.args.length <= 1;
            const start = single ? 1 : parseInt(ctx.args[0], 10);
            const end = single ? parseInt(ctx.args[0], 10) : parseInt(ctx.args[1], 10);
            if (Number.isNaN(start) || Number.isNaN(end)) return '';
            let step = ctx.args[2] !== undefined ? parseInt(ctx.args[2], 10) : NaN;
            if (Number.isNaN(step) || step === 0) step = single || end >= start ? 1 : -1;
            const out = [];
            if (step > 0) for (let v = start; v <= end && out.length < MAX_LIST_ITEMS; v += step) out.push(v);
            else for (let v = start; v >= end && out.length < MAX_LIST_ITEMS; v += step) out.push(v);
            return out.join(', ');
        },
    },
    count: { aliases: ['listLength', 'list_count'], fn: (ctx) => String(parseList(ctx.args[0]).length) },
    includes: { aliases: ['contains', 'inList'], fn: (ctx) => bool(parseList(ctx.args[0]).includes((ctx.args[1] ?? '').trim())) },
    nth: {
        aliases: ['at'],
        fn: (ctx) => {
            const items = parseList(ctx.args[0]);
            return items[resolveIndex(parseInt(ctx.args[1], 10), items.length)] ?? '';
        },
    },
    first: { fn: (ctx) => parseList(ctx.args[0])[0] ?? '' },
    last: { fn: (ctx) => { const it = parseList(ctx.args[0]); return it[it.length - 1] ?? ''; } },
    slice: {
        fn: (ctx) => {
            const items = parseList(ctx.args[0]);
            const start = parseInt(ctx.args[1], 10);
            const s = Number.isNaN(start) ? 0 : start;
            const hasEnd = ctx.args[2] !== undefined && ctx.args[2] !== '';
            const end = hasEnd ? parseInt(ctx.args[2], 10) : NaN;
            return formatList(hasEnd && !Number.isNaN(end) ? items.slice(s, end) : items.slice(s));
        },
    },
    take: {
        fn: (ctx) => {
            const items = parseList(ctx.args[0]);
            const n = parseInt(ctx.args[1], 10) || 0;
            return formatList(n >= 0 ? items.slice(0, n) : items.slice(n));
        },
    },
    sort: {
        fn: (ctx) => {
            const items = parseList(ctx.args[0]);
            const dir = (ctx.args[1] ?? '').trim().toLowerCase();
            const numeric = items.length > 0 && items.every(x => x.trim() !== '' && !Number.isNaN(Number(x)));
            const sorted = [...items].sort(numeric ? (a, b) => Number(a) - Number(b) : (a, b) => a.localeCompare(b));
            if (dir === 'desc' || dir === 'descending' || dir === 'reverse') sorted.reverse();
            return formatList(sorted);
        },
    },
    unique: { aliases: ['dedupe', 'distinct'], fn: (ctx) => formatList([...new Set(parseList(ctx.args[0]))]) },
    reverselist: { aliases: ['reverse_list'], fn: (ctx) => formatList(parseList(ctx.args[0]).reverse()) },
    shuffle: {
        fn: (ctx) => {
            const items = parseList(ctx.args[0]);
            for (let i = items.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [items[i], items[j]] = [items[j], items[i]];
            }
            return formatList(items);
        },
    },
    sum: { fn: (ctx) => fmtNum(toNumbers(parseList(ctx.args[0])).reduce((a, b) => a + b, 0)) },
    avg: {
        aliases: ['mean', 'average'],
        fn: (ctx) => {
            const nums = toNumbers(parseList(ctx.args[0]));
            return nums.length ? fmtNum(nums.reduce((a, b) => a + b, 0) / nums.length) : '';
        },
    },
    listmax: { aliases: ['list_max'], fn: (ctx) => { const n = toNumbers(parseList(ctx.args[0])); return n.length ? fmtNum(Math.max(...n)) : ''; } },
    listmin: { aliases: ['list_min'], fn: (ctx) => { const n = toNumbers(parseList(ctx.args[0])); return n.length ? fmtNum(Math.min(...n)) : ''; } },

    // ===== formatting =====
    bullets: {
        scoped: 'optional',
        fn: (ctx) => {
            const items = ctx.isScoped
                ? ctx.resolve(ctx.body).split('\n').map(l => l.trim()).filter(Boolean)
                : ctx.args.filter(a => a.trim() !== '');
            return items.map(i => `- ${i}`).join('\n');
        },
    },
    numbered: {
        aliases: ['ol', 'enumerate'], scoped: 'optional',
        fn: (ctx) => {
            const items = ctx.isScoped
                ? ctx.resolve(ctx.body).split('\n').map(l => l.trim()).filter(Boolean)
                : ctx.args.filter(a => a.trim() !== '');
            return items.map((it, i) => `${i + 1}. ${it}`).join('\n');
        },
    },

    // ===== entropy (Lumiverse arg semantics differ from ST natives) =====
    random: {
        fn: (ctx) => {
            if (!ctx.args.length) return String(Math.round(Math.random()));
            const numeric = ctx.args.length <= 2 && ctx.args.every(a => a.trim() !== '' && !Number.isNaN(Number(a)));
            if (numeric) {
                const min = parseInt(ctx.args[0], 10) || 0;
                const max = parseInt(ctx.args[1], 10) || 1;
                if (max < min) return String(min);
                return String(Math.floor(Math.random() * (max - min + 1)) + min);
            }
            return ctx.args[Math.floor(Math.random() * ctx.args.length)];
        },
    },
    pick: { fn: (ctx) => ctx.args.length ? ctx.args[Math.floor(Math.random() * ctx.args.length)] : '' },
    dice: {
        fn: (ctx) => {
            const m = (ctx.args[0] || '1d6').match(/^(\d+)d(\d+)$/i);
            if (!m) return '0';
            const count = Math.min(parseInt(m[1], 10), 100), sides = parseInt(m[2], 10);
            if (sides < 1 || count < 1) return '0';
            let total = 0;
            for (let i = 0; i < count; i++) total += Math.floor(Math.random() * sides) + 1;
            return String(total);
        },
    },

    // ===== iteration (scoped) =====
    foreach: {
        aliases: ['each', 'for_each'], lazy: true, scoped: 'required',
        fn(ctx) {
            const { items, varName } = iterArgs(ctx);
            if (!items.length) return '';
            return withLoopVars(ctx, varName, items, () => ctx.resolve(ctx.body)).join('');
        },
    },
    map: {
        aliases: ['collect'], lazy: true, scoped: 'required',
        fn(ctx) {
            const { items, varName } = iterArgs(ctx);
            if (!items.length) return '';
            const outSep = ctx.rawArgs[3] !== undefined ? ctx.resolve(ctx.rawArgs[3]) : ', ';
            return withLoopVars(ctx, varName, items, () => ctx.resolve(ctx.body).trim()).join(outSep);
        },
    },
    filter: {
        lazy: true, scoped: 'required',
        fn(ctx) {
            const { items, varName } = iterArgs(ctx);
            if (!items.length) return '';
            const kept = [];
            withLoopVars(ctx, varName, items, (item) => { if (bodyTruthy(ctx)) kept.push(item); });
            return formatList(kept);
        },
    },
    some: {
        lazy: true, scoped: 'required',
        fn(ctx) {
            const { items, varName } = iterArgs(ctx);
            let hit = false;
            withLoopVars(ctx, varName, items, () => { if (!hit && bodyTruthy(ctx)) hit = true; });
            return bool(hit);
        },
    },
    every: {
        lazy: true, scoped: 'required',
        fn(ctx) {
            const { items, varName } = iterArgs(ctx);
            if (!items.length) return '';
            let all = true;
            withLoopVars(ctx, varName, items, () => { if (all && !bodyTruthy(ctx)) all = false; });
            return bool(all);
        },
    },
    let: {
        aliases: ['withVar', 'scope'], lazy: true, scoped: 'required',
        fn(ctx) {
            // {{let::name::value::name2::value2}}body{{/let}}
            const bindings = [];
            for (let i = 0; i + 1 < ctx.rawArgs.length; i += 2) {
                bindings.push([ctx.resolve(ctx.rawArgs[i]).trim(), ctx.resolve(ctx.rawArgs[i + 1])]);
            }
            const saved = new Map(bindings.map(([k]) => [k, ctx.vars.has(k) ? ctx.vars.get(k) : undefined]));
            try {
                for (const [k, v] of bindings) ctx.vars.set(k, v);
                return ctx.resolve(ctx.body);
            } finally {
                for (const [k, prev] of saved) {
                    if (prev === undefined) ctx.vars.del(k);
                    else ctx.vars.set(k, prev);
                }
            }
        },
    },

    // ===== prompt-vars =====
    // {{var::name}} handled in the evaluator core (var scopes); the extended
    // {{var::name::ison::keys}} multiselect query lands here via 'varison'.
    hasvar_preset: { fn: () => '' }, // placeholder — see evaluator (hasVar maps to var scopes)
    vardefault: {
        aliases: ['promptVarDefault', 'presetVarDefault'],
        fn: (ctx) => {
            const key = (ctx.args[0] ?? '').trim();
            const d = ctx.sliderDefaults?.[key];
            return d !== undefined ? String(d) : '';
        },
    },
};
delete MACRO_LIB.hasvar_preset;

function cmp(ctx, op) {
    const a = parseFloat(ctx.args[0]), b = parseFloat(ctx.args[1]);
    return bool(!Number.isNaN(a) && !Number.isNaN(b) && op(a, b));
}

/** name (lowercased) → def, aliases flattened */
export const LIB_INDEX = (() => {
    const index = new Map();
    for (const [name, def] of Object.entries(MACRO_LIB)) {
        index.set(name.toLowerCase(), def);
        for (const a of def.aliases || []) index.set(a.toLowerCase(), def);
    }
    return index;
})();

/** All library heads (incl. aliases), for the importer's OWNED set. */
export const LIB_HEADS = new Set(LIB_INDEX.keys());
