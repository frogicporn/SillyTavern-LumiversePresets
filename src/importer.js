/**
 * Lumiverse .preset.json → SillyTavern chat-completion preset.
 * Pure module (node-testable): no DOM, no ST imports.
 */
import { findMacro, parseHead, splitArgs, OWNED_HEADS, STUB_HEADS, NATIVE_HEADS, LV_PREFIX, makeAppend, BLK_SENTINEL } from './evaluator.js';

const MARKER_MAP = { // lumiverse marker -> [ST identifier, isPureMarker]
    main_prompt: ['main', false],
    nsfw_prompt: ['nsfw', false],
    jailbreak: ['jailbreak', false],
    enhance_definitions: ['enhanceDefinitions', false],
    chat_history: ['chatHistory', true],
    dialogue_examples: ['dialogueExamples', true],
    char_description: ['charDescription', true],
    char_personality: ['charPersonality', true],
    scenario: ['scenario', true],
    persona_description: ['personaDescription', true],
    world_info_before: ['worldInfoBefore', true],
    world_info_after: ['worldInfoAfter', true],
};
const ROLE_MAP = { user_append: 'user', assistant_append: 'assistant' };
const CONTROL_HEADS = new Set(['if', 'elseif', 'else', 'unless']);

/**
 * Rewrite one content string: prefix owned macros with lv:, normalize native
 * heads to canonical casing, normalize {{roll::X}} → {{roll:X}}, leave
 * unknown macros verbatim. Recurses into macro arguments.
 */
export function rewriteContent(text, report) {
    if (!text || !text.includes('{{')) return text ?? '';
    let out = '';
    let pos = 0;
    while (true) {
        const m = findMacro(text, pos);
        if (!m) { out += text.slice(pos); break; }
        out += text.slice(pos, m.start);
        out += rewriteMacro(m.inner, report);
        pos = m.end;
    }
    return out;
}

function rewriteMacro(rawInner, report) {
    const h = parseHead(rawInner);
    const inner = rawInner.trim();

    if (h.lv) return `{{${inner}}}`; // already namespaced (idempotent re-import)

    // comments
    if (h.comment) return `{{${LV_PREFIX}${inner}}}`;

    // variable shorthands {{.x}} {{$x}} {{@x}}
    if (h.shorthand && !h.closing) return `{{${LV_PREFIX}${inner}}}`;

    const head = (h.head || '').toLowerCase().split('.')[0]; // base head for dotted props like lumiaDef.len

    // control flow (incl. closers {{/if}} and flagged {{#if}})
    if (CONTROL_HEADS.has(head)) {
        const rest = rewriteArgsText(restOf(rawInner, h), report);
        const flags = h.flags || '';
        const close = h.closing ? '/' : '';
        const sep = rest ? ' ' : '';
        // scoped condition uses space form; inline args keep '::'
        return `{{${LV_PREFIX}${flags}${close}${h.head}${rest.startsWith('::') ? rest : sep + rest}}}`;
    }

    // closers for owned scoped macros: {{/foreach}}, {{/upper}}, …
    if (h.closing && OWNED_HEADS.has(head)) {
        return `{{${LV_PREFIX}/${h.head}}}`;
    }

    if (OWNED_HEADS.has(head)) {
        const rest = rewriteArgsText(restOf(rawInner, h), report);
        if (STUB_HEADS.has(head)) report?.count('stubbed', h.head);
        return `{{${LV_PREFIX}${h.head}${rest ? '::' + rest : ''}}}`;
    }

    if (NATIVE_HEADS.has(head)) {
        const canonical = NATIVE_HEADS.get(head);
        let rest = restOf(rawInner, h);
        if (canonical === 'roll') {
            return `{{${canonical}${rest ? ':' + rest.trim() : ''}}}`;
        }
        rest = rewriteArgsText(rest, report);
        return `{{${canonical}${rest ? '::' + rest : ''}}}`;
    }

    report?.count('unknown', h.head || inner.slice(0, 24));
    return `{{${rawInner}}}`; // verbatim passthrough
}

/** Raw text after the head token, preserving arg separators. */
function restOf(rawInner, h) {
    const inner = rawInner.trim();
    let s = inner;
    if (h.flags) s = s.replace(/^#+/, '');
    if (h.closing) return '';
    if (h.shorthand) return '';
    const idx = s.search(/[:\s]/);
    if (idx === -1) return '';
    let rest = s.slice(idx);
    if (rest.startsWith('::')) rest = rest.slice(2);
    else if (rest.startsWith(':')) rest = rest.slice(1);
    else rest = rest.replace(/^\s+/, '');
    return rest;
}

function rewriteArgsText(text, report) {
    if (!text || !text.includes('{{')) return text ?? '';
    return rewriteContent(text, report);
}

export function makeReport() {
    const counts = { stubbed: new Map(), unknown: new Map() };
    return {
        count(kind, head) {
            const m = counts[kind];
            m.set(head, (m.get(head) || 0) + 1);
        },
        summary() {
            const fmt = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([h, c]) => `${h} ×${c}`);
            return { stubbed: fmt(counts.stubbed), unknown: fmt(counts.unknown) };
        },
    };
}

/** Parse and validate a Lumiverse preset file (schema 1 and 2). */
export function parseLumiversePreset(json) {
    if (json?.type !== 'lumiverse_preset' || !json?.preset?.blocks) {
        throw new Error('Not a Lumiverse preset file (expected type "lumiverse_preset" with preset.blocks).');
    }
    return json;
}

/**
 * Flatten variable values into {name: value}. Values come from promptVariables;
 * block-level definitions contribute defaults for variables never customized.
 */
export function extractVariables(preset) {
    const out = {};
    for (const b of preset.blocks || []) {
        for (const d of b.variables || []) {
            if (d.name && d.defaultValue !== undefined) out[d.name] = d.defaultValue;
        }
    }
    for (const group of Object.values(preset.promptVariables || {})) {
        for (const [k, v] of Object.entries(group || {})) out[k] = v;
    }
    // orphan reads seed as empty string — same resolution as before the user
    // sets them, but now visible and editable
    for (const names of extractInferredVariables(preset).values()) {
        for (const n of names) { if (!(n in out)) out[n] = ''; }
    }
    return out;
}

/**
 * Variable groups for the UI, one per owning block, with full definitions:
 * [{id, name, vars: [{name, label, type, min, max, step, description, options}]}]
 * Blocks define rich metadata in `variables` (label/type/range); promptVariables
 * only stores current values — merge both.
 */
/**
 * Best-effort step-name harvest: prompts often define numbered checklists
 * ("Step 6: Plan the Actual Content") whose token budgets are exposed as
 * variables labeled "Step 6 …". Map step number → shortest clean title.
 */
export function extractStepTitles(preset) {
    const titles = new Map();
    for (const b of preset.blocks || []) {
        const c = b.content || '';
        for (const m of c.matchAll(/step\s*(\d{1,2})\s*[:\-—]\s*([^\n{(]{3,60})/gi)) {
            const n = Number(m[1]);
            const title = m[2].replace(/[\s\-–—:.,]+$/, '').trim();
            if (title.length < 3 || /^\d+$/.test(title)) continue;
            const prev = titles.get(n);
            if (!prev || title.length < prev.length) titles.set(n, title);
        }
    }
    return titles;
}

/**
 * Orphan-variable detection: plain-scope variables a preset READS
 * ({{getvar::x}}, {{var::x}}, {{.x}}, {{if .x}}) but never defines (block
 * variable defs / promptVariables) and never writes ({{setvar}} et al.).
 * These are knobs the author expects someone to set — surface them.
 *
 * Excluded on purpose: chat-persisted (@/chatvar) and global ($/gvar) scopes
 * (runtime state, not preset knobs), loop variables bound by the iteration
 * macros, let-bound names, and {{hasvar}}-only probes (seeding those would
 * flip existence checks).
 *
 * Returns Map<blockId, string[]> keyed by the first block that reads each name.
 */
export function extractInferredVariables(preset) {
    const defined = new Set();
    const written = new Set();
    const bound = new Set(['item']); // default loop var
    for (const b of preset.blocks || []) {
        for (const d of b.variables || []) defined.add(d.name);
    }
    for (const group of Object.values(preset.promptVariables || {})) {
        for (const k of Object.keys(group || {})) defined.add(k);
    }
    const allTexts = [];
    for (const b of preset.blocks || []) {
        if (b.content) allTexts.push([b.id, b.content]);
    }
    for (const [, text] of allTexts) {
        for (const m of text.matchAll(/\{\{\s*(?:setvar|addvar|incvar|decvar)::\s*([A-Za-z_][\w-]*)/gi)) written.add(m[1]);
        for (const m of text.matchAll(/\{\{\s*(?:foreach|each|for_each|map|collect|filter|some|every)::[^:{}]*::\s*([A-Za-z_][\w-]*)/gi)) bound.add(m[1]);
        for (const m of text.matchAll(/\{\{\s*(?:let|withVar|scope)::\s*([A-Za-z_][\w-]*)/gi)) bound.add(m[1]);
    }
    const isBound = (name) => {
        const base = name.replace(/_(?:index|number|count|first|last)$/, '');
        return bound.has(name) || bound.has(base);
    };
    const orphans = new Map(); // name -> first blockId
    const READ_RES = [
        /\{\{\s*(?:getvar|var)::\s*([A-Za-z_][\w-]*)\s*(?:\}\}|::)/gi,
        /\{\{\s*\.([A-Za-z_][\w-]*)\s*\}\}/g,
        /\{\{\s*#?(?:if|elseif|unless)\s+!?\s*\.([A-Za-z_][\w-]*)/gi,
    ];
    for (const [blockId, text] of allTexts) {
        for (const re of READ_RES) {
            for (const m of text.matchAll(re)) {
                const name = m[1];
                if (defined.has(name) || written.has(name) || isBound(name)) continue;
                if (!orphans.has(name)) orphans.set(name, blockId);
            }
        }
    }
    const byBlock = new Map();
    for (const [name, blockId] of orphans) {
        if (!byBlock.has(blockId)) byBlock.set(blockId, []);
        byBlock.get(blockId).push(name);
    }
    return byBlock;
}

export function extractVariableGroups(preset) {
    const groups = [];
    const seenBlocks = new Set();
    const stepTitles = extractStepTitles(preset);
    // "Step 6 CoT Tokens" → "Step 6 · Plan the Actual Content" (original label stays in the tooltip)
    const enrich = (label) => {
        const m = /^step\s*(\d{1,2})\b/i.exec(label);
        const title = m && stepTitles.get(Number(m[1]));
        if (!title) return label;
        return label.toLowerCase().includes(title.toLowerCase()) ? label : `Step ${m[1]} · ${title}`;
    };
    const makeVar = (name, def, value) => ({
        name,
        label: enrich(def?.label || name),
        authorLabel: def?.label || name,
        type: def?.type || ((value !== '' && !Number.isNaN(Number(value))) ? 'number' : 'text'),
        min: def?.min ?? null,
        max: def?.max ?? null,
        step: def?.step ?? null,
        description: def?.description || '',
        options: (def?.options || []).map(o => ({ label: o.label ?? String(o.value), value: o.value })),
    });
    for (const [blockId, vars] of Object.entries(preset.promptVariables || {})) {
        const block = (preset.blocks || []).find(b => b.id === blockId);
        const defs = block?.variables || [];
        const names = [...new Set([...Object.keys(vars || {}), ...defs.map(d => d.name)])];
        if (!names.length) continue;
        seenBlocks.add(blockId);
        groups.push({
            id: blockId,
            name: (block?.name || 'Variables').trim(),
            vars: names.map(n => makeVar(n, defs.find(d => d.name === n), vars?.[n])),
        });
    }
    // blocks that define variables but have no stored values yet
    for (const b of preset.blocks || []) {
        if (!b.variables?.length || seenBlocks.has(b.id)) continue;
        groups.push({
            id: b.id,
            name: (b.name || 'Variables').trim(),
            vars: b.variables.map(d => makeVar(d.name, d, d.defaultValue)),
        });
    }
    // orphan variables: read but never defined or written — expose them so
    // presets with undeclared knobs are tunable instead of silently empty
    for (const [blockId, names] of extractInferredVariables(preset)) {
        const block = (preset.blocks || []).find(b => b.id === blockId);
        const vars = names.map(n => ({
            name: n,
            label: n,
            authorLabel: n,
            type: 'text',
            min: null, max: null, step: null,
            description: 'Referenced by this preset but never defined or set — the value you enter here fills it.',
            options: [],
            inferred: true,
        }));
        const existing = groups.find(g => g.id === blockId);
        if (existing) existing.vars.push(...vars);
        else groups.push({ id: blockId, name: (block?.name || 'Undeclared variables').trim(), vars });
    }
    return groups;
}

/**
 * Build the ST chat-completion preset object.
 * Returns { stPreset, report }.
 */
export function convertPreset(json, { uuid = () => crypto.randomUUID() } = {}) {
    const lumi = parseLumiversePreset(json);
    const p = lumi.preset;
    const report = makeReport();

    const prompts = [];
    const order = [];
    for (const b of p.blocks) {
        const marker = b.marker || '';
        let entry;
        if (MARKER_MAP[marker]) {
            const [ident, pure] = MARKER_MAP[marker];
            const mRole = ROLE_MAP[b.role] || b.role;
            const mTag = mRole === 'user' || mRole === 'assistant' ? BLK_SENTINEL : '';
            entry = pure
                ? { identifier: ident, name: b.name, system_prompt: true, marker: true }
                : {
                    identifier: ident, name: b.name, system_prompt: true, marker: false,
                    role: mRole,
                    content: mTag + rewriteContent(b.content || '', report),
                    injection_position: 0, injection_depth: 4, forbid_overrides: false,
                };
        } else {
            const absolute = b.position === 'in_history' || b.position === 'post_history';
            const isAppend = b.role === 'user_append' || b.role === 'assistant_append';
            const role = ROLE_MAP[b.role] || b.role;
            let content = rewriteContent(b.content || '', report);
            if (isAppend) {
                // Lumiverse merges append-role blocks INTO the depth-th chat-history
                // message of the base role (dropped when no target exists). The
                // sentinel tells the runtime to relocate this message's content.
                content = makeAppend(role, b.depth || 0) + content;
            } else if (role === 'user' || role === 'assistant') {
                // tag preset-block messages so the append relocation can tell
                // them apart from real chat history
                content = BLK_SENTINEL + content;
            }
            entry = {
                identifier: b.id || uuid(),
                name: b.name,
                system_prompt: false, marker: false,
                role,
                content,
                injection_position: absolute ? 1 : 0,
                injection_depth: b.depth || 0,
                injection_order: 100, injection_trigger: [],
                forbid_overrides: false,
            };
        }
        prompts.push(entry);
        order.push({ identifier: entry.identifier, enabled: !!b.enabled });
    }

    const pb = p.promptBehavior || {};
    const cs = p.completionSettings || {};
    const so = p.samplerOverrides || {};
    const rw = (s) => rewriteContent(s || '', report);

    const stPreset = {
        temperature: so.temperature ?? 1.0,
        frequency_penalty: so.frequencyPenalty ?? 0,
        presence_penalty: so.presencePenalty ?? 0,
        top_p: so.topP || 1,
        top_k: so.topK ?? 0,
        stream_openai: so.streaming !== false,
        names_behavior: cs.namesBehavior ?? 0,
        continue_postfix: cs.continuePostfix ?? ' ',
        continue_prefill: !!cs.continuePrefill,
        squash_system_messages: !!cs.squashSystemMessages,
        function_calling: !!cs.enableFunctionCalling,
        image_inlining: !!cs.sendInlineMedia,
        claude_use_sysprompt: cs.useSystemPrompt !== false,
        assistant_prefill: rw(cs.assistantPrefill),
        assistant_impersonation: rw(cs.assistantImpersonation),
        send_if_empty: rw(pb.sendIfEmpty),
        impersonation_prompt: rw(pb.impersonationPrompt),
        new_chat_prompt: rw(pb.newChatPrompt),
        new_group_chat_prompt: rw(pb.newGroupChatPrompt),
        group_nudge_prompt: rw(pb.groupNudge),
        continue_nudge_prompt: rw(pb.continueNudge),
        prompts,
        prompt_order: [{ character_id: 100001, order }],
    };
    if ((p.advancedSettings?.seed ?? -1) !== -1) stPreset.seed = p.advancedSettings.seed;
    if (so.maxTokens) stPreset.openai_max_tokens = so.maxTokens;
    if (so.contextSize) stPreset.openai_max_context = so.contextSize;

    return {
        stPreset, report,
        variables: extractVariables(p),
        variableGroups: extractVariableGroups(p),
        inferredVariables: [...extractInferredVariables(p).values()].flat(),
        lumiName: p.name || 'Lumiverse Preset',
    };
}

const REGEX_PLACEMENT = { user_input: 1, ai_output: 2, slash_command: 3, world_info: 5, reasoning: 6 };
const REGEX_SUBST = { none: 0, raw: 1, escaped: 2 };

/** Convert Lumiverse regex_scripts to ST regex script objects, namespaced for replace-on-reimport. */
export function convertRegexScripts(json, presetKey, { uuid = () => crypto.randomUUID() } = {}) {
    const scripts = [];
    for (const r of json.regex_scripts || []) {
        scripts.push({
            id: uuid(),
            scriptName: r.name,
            findRegex: `/${r.find_regex}/${r.flags || ''}`,
            replaceString: r.replace_string || '',
            trimStrings: r.trim_strings || [],
            placement: [...new Set((r.placement || []).map(x => REGEX_PLACEMENT[x]).filter(Boolean))].sort(),
            disabled: !!r.disabled,
            markdownOnly: (r.target || []).includes('display'),
            promptOnly: (r.target || []).includes('prompt'),
            runOnEdit: !!r.run_on_edit,
            substituteRegex: REGEX_SUBST[r.substitute_macros] ?? 0,
            minDepth: r.min_depth ?? null,
            maxDepth: r.max_depth ?? null,
            lvpPreset: presetKey, // our namespace tag for replace-on-reimport
        });
    }
    return scripts;
}
