/**
 * Standalone test harness: semantic unit tests + full-corpus regression
 * against the two real presets. Run: node test/run-tests.mjs [presetDir]
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createEvaluator } from '../src/evaluator.js';
import { convertPreset, convertRegexScripts, rewriteContent, makeReport } from '../src/importer.js';

let passed = 0, failed = 0;
function check(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; }
    else { failed++; console.error(`FAIL ${name}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`); }
}

function makeAdapter(over = {}) {
    const chatVars = new Map(), globalVars = new Map();
    return {
        chatVars, globalVars,
        getChatVar: n => chatVars.get(n) ?? '',
        setChatVar: (n, v) => chatVars.set(n, String(v)),
        getGlobalVar: n => globalVars.get(n) ?? '',
        setGlobalVar: (n, v) => globalVars.set(n, String(v)),
        getSliders: () => ({}),
        lumia: () => null,
        report: () => {},
        ...over,
    };
}

// ---------- semantic tests ----------
{
    const ev = createEvaluator(makeAdapter());
    const s = ev.newState();
    check('plain text untouched', ev.evalText('hello {{char}} world', s), 'hello {{char}} world');
    check('comment removed', ev.evalText('a{{lv://note}}b', s), 'ab');
    check('setvar/getvar', ev.evalText('{{lv:setvar::x::7}}v={{lv:getvar::x}}', s), 'v=7');
    check('var:: form', ev.evalText('{{lv:var::x}}', s), '7');
    check('shorthand read', ev.evalText('{{lv:.x}}', s), '7');
    check('incvar', ev.evalText('{{lv:incvar::x}}{{lv:.x}}', s), '8');
}
{
    const ev = createEvaluator(makeAdapter({ getSliders: () => ({ Volleys: 5, Language: 'English' }) }));
    const s = ev.newState();
    check('slider seeds vars', ev.evalText('{{lv:.Volleys}}/{{lv:getvar::Language}}', s), '5/English');
    check('if truthy slider', ev.evalText('{{lv:if .Language}}yes{{lv:/if}}', s), 'yes');
    check('if comparison num', ev.evalText('{{lv:if .Volleys > 3}}big{{lv:else}}small{{lv:/if}}', s), 'big');
    check('if comparison false', ev.evalText('{{lv:if .Volleys > 9}}big{{lv:else}}small{{lv:/if}}', s), 'small');
    check('if string eq ci', ev.evalText('{{lv:if .Language == english}}match{{lv:/if}}', s), 'match');
    check('elseif chain', ev.evalText('{{lv:if .Volleys == 1}}a{{lv:elseif .Volleys == 5}}b{{lv:else}}c{{lv:/if}}', s), 'b');
    check('unless', ev.evalText('{{lv:unless .Missing}}shown{{lv:/unless}}', s), 'shown');
    check('negation', ev.evalText('{{lv:if !.Missing}}shown{{lv:/if}}', s), 'shown');
    check('falsy off', ev.evalText('{{lv:setvar::f::off}}{{lv:if .f}}a{{lv:else}}b{{lv:/if}}', s), 'b');
    check('falsy no', ev.evalText('{{lv:setvar::f::No}}{{lv:if .f}}a{{lv:else}}b{{lv:/if}}', s), 'b');
    check('inline if', ev.evalText('{{lv:if .Volleys::yes::no}}', s), 'yes');
    check('nested if', ev.evalText('{{lv:if .Volleys}}{{lv:if .Missing}}x{{lv:else}}y{{lv:/if}}{{lv:/if}}', s), 'y');
    check('nested macro condition', ev.evalText('{{lv:setvar::Colored::On}}{{lv:#if {{lv:getvar::Colored}}}}C{{lv:/if}}', s), 'C');
}
{
    // dead branches must not execute side effects
    const ev = createEvaluator(makeAdapter());
    const s = ev.newState();
    ev.evalText('{{lv:if .nope}}{{lv:setvar::dead::1}}{{lv:/if}}', s);
    check('dead-branch setvar suppressed', s.vars.has('dead'), false);
    const out = ev.evalText('{{lv:if .nope}}A{{lv:setvar::dead::1}}{{lv:else}}B{{lv:/if}}{{lv:.dead}}', s);
    check('else branch chosen, dead var empty', out, 'B');
}
{
    // chat + global scopes
    const ad = makeAdapter();
    const ev = createEvaluator(ad);
    const s = ev.newState();
    ev.evalText('{{lv:setchatvar::turns::3}}{{lv:addchatvar::turns::2}}{{lv:setglobalvar::g::hi}}', s);
    check('chatvar persisted', ad.chatVars.get('turns'), '5');
    check('globalvar persisted', ad.globalVars.get('g'), 'hi');
    check('@ shorthand', ev.evalText('{{lv:@turns}}', s), '5');
    check('$ shorthand', ev.evalText('{{lv:$g}}', s), 'hi');
    check('incchatvar', (ev.evalText('{{lv:incchatvar::turns}}', s), ad.chatVars.get('turns')), '6');
}
{
    // stubs and lumia delegation
    let reports = [];
    const ev = createEvaluator(makeAdapter({
        report: (k, h) => reports.push(`${k}:${h}`),
        lumia: (head) => head === 'lumiaquirks' ? 'QUIRKS' : null,
    }));
    const s = ev.newState();
    check('stub empty', ev.evalText('[{{lv:memorySalience}}]', s), '[]');
    check('stub reported', reports.includes('stub:memorysalience'), true);
    check('lumia delegated', ev.evalText('{{lv:lumiaQuirks}}', s), 'QUIRKS');
    check('lumia unknown → empty', ev.evalText('{{lv:loomSummary}}', s), '');
    check('reasoning prefix default', ev.evalText('{{lv:reasoningPrefix::raw}}', s), '<think>');
}
{
    // sb_turns bootstrap pattern from KittyLotus: {{if::{{not::{{haschatvar::x}}}}}}...{{/if}}
    const ad = makeAdapter();
    const ev = createEvaluator(ad);
    const s = ev.newState();
    const src = '{{lv:if {{lv:not::{{lv:haschatvar::sb_turns}}}}}}{{lv:setchatvar::sb_turns::0}}{{lv:/if}}';
    ev.evalText(src, s);
    check('bootstrap sets chatvar first run', ad.chatVars.get('sb_turns'), '0');
    ad.chatVars.set('sb_turns', '4');
    ev.evalText(src, s);
    check('bootstrap skips when var exists', ad.chatVars.get('sb_turns'), '4');
    check('isGroupChat false default', ev.evalText('{{lv:if {{lv:isGroupChat}}}}g{{lv:else}}s{{lv:/if}}', s), 's');
}
{
    // rewriter
    const r = makeReport();
    check('rewrite if', rewriteContent('{{if .X > 2}}a{{else}}b{{/if}}', r),
        '{{lv:if .X > 2}}a{{lv:else}}b{{lv:/if}}');
    check('rewrite setvar nested', rewriteContent('{{setvar::a::{{loomSovHand}}}}', r),
        '{{lv:setvar::a::{{lv:loomSovHand}}}}');
    check('rewrite native case', rewriteContent('{{USER}} and {{Char}}', r), '{{user}} and {{char}}');
    check('rewrite roll colons', rewriteContent('{{roll::1d20}}', r), '{{roll:1d20}}');
    check('rewrite roll single', rewriteContent('{{roll:1d50}}', r), '{{roll:1d50}}');
    check('unknown passthrough', rewriteContent('{{spotify_now_playing}}', r), '{{spotify_now_playing}}');
    check('comment prefixed', rewriteContent('{{// hi}}', r), '{{lv:// hi}}');
    check('shorthand prefixed', rewriteContent('{{.Volleys}}', r), '{{lv:.Volleys}}');
    check('hash-if with nested', rewriteContent('{{#if {{getvar::X}}}}y{{/if}}', r),
        '{{lv:#if {{lv:getvar::X}}}}y{{lv:/if}}');
    check('idempotent', rewriteContent('{{lv:.Volleys}}', r), '{{lv:.Volleys}}');
}
{
    // message-array evaluation: ordering + empty removal
    const ev = createEvaluator(makeAdapter({ getSliders: () => ({ Mode: 'fast' }) }));
    const chat = [
        { role: 'system', content: '{{lv:setvar::seen::yes}}' },
        { role: 'system', content: 'mode={{lv:.Mode}} seen={{lv:.seen}}' },
        { role: 'user', content: 'hi' },
    ];
    ev.evaluateMessages(chat);
    check('empty message removed', chat.length, 2);
    check('cross-message state', chat[0].content, 'mode=fast seen=yes');
}

// ---------- append-role relocation (Lumiverse applyAppendGroup semantics) ----------
{
    const ev = createEvaluator(makeAdapter());
    const mk = () => ([
        { role: 'system', content: 'rules' },
        { role: 'assistant', content: '{{lv:blk}}identity block' },   // preset block — not a target
        { role: 'user', content: 'hello there' },                      // history
        { role: 'assistant', content: 'char reply one' },              // history
        { role: 'user', content: 'and again' },                        // history
        { role: 'assistant', content: 'char reply two' },              // history (depth 0 target)
        { role: 'assistant', content: '{{lv:append::assistant::0}}<rolls>check</rolls>' },
        { role: 'assistant', content: '{{lv:append::assistant::0}} extra' },
        { role: 'user', content: '{{lv:append::user::1}}[nudge]' },
    ]);
    const chat = mk();
    ev.evaluateMessages(chat);
    check('append messages removed', chat.filter(m => m.content.includes('lv:append')).length, 0);
    check('assistant appends merged into last reply', chat.find(m => m.content.startsWith('char reply two'))?.content,
        'char reply two\n<rolls>check</rolls> extra');
    check('user append depth 1 hits older user msg', chat.find(m => m.content.startsWith('hello'))?.content,
        'hello there\n[nudge]');
    check('blk block not used as target and tag stripped', chat[1].content, 'identity block');
    check('appends merged, not trailing', chat[chat.length - 1].content.startsWith('char reply two'), true);

    // fresh chat: no history of the base role → append dropped silently
    const fresh = [
        { role: 'system', content: 'rules' },
        { role: 'user', content: 'first message' },
        { role: 'assistant', content: '{{lv:append::assistant::0}}engine check' },
    ];
    ev.evaluateMessages(fresh);
    check('append dropped with no target', fresh.some(m => m.content.includes('engine check')), false);
    check('fresh chat ends on user', fresh[fresh.length - 1].role, 'user');
}

// ---------- importer emits append sentinels and blk tags ----------
{
    const { convertPreset } = await import('../src/importer.js');
    const { stPreset } = convertPreset({
        type: 'lumiverse_preset',
        preset: {
            name: 'T',
            blocks: [
                { id: 'a', name: 'sys', role: 'system', position: 'pre_history', depth: 0, content: 'x', enabled: true, marker: null },
                { id: 'b', name: 'identity', role: 'assistant', position: 'pre_history', depth: 0, content: 'i am', enabled: true, marker: null },
                { id: 'c', name: 'rolls', role: 'assistant_append', position: 'pre_history', depth: 0, content: 'check', enabled: true, marker: null },
                { id: 'd', name: 'nudge', role: 'user_append', position: 'pre_history', depth: 2, content: 'go', enabled: true, marker: null },
            ],
        },
    });
    const byId = Object.fromEntries(stPreset.prompts.map(p => [p.identifier, p]));
    check('system block untagged', byId.a.content, 'x');
    check('assistant block tagged', byId.b.content, '{{lv:blk}}i am');
    check('assistant_append sentinel', byId.c.content, '{{lv:append::assistant::0}}check');
    check('user_append sentinel with depth', byId.d.content, '{{lv:append::user::2}}go');
    check('append role mapped to base', byId.c.role, 'assistant');
}

// ---------- sentinel make/match round-trip ----------
{
    const { makeAppend, BLK_SENTINEL, APPEND_RE, BLK_RE } = await import('../src/evaluator.js');
    const m = APPEND_RE.exec(makeAppend('assistant', 3));
    check('makeAppend matches APPEND_RE', [m?.[1], m?.[2]], ['assistant', '3']);
    check('BLK_SENTINEL matches BLK_RE', BLK_RE.test(BLK_SENTINEL), true);
}

// ---------- makeCtx builds handler interface from raw caps ----------
{
    const { makeCtx } = await import('../src/macro-lib.js');
    const ctx = makeCtx({
        rawArgs: ['a', ' 5 '],
        resolve: (s) => s.toUpperCase(),
        truthy: (s) => s === 'X',
        cond: (s) => s === 'yes',
        bodyRaw: null,
        vars: null, sliderDefaults: {}, blocks: () => [],
    });
    check('makeCtx resolves args', ctx.arg(0), 'A');
    check('makeCtx raw arg unresolved', ctx.raw(0), 'a');
    check('makeCtx argInt', ctx.argInt(1), 5);
    check('makeCtx counts', [ctx.count, ctx.rawCount], [2, 2]);
    check('makeCtx null body means no body', [ctx.hasBody, ctx.bodyRaw, ctx.body()], [false, '', '']);
    check('makeCtx truthy trims', ctx.truthy(' X '), true);
    check('makeCtx empty-string body counts as body', makeCtx({ rawArgs: [], resolve: (s) => s, bodyRaw: '' }).hasBody, true);
}

// ---------- stateless macro library ----------
{
    const ev = createEvaluator(makeAdapter({ getSliders: () => ({ mood: 'dark', level: 7 }) }));
    const s = ev.newState();
    const t = (src) => ev.evalText(src, s);

    // logic
    check('and true', t('{{lv:and::true::1::yes}}'), 'true');
    check('and false', t('{{lv:and::true::0}}'), '');
    check('and lazy dead arg', (t('{{lv:and::0::{{lv:setvar::poison::1}}x}}'), s.vars.has('poison')), false);
    check('or', t('{{lv:or::0::off::x}}'), 'true');
    check('not', t('{{lv:not::off}}'), 'true');
    // note: whitespace-only args are trimmed by our head parser, so {{empty:: }}
    // reads as no-arg (a knowing divergence from Lumiverse's exact behavior)
    check('empty', t('[{{lv:empty::}}|{{lv:empty::x}}]'), '[true|]');
    check('blank', t('{{lv:blank::   }}'), 'true');
    check('isNumber alias', t('{{lv:isNumber::3.5}}'), 'true');
    check('integer', t('{{lv:int::-42}}·{{lv:integer::4.2}}'), 'true·'),
    check('matches', t('{{lv:matches::Hello::^h::i}}'), 'true');
    check('startsWith/endsWith', t('{{lv:startsWith::foobar::foo}}{{lv:endsWith::foobar::bar}}'), 'truetrue');
    check('eq numeric', t('{{lv:eq::07::7}}'), 'true');
    check('ne string', t('{{lv:ne::a::b}}'), 'true');
    check('gt/lte', t('{{lv:gt::5::3}}{{lv:lte::3::3}}'), 'truetrue');
    check('switch inline', t('{{lv:switch::b::a::1::b::2::3}}'), '2');
    check('switch inline default', t('{{lv:switch::z::a::1::b::2::fallback}}'), 'fallback');
    check('switch scoped', t('{{lv:switch::{{lv:.mood}}}}{{lv:case::light}}day{{lv:/case}}{{lv:case::dark}}night{{lv:/case}}{{lv:default}}dusk{{lv:/default}}{{lv:/switch}}'), 'night');
    check('switch scoped default', t('{{lv:switch::nope}}{{lv:case::a}}x{{lv:/case}}{{lv:default}}dusk{{lv:/default}}{{lv:/switch}}'), 'dusk');
    check('fallback alias', t('{{lv:fallback::::backup}}'), 'backup');
    check('default keeps truthy', t('{{lv:default::keep::backup}}'), 'keep');

    // math
    check('calc', t('{{lv:calc::(2+3)*4}}'), '20');
    check('calc div0', t('{{lv:calc::5/0}}'), '0');
    check('calc float noise', t('{{lv:calc::0.1+0.2}}'), '0.3');
    check('min/max', t('{{lv:min::4::9::2}}/{{lv:max::4::9::2}}'), '2/9');
    check('clamp', t('{{lv:clamp::15::0::10}}'), '10');
    check('abs/floor/ceil', t('{{lv:abs::-3}}{{lv:floor::2.9}}{{lv:ceil::2.1}}'), '323');
    check('mod', t('{{lv:mod::7::3}}'), '1');
    check('round decimals', t('{{lv:round::3.14159::2}}'), '3.14');

    // strings
    check('len', t('{{lv:len::hello}}'), '5');
    check('upper scoped', t('{{lv:upper}}mixed Case{{lv:/upper}}'), 'MIXED CASE');
    check('lower', t('{{lv:lower::ABC}}'), 'abc');
    check('capitalize', t('{{lv:capitalize::hello there}}'), 'Hello there');
    check('replace', t('{{lv:replace::o::0::foo}}'), 'f00');
    check('replace scoped', t('{{lv:replace::a::b}}banana{{lv:/replace}}'), 'bbnbnb');
    check('substr', t('{{lv:substr::abcdef::1::4}}'), 'bcd');
    check('split', t('{{lv:split::a|b|c::|::1}}'), 'b');
    check('split negative', t('{{lv:split::a,b,c::,::-1}}'), 'c');
    check('join skips blanks', t('{{lv:join:: & ::x::::y}}'), 'x & y');
    check('repeat', t('{{lv:repeat::3::ab}}'), 'ababab');
    check('wrap empty', t('{{lv:wrap::<::>::}}'), '');
    check('wrap', t('{{lv:wrap::(::)::hi}}'), '(hi)');
    check('regex', t('{{lv:regex::\\d+::N::a1b22}}'), 'aNbN');
    check('tokenCount', t('{{lv:tokens::abcdefgh}}'), '2');
    check('truncate short', t('{{lv:truncate::tiny::100}}'), 'tiny');
    check('reverse string', t('{{lv:reverse::abc}}'), 'cba');

    // lists
    check('range single', t('{{lv:range::4}}'), '1, 2, 3, 4');
    check('range desc', t('{{lv:range::3::1}}'), '3, 2, 1');
    check('range step', t('{{lv:range::0::10::5}}'), '0, 5, 10');
    check('count', t('{{lv:count::a, b,, c}}'), '3');
    check('includes', t('{{lv:contains::a, b, c::b}}'), 'true');
    check('nth negative', t('{{lv:nth::a, b, c::-1}}'), 'c');
    check('first/last', t('{{lv:first::x, y}}{{lv:last::x, y}}'), 'xy');
    check('slice', t('{{lv:slice::a, b, c, d::1::3}}'), 'b, c');
    check('take negative', t('{{lv:take::a, b, c::-2}}'), 'b, c');
    check('sort numeric', t('{{lv:sort::10, 2, 33}}'), '2, 10, 33');
    check('sort desc alpha', t('{{lv:sort::b, a, c::desc}}'), 'c, b, a');
    check('unique', t('{{lv:unique::a, b, a, c, b}}'), 'a, b, c');
    check('reverseList', t('{{lv:reverse_list::1, 2, 3}}'), '3, 2, 1');
    check('sum/avg', t('{{lv:sum::1, 2, x, 3}}/{{lv:avg::2, 4}}'), '6/3');
    check('listMax empty', t('{{lv:listMax::x, y}}'), '');

    // formatting
    check('bullets', t('{{lv:bullets::a::b}}'), '- a\n- b');
    check('numbered scoped', t('{{lv:numbered}}a\nb{{lv:/numbered}}'), '1. a\n2. b');

    // entropy — range semantics
    {
        const r = Number(t('{{lv:random::5::7}}'));
        check('random numeric range', r >= 5 && r <= 7, true);
        check('pick from list', ['a', 'b'].includes(t('{{lv:pick::a::b}}')), true);
        const d = Number(t('{{lv:dice::2d6}}'));
        check('dice 2d6 bounds', d >= 2 && d <= 12, true);
    }

    // iteration
    check('foreach basic', t('{{lv:foreach::a,b,c}}[{{lv:.item}}]{{lv:/foreach}}'), '[a][b][c]');
    check('foreach bindings', t('{{lv:foreach::x,y::v}}{{lv:.v_number}}/{{lv:.v_count}}{{lv:if .v_last}}!{{lv:/if}}{{lv:/foreach}}'), '1/22/2!');
    check('foreach custom delim', t('{{lv:foreach::a|b::it::|}}{{lv:.it}}{{lv:/foreach}}'), 'ab');
    check('loop var restored', (t('{{lv:setvar::item::orig}}{{lv:foreach::a,b}}{{lv:.item}}{{lv:/foreach}}{{lv:.item}}'),
        ev.evalText('{{lv:.item}}', s)), 'orig');
    check('map', t('{{lv:map::a,b::x}}{{lv:upper::{{lv:.x}}}}{{lv:/map}}'), 'A, B');
    check('map out delim', t('{{lv:map::a,b::x::,::-}}{{lv:.x}}{{lv:/map}}'), 'a-b');
    check('filter', t('{{lv:filter::1,5,10,2::n}}{{lv:.n}} > 3{{lv:/filter}}'), '5, 10');
    check('some', t('{{lv:some::1,9::n}}{{lv:.n}} > 5{{lv:/some}}'), 'true');
    check('every false', t('{{lv:every::1,9::n}}{{lv:.n}} > 5{{lv:/every}}'), '');
    check('every empty list', t('{{lv:every::::n}}x{{lv:/every}}'), '');
    check('nested foreach', t('{{lv:foreach::1,2::i}}{{lv:foreach::a,b::j}}{{lv:.i}}{{lv:.j}}{{lv:/foreach}}{{lv:/foreach}}'), '1a1b2a2b');
    check('let scoped', t('{{lv:let::tone::grim}}{{lv:.tone}}{{lv:/let}}|{{lv:.tone}}'), 'grim|');

    // prompt-vars extensions
    check('var reads slider', t('{{lv:var::mood}}'), 'dark');
    check('var ison all selected', t('{{lv:setvar::opts::a, b, c}}{{lv:var::opts::ison::a,b}}'), 'true');
    check('var ison missing key', t('{{lv:var::opts::ison::a,z}}'), 'false');

    // composability with conditionals
    check('lib inside if', t('{{lv:if {{lv:gt::{{lv:.level}}::5}}}}high{{lv:else}}low{{lv:/if}}'), 'high');
    check('calc inside setvar', t('{{lv:setvar::n::{{lv:calc::2*3}}}}{{lv:.n}}'), '6');
}

// ---------- importer rewrites for library heads ----------
{
    const r = makeReport();
    check('rewrite foreach + closer', rewriteContent('{{foreach::a,b}}{{.item}}{{/foreach}}', r),
        '{{lv:foreach::a,b}}{{lv:.item}}{{lv:/foreach}}');
    check('rewrite eq nested', rewriteContent('{{if {{eq::{{getvar::x}}::5}}}}y{{/if}}', r),
        '{{lv:if {{lv:eq::{{lv:getvar::x}}::5}}}}y{{lv:/if}}');
    check('random now owned', rewriteContent('{{random::1::10}}', r), '{{lv:random::1::10}}');
    check('roll stays native', rewriteContent('{{roll::1d20}}', r), '{{roll:1d20}}');
    check('calc owned', rewriteContent('{{calc::1+2}}', r), '{{lv:calc::1+2}}');
}

// ---------- dice-mode variables ----------
{
    const { rollFormula } = await import('../src/macro-lib.js');
    for (let i = 0; i < 20; i++) {
        const v = Number(rollFormula('2d6'));
        if (v < 2 || v > 12) { check('rollFormula 2d6 bounds', v, 'in [2,12]'); break; }
    }
    check('rollFormula 1d1', rollFormula('1d1'), '1');
    check('rollFormula invalid', rollFormula('banana'), null);
    check('rollFormula zero-faced', rollFormula('1d0'), null);
    check('rollFormula whitespace ok', Number(rollFormula(' 1d20 ')) >= 1, true);

    // getSliders is consulted fresh on every generation, so dice values re-roll
    let gen = 0;
    const ev = createEvaluator(makeAdapter({ getSliders: () => ({ chaosRoll: String(++gen) }) }));
    const a = ev.evalText('{{lv:.chaosRoll}}', ev.newState());
    const b = ev.evalText('{{lv:.chaosRoll}}', ev.newState());
    check('slider values re-seed per generation', [a, b], ['1', '2']);
}

// ---------- orphan (inferred) variable detection ----------
{
    const { extractInferredVariables, extractVariableGroups, extractVariables } = await import('../src/importer.js');
    const preset = {
        blocks: [
            { id: 'ooc', name: 'Lumia OOCs', content: 'Timing: Every {{getvar::lumia_ooc}} weaves.' },
            { id: 'set', name: 'Setter', content: '{{setvar::cot_effort::high}} uses {{getvar::cot_effort}}' },
            { id: 'chat', name: 'Counter', content: '{{setchatvar::sb_turns::0}} {{getchatvar::sb_turns}} {{@sb_turns}}' },
            { id: 'loop', name: 'Loop', content: '{{foreach::a,b::pet}}{{.pet}} {{.pet_index}}{{/foreach}} {{.item}}' },
            { id: 'defd', name: 'Defined', content: '{{.word_max}} {{if .word_max > 3}}x{{/if}}', variables: [{ name: 'word_max', label: 'Max', type: 'number', defaultValue: 800 }] },
            { id: 'cond', name: 'Conditional', content: '{{if .Interiority}}deep{{/if}} {{#if !.VisualsOFF}}v{{/if}}' },
            { id: 'probe', name: 'Probe', content: '{{hasvar::maybe_set}}' },
            { id: 'let', name: 'Letter', content: '{{let::tone::grim}}{{.tone}}{{/let}}' },
        ],
        promptVariables: { defd: { word_max: 800 } },
    };
    const inferred = extractInferredVariables(preset);
    const flat = [...inferred.values()].flat().sort();
    check('orphans found', flat, ['Interiority', 'VisualsOFF', 'lumia_ooc']);
    check('orphan keyed to reading block', inferred.get('ooc'), ['lumia_ooc']);
    const groups = extractVariableGroups(preset);
    const oocGroup = groups.find(g => g.id === 'ooc');
    check('orphan group under its block', oocGroup?.name, 'Lumia OOCs');
    check('orphan flagged inferred', oocGroup?.vars[0], {
        name: 'lumia_ooc', label: 'lumia_ooc', authorLabel: 'lumia_ooc', type: 'text',
        min: null, max: null, step: null,
        description: 'Referenced by this preset but never defined or set — the value you enter here fills it.',
        options: [], inferred: true,
    });
    check('defined block keeps its group', groups.find(g => g.id === 'defd')?.vars.map(v => v.name), ['word_max']);
    const vars = extractVariables(preset);
    check('orphans seeded empty, defined keep values', [vars.lumia_ooc, vars.word_max, 'cot_effort' in vars], ['', 800, false]);
}

// ---------- variable group extraction ----------
{
    const { extractVariableGroups } = await import('../src/importer.js');
    const groups = extractVariableGroups({
        blocks: [
            { id: 'b1', name: ' CoT Variables ', variables: [
                { name: 'step1token', label: 'Step 1 CoT Tokens', type: 'number', min: 50, max: 2000, step: 50, description: 'tokens for step 1' },
            ] },
            { id: 'b2', name: 'User Settings' },
            { id: 'b3', name: 'Defaults Only', variables: [{ name: 'mood', label: 'Mood', type: 'select', defaultValue: 'calm', options: [{ label: 'Calm', value: 'calm' }] }] },
        ],
        promptVariables: { b1: { step1token: 700, step2token: 150 }, b2: { Volleys: 5 } },
    });
    check('groups keep block names', groups.map(g => g.name), ['CoT Variables', 'User Settings', 'Defaults Only']);
    check('def metadata merged', groups[0].vars[0], { name: 'step1token', label: 'Step 1 CoT Tokens', authorLabel: 'Step 1 CoT Tokens', type: 'number', min: 50, max: 2000, step: 50, description: 'tokens for step 1', options: [] });
    check('missing def falls back', groups[0].vars[1].label, 'step2token');
    check('def-only block included', groups[2].vars[0].type, 'select');
    check('orphan group named Variables', extractVariableGroups({ blocks: [], promptVariables: { x: { a: 1 } } })[0].name, 'Variables');
    const enriched = extractVariableGroups({
        blocks: [
            { id: 'c', name: 'CoT', content: 'checklist:\nStep 1: Gather Wits (breathe)\nStep 2 — Physics Check\n', variables: [
                { name: 'step1token', label: 'Step 1 CoT Tokens', type: 'number' },
                { name: 'step2token', label: 'Step 2 CoT Tokens', type: 'number' },
            ] },
        ],
        promptVariables: { c: { step1token: 700, step2token: 100 } },
    });
    check('step titles harvested into labels', enriched[0].vars.map(v => v.label),
        ['Step 1 · Gather Wits', 'Step 2 · Physics Check']);
    check('author label preserved', enriched[0].vars[0].authorLabel, 'Step 1 CoT Tokens');
    const { extractVariables } = await import('../src/importer.js');
    const flat = extractVariables({ blocks: [{ id: 'b', variables: [{ name: 'x', defaultValue: 3 }, { name: 'y', defaultValue: 1 }] }], promptVariables: { b: { y: 9 } } });
    check('defaults seeded, values win', flat, { x: 3, y: 9 });
}

// ---------- lumia/loom pack system ----------
{
    const { parsePack, createLumiaProvider } = await import('../src/lumia.js');
    const native = parsePack({
        packName: 'TestPack',
        lumiaItems: [
            { lumiaName: 'Aria', lumiaDefinition: 'DEF-A', lumiaPersonality: 'PERS-A', lumiaBehavior: 'BEH-A' },
            { lumiaName: 'Marcus', lumiaDefinition: 'DEF-M', lumiaBehavior: 'BEH-M' },
        ],
        loomItems: [
            { loomName: 'Gothic', loomContent: 'STYLE-G', loomCategory: 'Narrative Style' },
            { loomName: 'Helper', loomContent: 'UTIL-H', loomCategory: 'Loom Utilities' },
        ],
    });
    check('native pack lumias', native.lumias.length, 2);
    check('lucid.cards envelope unwrapped', parsePack({ success: true, pack: { packName: 'Hub', lumiaItems: [{ lumiaName: 'A', lumiaDefinition: 'd' }] } }).lumias.length, 1);
    check('native pack looms', native.looms.map(l => l.category), ['styles', 'utils']);

    const wb = parsePack({
        entries: {
            0: { comment: 'Lumia (Aria)', content: '[lumia_img=http://x]DEF-A' },
            1: { comment: 'Behavior (Aria)', content: 'BEH-A' },
            2: { comment: 'Narrative Style (Gothic)', content: 'STYLE-G' },
            3: { comment: 'Metadata', content: '[author_name=Prolix]' },
        },
    });
    check('worldbook merge', wb.lumias[0], { name: 'Aria', def: 'DEF-A', personality: '', behavior: 'BEH-A', quirks: '' });
    check('worldbook author', wb.author, 'Prolix');

    // provider with mock ctx
    const mockCtx = { extensionSettings: {}, saveSettingsDebounced: () => {}, chat: [] };
    const provider = createLumiaProvider(mockCtx, 'lumiversePresets');
    const st = mockCtx.extensionSettings.lumiversePresets = { lumia: {
        packs: [native],
        selection: { def: 'TestPack/Aria', behaviors: ['TestPack/Aria', 'TestPack/Marcus'], personalities: ['TestPack/Aria'], styles: ['TestPack/Gothic'], utils: [], retrofits: [] },
        sovHand: { active: true, instructions: 'go left' },
        summary: 'SUM',
    } };
    check('lumiaDef', provider.resolve('lumiadef', []), 'DEF-A');
    check('lumiaDef.len', provider.resolve('lumiadef', ['len']), '1');
    check('behaviors merged', provider.resolve('lumiabehavior', []), 'BEH-A\nBEH-M');
    check('behaviors len', provider.resolve('lumiabehavior', ['len']), '2');
    check('loomStyle', provider.resolve('loomstyle', []), 'STYLE-G');
    check('loomSummary', provider.resolve('loomsummary', []), 'SUM');
    check('sovhand active', provider.resolve('loomsovhandactive', []), '**Yes.**');
    check('sovhand text', provider.resolve('loomsovhand', []).includes('go left'), true);
    check('council off empty', provider.resolve('lumiacouncilinst', []), '');
    check('unknown loom head null', provider.resolve('loomwat', []), null);

    // summary capture
    mockCtx.chat = [{ is_user: false, mes: 'story text <loom_sum>new summary</loom_sum> tail' }];
    provider.onMessageReceived(0);
    check('summary captured', st.lumia.summary, 'new summary');

    // random persistence within a generation
    provider.onNewGeneration();
    const first = provider.resolve('randomlumia', ['name']);
    check('random stable in generation', provider.resolve('randomlumia', ['name']), first);
}

// ---------- corpus regression against real presets ----------
const dir = process.argv[2] || './test/presets';
const presets = existsSync(dir)
    ? readdirSync(dir).filter(f => f.endsWith('.json')).map(f => ({ label: f.replace(/\.preset\.json$|\.json$/, ''), file: `${dir}/${f}` }))
    : [];
if (!presets.length) console.warn(`(no corpus presets in ${dir} — unit tests only)`);
for (const { label, file } of presets) {
    const json = JSON.parse(readFileSync(file, 'utf-8'));
    const { stPreset, report, variables, inferredVariables } = convertPreset(json);
    const regex = convertRegexScripts(json, label);

    const ev = createEvaluator(makeAdapter({
        getSliders: () => variables,
        lumia: () => '[lumia-content]',
    }));
    const chat = stPreset.prompts
        .filter(p => typeof p.content === 'string' && p.content)
        .map(p => ({ role: 'system', content: p.content, _name: p.name }));
    const before = chat.length;
    ev.evaluateMessages(chat);

    let leftovers = 0;
    for (const m of chat) {
        if (/\{\{\s*lv:/i.test(m.content)) {
            leftovers++;
            if (leftovers <= 3) console.error(`LEFTOVER in [${label}] "${m._name}": ${m.content.match(/\{\{\s*lv:[^}]*\}\}/i)?.[0]}`);
        }
    }
    check(`${label}: no lv: leftovers`, leftovers, 0);
    const sum = report.summary();
    console.log(`${label}: ${stPreset.prompts.length} prompts, ${before}→${chat.length} after eval, ${regex.length} regex, ${Object.keys(variables).length} sliders`);
    console.log(`  stubbed: ${sum.stubbed.join(', ') || '(none)'}`);
    console.log(`  unknown: ${sum.unknown.join(', ') || '(none)'}`);
    console.log(`  inferred vars: ${inferredVariables.join(', ') || '(none)'}`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
