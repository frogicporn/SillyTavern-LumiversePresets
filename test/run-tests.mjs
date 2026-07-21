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
    const { stPreset, report, variables } = convertPreset(json);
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
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
