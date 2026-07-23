/**
 * Stateless macro library: logic, math, strings, lists, iteration, formatting,
 * randomness, and preset-variable helpers.
 *
 * This is an independent, original implementation of a macro language
 * compatible with Lumiverse presets. It contains no code from the Lumiverse
 * project. Macro names, aliases, argument conventions, and observable behavior
 * match the language that presets are written in — that compatibility surface
 * is the point of this extension — but every implementation here is our own.
 *
 * Contract notes:
 * - Every handler returns a string.
 * - Predicates return "true" when true and "" when false, so they compose
 *   with {{if}} conditions.
 * - A "list" is a comma-separated string; items are trimmed, blanks dropped.
 *
 * The handler context is built HERE by makeCtx (below) from the evaluator's
 * raw capabilities, so this file owns the interface handlers consume.
 */

/**
 * Build the handler context from the evaluator's raw capabilities (`caps`):
 *   rawArgs        — unresolved argument strings (already ::-split)
 *   resolve(s)     — evaluate macros in a string
 *   truthy(s)      — condition truthiness (Lumiverse falsy set + comparisons)
 *   cond(s)        — full {{if}}-style condition evaluation
 *   bodyRaw        — unresolved {{/name}} scoped-body text, null when absent
 *   vars           — ephemeral variable scope: get/set/has/del
 *   sliderDefaults — creator-declared preset variable defaults
 *   blocks(names)  — top-level scoped child blocks in bodyRaw (for switch)
 *
 * Resulting ctx (what handlers see):
 *   arg(i)        — i-th argument, macro-resolved ('' when absent)
 *   argInt(i, d)  — i-th argument as integer with fallback
 *   argNum(i)     — i-th argument as float (NaN when absent/invalid)
 *   all()         — every resolved argument, as an array
 *   count         — number of arguments supplied
 *   raw(i)        — i-th argument UNRESOLVED (for lazy/short-circuit macros)
 *   rawCount      — number of raw arguments
 *   hasBody       — true when the macro has a {{/name}} scoped body
 *   bodyRaw       — the unresolved body text ('' when none)
 *   body()        — the resolved body text
 *   resolve/truthy/cond/vars/sliderDefaults/blocks — as in caps
 */
export function makeCtx(caps) {
    const { rawArgs } = caps;
    let resolvedCache = null;
    const resolvedAll = () => (resolvedCache ??= rawArgs.map(s => caps.resolve(s)));
    return {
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
        resolve: (s) => caps.resolve(s ?? ''),
        hasBody: caps.bodyRaw !== null,
        bodyRaw: caps.bodyRaw ?? '',
        body: () => caps.resolve(caps.bodyRaw ?? ''),
        truthy: (s) => caps.truthy(String(s ?? '').trim()),
        cond: (s) => caps.cond(String(s ?? '')),
        vars: caps.vars,
        sliderDefaults: caps.sliderDefaults,
        blocks: caps.blocks,
    };
}

const LIST_CAP = 1000;
const REPEAT_CAP = 1000;

const yes = (v) => (v ? 'true' : '');

// ---------- list plumbing ----------

function splitList(str, delim = ',') {
    const src = String(str ?? '');
    if (!src.trim()) return [];
    const chunks = delim === '' ? [src] : src.split(delim);
    return chunks.flatMap((piece) => {
        const t = piece.trim();
        return t ? [t] : [];
    });
}

const joinList = (items) => items.join(', ');

function numericItems(list) {
    const out = [];
    for (const item of list) {
        const n = Number(item);
        if (Number.isFinite(n)) out.push(n);
    }
    return out;
}

function pickIndex(items, rawIdx) {
    const i = parseInt(rawIdx, 10);
    if (Number.isNaN(i)) return undefined;
    return items[i < 0 ? items.length + i : i];
}

/** Render a number without float noise or trailing zeros. */
function numOut(n) {
    if (!Number.isFinite(n)) return '0';
    return String(Number(n.toFixed(6)));
}

// ---------- arithmetic expression evaluation (tokenize + precedence climb) ----------

const CALC_OPS = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2 };

function calcTokens(expr) {
    const out = [];
    const src = String(expr ?? '');
    let i = 0;
    while (i < src.length) {
        const ch = src[i];
        if (/\s/.test(ch)) { i++; continue; }
        if (/[0-9.]/.test(ch)) {
            let j = i;
            while (j < src.length && /[0-9.]/.test(src[j])) j++;
            out.push({ t: 'num', v: parseFloat(src.slice(i, j)) || 0 });
            i = j;
            continue;
        }
        if (ch === '(' || ch === ')' || ch in CALC_OPS) { out.push({ t: ch }); i++; continue; }
        i++; // ignore junk characters
    }
    return out;
}

export function safeCalc(expr) {
    const tokens = calcTokens(expr);
    if (!tokens.length) return 0;
    let pos = 0;
    let steps = 0;

    function atom() {
        if (++steps > 10000) throw new Error('calc runaway');
        const tk = tokens[pos];
        if (!tk) return 0;
        if (tk.t === '-') { pos++; return -atom(); }
        if (tk.t === '+') { pos++; return atom(); }
        if (tk.t === '(') {
            pos++;
            const inner = climb(0);
            if (tokens[pos]?.t === ')') pos++;
            return inner;
        }
        if (tk.t === 'num') { pos++; return tk.v; }
        pos++;
        return 0;
    }

    function climb(minPrec) {
        if (++steps > 10000) throw new Error('calc runaway');
        let acc = atom();
        while (true) {
            const op = tokens[pos]?.t;
            const prec = CALC_OPS[op];
            if (prec === undefined || prec < minPrec) return acc;
            pos++;
            const rhs = climb(prec + 1);
            if (op === '+') acc += rhs;
            else if (op === '-') acc -= rhs;
            else if (op === '*') acc *= rhs;
            else if (op === '/') acc = rhs === 0 ? 0 : acc / rhs;
            else acc = rhs === 0 ? 0 : acc % rhs;
        }
    }

    try { return climb(0); } catch { return 0; }
}

// ---------- iteration plumbing ----------

const LOOP_FIELDS = (base) => ({
    [base]: null, // filled per item
    [`${base}_index`]: null,
    [`${base}_number`]: null,
    [`${base}_count`]: null,
    [`${base}_first`]: null,
    [`${base}_last`]: null,
});

/**
 * Run `visit` once per item with loop variables bound in the ephemeral scope,
 * then restore whatever those names held before (deleting ones that were new).
 */
function loopScope(ctx, varName, items, visit) {
    const names = Object.keys(LOOP_FIELDS(varName));
    const before = names.map((k) => ({ k, had: ctx.vars.has(k), prev: ctx.vars.get(k) }));
    const collected = [];
    try {
        items.forEach((item, i) => {
            ctx.vars.set(varName, item);
            ctx.vars.set(`${varName}_index`, String(i));
            ctx.vars.set(`${varName}_number`, String(i + 1));
            ctx.vars.set(`${varName}_count`, String(items.length));
            ctx.vars.set(`${varName}_first`, yes(i === 0));
            ctx.vars.set(`${varName}_last`, yes(i === items.length - 1));
            collected.push(visit(item, i));
        });
    } finally {
        for (const { k, had, prev } of before) {
            if (had) ctx.vars.set(k, prev);
            else ctx.vars.del(k);
        }
    }
    return collected;
}

/** Shared ::list::var::delimiter signature of the iteration macros. */
function loopSetup(ctx) {
    const items = splitList(
        ctx.resolve(ctx.raw(0)).trim(),
        ctx.rawCount > 2 ? ctx.resolve(ctx.raw(2)) : ',',
    ).slice(0, LIST_CAP);
    const varName = ctx.resolve(ctx.raw(1)).trim() || 'item';
    return { items, varName };
}

const bodyPasses = (ctx) => ctx.cond(ctx.body().trim());

// ---------- comparison helper ----------

function numCompare(ctx, test) {
    const a = ctx.argNum(0);
    const b = ctx.argNum(1);
    if (Number.isNaN(a) || Number.isNaN(b)) return '';
    return yes(test(a, b));
}

function looseEquals(ctx) {
    const a = ctx.arg(0).trim();
    const b = ctx.arg(1).trim();
    const an = parseFloat(a);
    const bn = parseFloat(b);
    if (!Number.isNaN(an) && !Number.isNaN(bn)) return an === bn;
    return a === b;
}

// ---------- the library ----------
// def: { fn(ctx), aliases?, lazy?, scoped? ('optional' | 'required') }

export const MACRO_LIB = {
    // ===== logic =====
    switch: {
        lazy: true,
        scoped: 'optional',
        fn(ctx) {
            const subject = ctx.resolve(ctx.raw(0)).trim();
            if (ctx.hasBody && ctx.bodyRaw) {
                let fallbackBody = null;
                for (const child of ctx.blocks(['case', 'default'])) {
                    if (child.head === 'default') { fallbackBody = child.body; continue; }
                    const matched = child.args.some((a) => ctx.resolve(a).trim() === subject);
                    if (matched) return ctx.resolve(child.body);
                }
                return fallbackBody === null ? '' : ctx.resolve(fallbackBody);
            }
            // inline: pairs of case/result after the subject, odd leftover = default
            let i = 1;
            while (i + 1 < ctx.rawCount) {
                if (ctx.resolve(ctx.raw(i)).trim() === subject) return ctx.resolve(ctx.raw(i + 1));
                i += 2;
            }
            const tail = ctx.rawCount - 1;
            return tail > 0 && tail % 2 === 1 ? ctx.resolve(ctx.raw(ctx.rawCount - 1)) : '';
        },
    },
    case: { lazy: true, scoped: 'optional', fn: () => '' },
    default: {
        aliases: ['fallback', 'coalesce'],
        lazy: true,
        scoped: 'optional',
        fn(ctx) {
            if (ctx.hasBody && ctx.rawCount === 0) return ctx.body();
            const primary = ctx.resolve(ctx.raw(0));
            return ctx.truthy(primary) ? primary : ctx.resolve(ctx.raw(1));
        },
    },
    and: {
        lazy: true,
        fn(ctx) {
            if (ctx.rawCount === 0) return '';
            for (let i = 0; i < ctx.rawCount; i++) {
                if (!ctx.truthy(ctx.resolve(ctx.raw(i)))) return '';
            }
            return 'true';
        },
    },
    or: {
        lazy: true,
        fn(ctx) {
            for (let i = 0; i < ctx.rawCount; i++) {
                if (ctx.truthy(ctx.resolve(ctx.raw(i)))) return 'true';
            }
            return '';
        },
    },
    not: { fn: (ctx) => yes(!ctx.truthy(ctx.arg(0))) },
    empty: { aliases: ['isEmpty'], fn: (ctx) => yes(ctx.arg(0) === '') },
    blank: { aliases: ['isBlank'], fn: (ctx) => yes(!ctx.arg(0).trim()) },
    number: {
        aliases: ['isNumber', 'numeric'],
        fn(ctx) {
            const t = ctx.arg(0).trim();
            return yes(t !== '' && Number.isFinite(Number(t)));
        },
    },
    integer: { aliases: ['isInteger', 'int'], fn: (ctx) => yes(/^[-+]?\d+$/.test(ctx.arg(0).trim())) },
    matches: {
        fn(ctx) {
            try {
                const re = new RegExp(ctx.arg(1), ctx.arg(2));
                return yes(re.test(ctx.arg(0)));
            } catch { return ''; }
        },
    },
    startswith: { aliases: ['starts_with'], fn: (ctx) => yes(ctx.arg(0).startsWith(ctx.arg(1))) },
    endswith: { aliases: ['ends_with'], fn: (ctx) => yes(ctx.arg(0).endsWith(ctx.arg(1))) },
    eq: { fn: (ctx) => yes(looseEquals(ctx)) },
    ne: { fn: (ctx) => yes(!looseEquals(ctx)) },
    gt: { fn: (ctx) => numCompare(ctx, (a, b) => a > b) },
    lt: { fn: (ctx) => numCompare(ctx, (a, b) => a < b) },
    gte: { fn: (ctx) => numCompare(ctx, (a, b) => a >= b) },
    lte: { fn: (ctx) => numCompare(ctx, (a, b) => a <= b) },

    // ===== math =====
    calc: { aliases: ['math', 'evaluate'], fn: (ctx) => numOut(safeCalc(ctx.arg(0))) },
    min: {
        fn(ctx) {
            const nums = numericItems(ctx.all());
            return nums.length ? numOut(Math.min(...nums)) : '0';
        },
    },
    max: {
        fn(ctx) {
            const nums = numericItems(ctx.all());
            return nums.length ? numOut(Math.max(...nums)) : '0';
        },
    },
    clamp: {
        fn(ctx) {
            const lo = ctx.argNum(1) || 0;
            const hi = ctx.argNum(2) || 0;
            const v = ctx.argNum(0) || 0;
            return numOut(v < lo ? lo : v > hi ? hi : v);
        },
    },
    abs: { fn: (ctx) => numOut(Math.abs(ctx.argNum(0) || 0)) },
    floor: { fn: (ctx) => String(Math.floor(ctx.argNum(0) || 0)) },
    ceil: { fn: (ctx) => String(Math.ceil(ctx.argNum(0) || 0)) },
    mod: {
        fn(ctx) {
            const divisor = ctx.argNum(1) || 0;
            return divisor ? numOut((ctx.argNum(0) || 0) % divisor) : '0';
        },
    },
    round: {
        fn(ctx) {
            const places = ctx.argInt(1, 0);
            const scale = 10 ** places;
            return numOut(Math.round((ctx.argNum(0) || 0) * scale) / scale);
        },
    },

    // ===== strings =====
    len: { aliases: ['length'], scoped: 'optional', fn: (ctx) => String((ctx.hasBody ? ctx.body() : ctx.arg(0)).length) },
    upper: { aliases: ['uppercase', 'toUpper'], scoped: 'optional', fn: (ctx) => (ctx.hasBody ? ctx.body() : ctx.arg(0)).toUpperCase() },
    lower: { aliases: ['lowercase', 'toLower'], scoped: 'optional', fn: (ctx) => (ctx.hasBody ? ctx.body() : ctx.arg(0)).toLowerCase() },
    capitalize: {
        aliases: ['titlecase'],
        scoped: 'optional',
        fn(ctx) {
            const t = ctx.hasBody ? ctx.body() : ctx.arg(0);
            return t ? t[0].toUpperCase() + t.slice(1) : '';
        },
    },
    replace: {
        scoped: 'optional',
        fn(ctx) {
            const needle = ctx.arg(0);
            const subject = ctx.hasBody ? ctx.body() : ctx.arg(2);
            return needle ? subject.split(needle).join(ctx.arg(1)) : subject;
        },
    },
    substr: {
        aliases: ['substring'],
        fn(ctx) {
            const from = ctx.argInt(1, 0);
            const toRaw = ctx.arg(2);
            return toRaw === ''
                ? ctx.arg(0).substring(from)
                : ctx.arg(0).substring(from, parseInt(toRaw, 10));
        },
    },
    split: {
        fn(ctx) {
            const segments = ctx.arg(0).split(ctx.arg(1) || ',');
            const want = ctx.argInt(2, 0);
            const hit = segments[want < 0 ? segments.length + want : want];
            return (hit ?? '').trim();
        },
    },
    join: {
        fn(ctx) {
            const pieces = [];
            for (let i = 1; i < ctx.count; i++) {
                const t = ctx.arg(i).trim();
                if (t) pieces.push(t);
            }
            return pieces.join(ctx.count > 0 ? ctx.arg(0) : ', ');
        },
    },
    repeat: {
        scoped: 'optional',
        fn(ctx) {
            const times = Math.min(Math.max(ctx.argInt(0, 0), 0), REPEAT_CAP);
            return (ctx.hasBody ? ctx.body() : ctx.arg(1)).repeat(times);
        },
    },
    wrap: {
        scoped: 'optional',
        fn(ctx) {
            const inner = ctx.hasBody ? ctx.body() : ctx.arg(2);
            return inner ? `${ctx.arg(0)}${inner}${ctx.arg(1)}` : '';
        },
    },
    regex: {
        scoped: 'optional',
        fn(ctx) {
            const subject = ctx.hasBody ? ctx.body() : ctx.arg(2);
            const pattern = ctx.arg(0);
            if (!pattern) return subject;
            const flagArg = ctx.hasBody ? ctx.arg(2) : ctx.arg(3);
            try {
                return subject.replace(new RegExp(pattern, flagArg || 'g'), ctx.arg(1));
            } catch { return subject; }
        },
    },
    tokencount: {
        aliases: ['token_count', 'tokens'],
        scoped: 'optional',
        fn: (ctx) => String(Math.ceil((ctx.hasBody ? ctx.body() : ctx.arg(0)).length / 4)),
    },
    truncate: {
        scoped: 'optional',
        fn(ctx) {
            const subject = ctx.hasBody ? ctx.body() : ctx.arg(0);
            const budget = (ctx.hasBody ? ctx.argInt(0, 100) : ctx.argInt(1, 100)) * 4;
            if (subject.length <= budget) return subject;
            const head = subject.slice(0, budget);
            const breakAt = head.lastIndexOf(' ');
            return (breakAt > budget * 0.8 ? head.slice(0, breakAt) : head) + '...';
        },
    },
    reverse: { fn: (ctx) => Array.from(ctx.arg(0)).reverse().join('') },

    // ===== lists =====
    range: {
        fn(ctx) {
            const oneArg = ctx.count <= 1;
            const from = oneArg ? 1 : ctx.argNum(0);
            const to = oneArg ? ctx.argNum(0) : ctx.argNum(1);
            if (Number.isNaN(from) || Number.isNaN(to)) return '';
            let by = parseInt(ctx.arg(2), 10);
            if (!by || Number.isNaN(by)) by = oneArg || to >= from ? 1 : -1;
            const seq = [];
            if (by > 0) {
                for (let v = Math.trunc(from); v <= to && seq.length < LIST_CAP; v += by) seq.push(v);
            } else {
                for (let v = Math.trunc(from); v >= to && seq.length < LIST_CAP; v += by) seq.push(v);
            }
            return seq.join(', ');
        },
    },
    count: { aliases: ['listLength', 'list_count'], fn: (ctx) => String(splitList(ctx.arg(0)).length) },
    includes: {
        aliases: ['contains', 'inList'],
        fn: (ctx) => yes(splitList(ctx.arg(0)).includes(ctx.arg(1).trim())),
    },
    nth: { aliases: ['at'], fn: (ctx) => pickIndex(splitList(ctx.arg(0)), ctx.arg(1)) ?? '' },
    first: { fn: (ctx) => splitList(ctx.arg(0))[0] ?? '' },
    last: { fn: (ctx) => splitList(ctx.arg(0)).at(-1) ?? '' },
    slice: {
        fn(ctx) {
            const items = splitList(ctx.arg(0));
            const from = ctx.argInt(1, 0);
            const toRaw = ctx.arg(2);
            const to = toRaw === '' ? NaN : parseInt(toRaw, 10);
            return joinList(Number.isNaN(to) ? items.slice(from) : items.slice(from, to));
        },
    },
    take: {
        fn(ctx) {
            const items = splitList(ctx.arg(0));
            const howMany = ctx.argInt(1, 0);
            return joinList(howMany < 0 ? items.slice(howMany) : items.slice(0, howMany));
        },
    },
    sort: {
        fn(ctx) {
            const items = splitList(ctx.arg(0));
            const everyNumeric = items.length > 0 && items.every((x) => x !== '' && !Number.isNaN(Number(x)));
            const ordered = [...items];
            if (everyNumeric) ordered.sort((a, b) => a - b);
            else ordered.sort((a, b) => a.localeCompare(b));
            if (/^(desc|descending|reverse)$/.test(ctx.arg(1).trim().toLowerCase())) ordered.reverse();
            return joinList(ordered);
        },
    },
    unique: { aliases: ['dedupe', 'distinct'], fn: (ctx) => joinList([...new Set(splitList(ctx.arg(0)))]) },
    reverselist: { aliases: ['reverse_list'], fn: (ctx) => joinList(splitList(ctx.arg(0)).reverse()) },
    shuffle: {
        fn(ctx) {
            const deck = splitList(ctx.arg(0));
            for (let i = 0; i < deck.length - 1; i++) {
                const swap = i + Math.floor(Math.random() * (deck.length - i));
                const held = deck[i];
                deck[i] = deck[swap];
                deck[swap] = held;
            }
            return joinList(deck);
        },
    },
    sum: {
        fn(ctx) {
            let total = 0;
            for (const n of numericItems(splitList(ctx.arg(0)))) total += n;
            return numOut(total);
        },
    },
    avg: {
        aliases: ['mean', 'average'],
        fn(ctx) {
            const nums = numericItems(splitList(ctx.arg(0)));
            if (!nums.length) return '';
            let total = 0;
            for (const n of nums) total += n;
            return numOut(total / nums.length);
        },
    },
    listmax: {
        aliases: ['list_max'],
        fn(ctx) {
            const nums = numericItems(splitList(ctx.arg(0)));
            return nums.length ? numOut(Math.max(...nums)) : '';
        },
    },
    listmin: {
        aliases: ['list_min'],
        fn(ctx) {
            const nums = numericItems(splitList(ctx.arg(0)));
            return nums.length ? numOut(Math.min(...nums)) : '';
        },
    },

    // ===== formatting =====
    bullets: {
        scoped: 'optional',
        fn: (ctx) => listItems(ctx).map((line) => `- ${line}`).join('\n'),
    },
    numbered: {
        aliases: ['ol', 'enumerate'],
        scoped: 'optional',
        fn: (ctx) => listItems(ctx).map((line, i) => `${i + 1}. ${line}`).join('\n'),
    },

    // ===== randomness (compatible argument conventions, not ST's) =====
    random: {
        fn(ctx) {
            if (ctx.count === 0) return String(Math.round(Math.random()));
            const wantsRange = ctx.count <= 2 && ctx.all().every((a) => a.trim() !== '' && !Number.isNaN(Number(a)));
            if (!wantsRange) {
                const options = ctx.all();
                return options[randBelow(options.length)];
            }
            const lo = ctx.argInt(0, 0);
            const hi = ctx.argInt(1, 1);
            return String(hi < lo ? lo : lo + randBelow(hi - lo + 1));
        },
    },
    pick: {
        fn(ctx) {
            const options = ctx.all();
            return options.length ? options[randBelow(options.length)] : '';
        },
    },
    dice: { fn: (ctx) => rollFormula(ctx.arg(0) || '1d6') ?? '0' },

    // ===== iteration (scoped) =====
    foreach: {
        aliases: ['each', 'for_each'],
        lazy: true,
        scoped: 'required',
        fn(ctx) {
            const { items, varName } = loopSetup(ctx);
            return loopScope(ctx, varName, items, () => ctx.body()).join('');
        },
    },
    map: {
        aliases: ['collect'],
        lazy: true,
        scoped: 'required',
        fn(ctx) {
            const { items, varName } = loopSetup(ctx);
            if (!items.length) return '';
            const glue = ctx.rawCount > 3 ? ctx.resolve(ctx.raw(3)) : ', ';
            return loopScope(ctx, varName, items, () => ctx.body().trim()).join(glue);
        },
    },
    filter: {
        lazy: true,
        scoped: 'required',
        fn(ctx) {
            const { items, varName } = loopSetup(ctx);
            const survivors = [];
            loopScope(ctx, varName, items, (item) => {
                if (bodyPasses(ctx)) survivors.push(item);
            });
            return joinList(survivors);
        },
    },
    some: {
        lazy: true,
        scoped: 'required',
        fn(ctx) {
            const { items, varName } = loopSetup(ctx);
            const results = loopScope(ctx, varName, items, () => bodyPasses(ctx));
            return yes(results.includes(true));
        },
    },
    every: {
        lazy: true,
        scoped: 'required',
        fn(ctx) {
            const { items, varName } = loopSetup(ctx);
            if (!items.length) return '';
            const results = loopScope(ctx, varName, items, () => bodyPasses(ctx));
            return yes(!results.includes(false));
        },
    },
    let: {
        aliases: ['withVar', 'scope'],
        lazy: true,
        scoped: 'required',
        fn(ctx) {
            const names = [];
            const restore = [];
            for (let i = 0; i + 1 < ctx.rawCount; i += 2) {
                const key = ctx.resolve(ctx.raw(i)).trim();
                names.push([key, ctx.resolve(ctx.raw(i + 1))]);
                restore.push({ key, had: ctx.vars.has(key), prev: ctx.vars.get(key) });
            }
            try {
                for (const [key, value] of names) ctx.vars.set(key, value);
                return ctx.body();
            } finally {
                for (const { key, had, prev } of restore) {
                    if (had) ctx.vars.set(key, prev);
                    else ctx.vars.del(key);
                }
            }
        },
    },

    // ===== preset variables =====
    vardefault: {
        aliases: ['promptVarDefault', 'presetVarDefault'],
        fn(ctx) {
            const key = ctx.arg(0).trim();
            const stored = ctx.sliderDefaults?.[key];
            return stored === undefined ? '' : String(stored);
        },
    },
};

function listItems(ctx) {
    if (ctx.hasBody) {
        return ctx.body().split('\n').flatMap((l) => {
            const t = l.trim();
            return t ? [t] : [];
        });
    }
    return ctx.all().filter((a) => a.trim() !== '');
}

const randBelow = (n) => Math.floor(Math.random() * n);

/** Roll NdS dice notation. Returns the total as a string, or null when the spec is invalid. */
export function rollFormula(spec) {
    const m = /^\s*(\d+)d(\d+)\s*$/i.exec(String(spec ?? ''));
    if (!m) return null;
    const rolls = Math.min(parseInt(m[1], 10), 100);
    const faces = parseInt(m[2], 10);
    if (rolls < 1 || faces < 1) return null;
    let total = 0;
    for (let r = 0; r < rolls; r++) total += 1 + randBelow(faces);
    return String(total);
}

/** lowercased name (aliases included) → definition */
export const LIB_INDEX = new Map();
for (const [name, def] of Object.entries(MACRO_LIB)) {
    LIB_INDEX.set(name.toLowerCase(), def);
    for (const alias of def.aliases ?? []) LIB_INDEX.set(alias.toLowerCase(), def);
}

/** Every library head, for the importer's owned-macro set. */
export const LIB_HEADS = new Set(LIB_INDEX.keys());
