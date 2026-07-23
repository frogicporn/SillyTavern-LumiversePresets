/**
 * Pure UI-builder tests: no DOM, no SillyTavern. Run: node test/ui-tests.mjs
 */
import { esc, varRowHtml, varsBlockHtml, importReportHtml, packHtml, hubRowHtml } from '../src/ui-html.js';

let passed = 0, failed = 0;
function check(name, actual, expected) {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passed++; }
    else { failed++; console.error(`FAIL ${name}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`); }
}
function checkHas(name, html, needles) {
    for (const n of needles) check(`${name} contains ${n}`, html.includes(n), true);
}
function checkNot(name, html, needles) {
    for (const n of needles) check(`${name} lacks ${n}`, html.includes(n), false);
}

// ---------- esc ----------
check('esc escapes &<>"', esc('a&b<c>d"e'), 'a&amp;b&lt;c&gt;d&quot;e');
check('esc nullish', esc(null), '');

// ---------- varRowHtml ----------
{
    const html = varRowHtml({ name: 'Volleys', label: 'Volleys', type: 'slider', min: 0, max: 10, step: 1 }, 5);
    checkHas('slider row', html, ['class="lvp_var"', 'data-key="Volleys"', 'data-type="slider"',
        'class="lvp_slider"', 'class="lvp_num text_pole"', 'value="5"']);
    checkNot('slider row', html, ['lvp_var_inferred', 'lvp_dice_btn']);
}
{
    const html = varRowHtml({ name: 'Mood', label: 'Mood', type: null, inferred: true }, 'calm');
    checkHas('inferred text row', html, ['lvp_var_inferred', 'fa-circle-question', 'lvp_dice_btn',
        'class="lvp_text text_pole"', 'value="calm"']);
    checkNot('inferred text row', html, ['lvp_dice_on', 'lvp_dice_formula']);
}
{
    const html = varRowHtml({ name: 'Luck', label: 'Luck', type: null, inferred: true }, 7, '1d20');
    checkHas('dice-on row', html, ['lvp_var_dice', 'lvp_dice_on', 'lvp_dice_formula', 'value="1d20"']);
    checkNot('dice-on row', html, ['lvp_slider', 'lvp_text']);
}
{
    const html = varRowHtml({ name: 'Lang', label: 'Lang', type: 'select', options: [
        { value: 'en', label: 'English' }, { value: 'fr', label: 'French' }] }, 'fr');
    checkHas('select row', html, ['class="lvp_select text_pole"', '<option value="fr" selected>French</option>',
        '<option value="en" >English</option>']);
}
{
    const html = varRowHtml({ name: 'On', label: 'On', type: 'switch' }, 1);
    checkHas('switch row', html, ['class="lvp_switch" checked']);
}
check('string def tolerated', varRowHtml('x', 'v').includes('data-key="x"'), true);

// ---------- varsBlockHtml ----------
{
    const html = varsBlockHtml([{ name: 'a', label: 'a', type: null }], { a: 'txt' }, undefined);
    checkHas('vars block', html, ['<details open>', '1 variable</summary>', 'class="lvp_vars"', 'data-key="a"']);
}

// ---------- importReportHtml ----------
{
    const html = importReportHtml('My "Preset"', 3, 2, 4, { stubbed: ['a'], unknown: [] }, ['x']);
    checkHas('import report', html, ['My &quot;Preset&quot;', '3 prompt blocks', '2 regex scripts', '4 variables',
        '<code>a</code>', '<em>none</em>', '<code>x</code>']);
}

// ---------- packHtml ----------
{
    const pack = {
        name: 'P', author: 'A',
        lumias: [{ name: 'L1', behavior: 'b', personality: '' }],
        looms: [{ name: 'U1', category: 'utils' }],
    };
    const selection = { def: 'P/L1', behaviors: [], personalities: [], styles: [], utils: ['P/U1'], retrofits: [] };
    const html = packHtml(pack, selection, { 'Narrative Style': 'styles', 'Loom Utilities': 'utils', 'Retrofits': 'retrofits' });
    checkHas('pack section', html, ['class="lvp_pack"', 'lvp_pack_del" data-pack="P"',
        'data-kind="def" data-key="P/L1" data-multi="0" checked',
        'data-kind="behaviors" data-key="P/L1" data-multi="1" ',
        'Loom Utilities:', 'data-kind="utils" data-key="P/U1" data-multi="1" checked']);
    checkNot('pack section', html, ['Personalities:</div><label', 'Narrative Style:', 'Retrofits:']);
}

// ---------- hubRowHtml ----------
{
    const entry = { packName: 'Hub Pack', packAuthor: 'Auth', slug: 'hub-pack', coverUrl: 'https://x/y.png',
        lumiaCount: 2, narrativeStyleCount: 1, loomUtilityCount: 0, loomRetrofitCount: 0 };
    const not = hubRowHtml(entry, false);
    checkHas('hub row (not installed)', not, ['class="lvp_hub_row"', 'src="https://x/y.png"',
        '2 lumias, 1 loom items', 'data-slug="hub-pack"', 'title="Install pack"', 'fa-download']);
    const have = hubRowHtml(entry, true);
    checkHas('hub row (installed)', have, ['title="Update installed pack"', 'fa-rotate']);
    check('hub row empty counts', hubRowHtml({ packName: 'E', slug: 'e' }, false).includes('· empty'), true);
}

console.log(`ui-tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
