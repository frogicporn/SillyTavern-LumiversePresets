/**
 * Lumiverse Presets for SillyTavern.
 * Import Lumiverse .preset.json files and run their macro language
 * (conditionals, sliders, var scopes, lumia/loom packs) at generation time.
 */
import { createEvaluator } from './src/evaluator.js';
import { convertPreset, convertRegexScripts } from './src/importer.js';
import { createLumiaProvider } from './src/lumia.js';
import { rollFormula } from './src/macro-lib.js';

const MODULE = 'lumiversePresets';
const ctx = SillyTavern.getContext();

function settings() {
    ctx.extensionSettings[MODULE] = ctx.extensionSettings[MODULE] || { presets: {} };
    return ctx.extensionSettings[MODULE];
}

function activePresetName() {
    return ctx.chatCompletionSettings?.preset_settings_openai;
}

function activeLumiEntry() {
    const s = settings();
    const active = activePresetName();
    if (s.presets[active]) return s.presets[active];
    // ST sanitizes preset filenames (trim, illegal chars) — match tolerantly
    const norm = (n) => String(n ?? '').trim();
    const key = Object.keys(s.presets).find(k => norm(k) === norm(active));
    return key !== undefined ? s.presets[key] : undefined;
}

const lumia = createLumiaProvider(ctx, MODULE);

const evaluator = createEvaluator({
    getChatVar: (n) => ctx.variables.local.get(n),
    setChatVar: (n, v) => ctx.variables.local.set(n, v),
    getGlobalVar: (n) => ctx.variables.global.get(n),
    setGlobalVar: (n, v) => ctx.variables.global.set(n, v),
    getSliders: () => {
        const entry = activeLumiEntry();
        if (!entry) return {};
        const out = { ...entry.variables };
        // dice-mode variables re-roll on every generation (stand-in for
        // Lumiverse dice extensions); invalid formulas fall back to the raw value
        for (const [name, formula] of Object.entries(entry.diceVars || {})) {
            const rolled = rollFormula(formula);
            if (rolled !== null) out[name] = rolled;
        }
        return out;
    },
    lumia: (head, args) => lumia.resolve(head, args),
    reasoningFmt: (kind) => {
        const r = ctx.powerUserSettings?.reasoning;
        return kind === 'prefix' ? (r?.prefix || '<think>') : (r?.suffix || '</think>');
    },
    isGroupChat: () => !!ctx.groupId,
    groupOthers: () => '',
    report: (kind, head) => console.debug(`[LumiversePresets] ${kind}: ${head}`),
});

// ---------- generation hook ----------
function onPromptReady(data) {
    try {
        if (data?.dryRun) return;
        if (!activeLumiEntry()) return;
        lumia.onNewGeneration();
        evaluator.evaluateMessages(data.chat);
    } catch (err) {
        console.error('[LumiversePresets] evaluation failed', err);
    }
}

// ---------- import ----------
async function importPresetFile(file) {
    const json = JSON.parse(await file.text());
    const { stPreset, report, variables, variableGroups, inferredVariables, lumiName } = convertPreset(json);
    const presetManager = ctx.getPresetManager('openai');

    const norm = (n) => String(n ?? '').trim();
    let name = norm(lumiName);
    const ownedKey = Object.keys(settings().presets).find(k => norm(k) === name);
    if (presetManager.findPreset(name) !== undefined && ownedKey === undefined) {
        name = `${name} (Lumiverse)`; // avoid clobbering an unrelated ST preset of the same name
    }
    if (ownedKey !== undefined && ownedKey !== name) delete settings().presets[ownedKey]; // migrate stale key

    await presetManager.savePreset(name, stPreset);

    // regex scripts: replace our namespace for this preset, keep everything else
    const regexScripts = convertRegexScripts(json, name);
    if (regexScripts.length || (ctx.extensionSettings.regex || []).some(s => norm(s.lvpPreset) === name)) {
        ctx.extensionSettings.regex = (ctx.extensionSettings.regex || [])
            .filter(s => !s.lvpPreset || norm(s.lvpPreset) !== name)
            .concat(regexScripts);
    }

    settings().presets[name] = {
        lumiName,
        sourceFile: file.name,
        importedAt: Date.now(),
        variables,
        variableGroups,
        report: report.summary(),
    };
    ctx.saveSettingsDebounced();

    const preset = presetManager.findPreset(name);
    if (preset !== undefined) presetManager.selectPreset(preset);

    showImportReport(name, stPreset, regexScripts, report.summary(), variables, inferredVariables);
    renderPanel();
}

function showImportReport(name, stPreset, regexScripts, summary, variables, inferredVariables = []) {
    const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const list = (arr) => arr.length ? `<code>${arr.map(esc).join('</code>, <code>')}</code>` : '<em>none</em>';
    const html = `
        <h3>Imported “${esc(name)}”</h3>
        <div style="text-align:left">
        <p>${stPreset.prompts.length} prompt blocks · ${regexScripts.length} regex scripts installed · ${Object.keys(variables).length} variables</p>
        <p><strong>Stubbed macros</strong> (Lumiverse server features, resolve to empty): ${list(summary.stubbed)}</p>
        <p><strong>Unknown macros</strong> (left as literal text, same as Lumiverse): ${list(summary.unknown)}</p>
        <p><strong>Undeclared variables</strong> (read by the preset but never defined — editable rows added under their blocks): ${list(inferredVariables)}</p>
        <p>Variables are editable in the <strong>Lumiverse</strong> panel under the prompt list in AI Response Configuration.</p>
        </div>`;
    ctx.callGenericPopup(html, ctx.POPUP_TYPE?.TEXT ?? 1, '', { okButton: 'Nice' });
}

// ---------- UI panel ----------
function niceMax(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 10;
    const m = Math.max(10, Math.abs(n) * 2);
    return Math.pow(10, Math.ceil(Math.log10(m)));
}

function varRowHtml(def, value, diceFormula) {
    const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    // tolerate pre-metadata imports where vars were plain name strings
    if (typeof def === 'string') def = { name: def, label: def, type: null };
    const tipBase = def.authorLabel && def.authorLabel !== def.label ? `${def.authorLabel} (${def.name})` : def.name;
    const tip = esc(def.description ? `${tipBase} — ${def.description}` : tipBase);
    const inferredCls = def.inferred ? ' lvp_var_inferred' : '';
    const inferredIcon = def.inferred ? '<i class="fa-solid fa-circle-question" title="Undeclared in the preset"></i> ' : '';
    const diceActive = typeof diceFormula === 'string';
    const diceBtn = def.inferred
        ? `<i class="fa-solid fa-dice-d20 lvp_dice_btn${diceActive ? ' lvp_dice_on' : ''}" title="${diceActive ? 'Rolled fresh every generation — click for a fixed value' : 'Roll this each generation (dice notation, e.g. 1d20)'}"></i>`
        : '';
    const head = `<div class="lvp_var${inferredCls}${diceActive ? ' lvp_var_dice' : ''}" data-key="${esc(def.name)}" data-type="${esc(def.type || '')}">
        <span class="lvp_var_name" title="${tip}">${inferredIcon}${esc(def.label)}${diceBtn}</span>`;

    if (diceActive) {
        return `${head}<input type="text" class="lvp_dice_formula text_pole" value="${esc(diceFormula)}" placeholder="1d20"></div>`;
    }

    const numeric = def.type === 'slider' || def.type === 'number'
        || (!def.type && value !== '' && !Number.isNaN(Number(value)));
    if (def.type === 'select' && def.options?.length) {
        const opts = def.options.map(o =>
            `<option value="${esc(o.value)}" ${String(o.value) === String(value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('');
        return `${head}<select class="lvp_select text_pole">${opts}</select></div>`;
    }
    if (def.type === 'switch') {
        return `${head}<label class="checkbox_label lvp_switch_label"><input type="checkbox" class="lvp_switch" ${Number(value) ? 'checked' : ''}><span></span></label></div>`;
    }
    if (numeric) {
        const min = def.min ?? 0;
        const max = def.max ?? niceMax(value);
        const step = def.step ?? 1;
        return `${head}
            <input type="range" class="lvp_slider" min="${min}" max="${max}" step="${step}" value="${Number(value)}">
            <input type="number" class="lvp_num text_pole" step="${step}" value="${Number(value)}">
        </div>`;
    }
    return `${head}<input type="text" class="lvp_text text_pole" value="${esc(value)}"></div>`;
}

function bindVarRows(root) {
    for (const row of root.querySelectorAll('.lvp_var')) {
        if (row.dataset.lvpBound) continue;
        row.dataset.lvpBound = '1';
        const key = row.dataset.key;
        const save = (val) => {
            const e = activeLumiEntry();
            if (!e) return;
            const num = Number(val);
            e.variables[key] = val !== '' && !Number.isNaN(num) ? num : val;
            ctx.saveSettingsDebounced();
        };
        const slider = row.querySelector('.lvp_slider');
        const numBox = row.querySelector('.lvp_num');
        const textBox = row.querySelector('.lvp_text');
        const select = row.querySelector('.lvp_select');
        const toggle = row.querySelector('.lvp_switch');
        const diceBox = row.querySelector('.lvp_dice_formula');
        const diceBtn = row.querySelector('.lvp_dice_btn');
        if (slider && numBox) {
            slider.addEventListener('input', () => { numBox.value = slider.value; save(slider.value); });
            numBox.addEventListener('input', () => { slider.value = numBox.value; save(numBox.value); });
        }
        if (textBox) textBox.addEventListener('input', () => save(textBox.value));
        if (select) select.addEventListener('change', () => save(select.value));
        if (toggle) toggle.addEventListener('change', () => save(toggle.checked ? 1 : 0));
        if (diceBox) diceBox.addEventListener('input', () => {
            const e = activeLumiEntry();
            if (!e) return;
            (e.diceVars = e.diceVars || {})[key] = diceBox.value.trim();
            ctx.saveSettingsDebounced();
        });
        if (diceBtn) diceBtn.addEventListener('click', () => {
            const e = activeLumiEntry();
            if (!e) return;
            e.diceVars = e.diceVars || {};
            if (key in e.diceVars) delete e.diceVars[key];
            else e.diceVars[key] = /^\d+d\d+$/i.test(String(e.variables[key] ?? '').trim()) ? String(e.variables[key]).trim() : '1d20';
            ctx.saveSettingsDebounced();
            document.querySelectorAll('.lvp_inline_row, #lvp_panel .lvp_inline').forEach(el => el.remove());
            injectInlineVars();
        });
    }
}

/**
 * Inject each variable group INSIDE its owning block's row in the prompt
 * manager list. Rows live inside the block's <li> so sorting drags them along
 * and ST's order-save (which reads data-pm-identifier per item) is untouched.
 */
function injectInlineVars() {
    const entry = activeLumiEntry();
    const list = document.getElementById('completion_prompt_manager_list');
    if (!entry || !list) return;
    // clean up strays from older versions: block-owned groups mistakenly hosted on the panel
    for (const b of document.querySelectorAll('#lvp_panel .lvp_inline')) {
        if (/^[0-9a-f-]{8,}/i.test(b.dataset.lvpGroup || '')) b.remove();
    }
    const groups = entry.variableGroups?.length
        ? entry.variableGroups
        : [{ id: null, name: 'Variables', vars: Object.keys(entry.variables || {}) }]; // pre-groups imports
    for (const group of groups) {
        const vars = group.vars
            .map(v => (typeof v === 'string' ? { name: v, label: v, type: null } : v))
            .filter(v => v.name in (entry.variables || {}));
        if (!vars.length) continue;
        const groupKey = group.id ?? group.name;
        if (list.querySelector(`[data-lvp-group="${CSS.escape(groupKey)}"]`)
            || document.querySelector(`#lvp_panel [data-lvp-group="${CSS.escape(groupKey)}"]`)) continue;
        // render as a SIBLING row after the block's li — never inside it (ST's row
        // is a flex layout that breaks) and without the draggable class (so ST's
        // sortable ordering ignores it). If the li isn't rendered yet, the
        // MutationObserver retries on the next list render.
        const li = group.id !== null ? list.querySelector(`li[data-pm-identifier="${CSS.escape(group.id)}"]`) : null;
        const inner = `<details open><summary><i class="fa-solid fa-sliders"></i> ${vars.length} variable${vars.length > 1 ? 's' : ''}</summary>
            <div class="lvp_vars">${vars.map(v => varRowHtml(v, entry.variables[v.name], entry.diceVars?.[v.name])).join('')}</div></details>`;
        let box;
        if (li) {
            box = document.createElement('li');
            box.className = 'lvp_inline_row';
            box.dataset.lvpGroup = groupKey;
            box.innerHTML = inner;
            li.insertAdjacentElement('afterend', box);
        } else if (group.id === null) {
            box = document.createElement('div');
            box.className = 'lvp_inline';
            box.dataset.lvpGroup = groupKey;
            box.innerHTML = inner;
            document.getElementById('lvp_panel')?.appendChild(box);
        } else {
            continue;
        }
        bindVarRows(box);
    }
}

let observing = false;
function observePromptManager() {
    if (observing) return;
    const anchor = document.getElementById('completion_prompt_manager');
    if (!anchor) return;
    observing = true;
    let scheduled = false;
    new MutationObserver(() => {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => { scheduled = false; injectInlineVars(); });
    }).observe(anchor, { childList: true, subtree: false });
}

function openImportDialog() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.addEventListener('change', async () => {
        if (!input.files?.length) return;
        try {
            await importPresetFile(input.files[0]);
            toastr.success('Lumiverse preset imported');
        } catch (err) {
            console.error('[LumiversePresets] import failed', err);
            toastr.error(String(err.message || err), 'Lumiverse import failed');
        }
    });
    input.click();
}

/** Put "Import Lumiverse preset" in the preset toolbar, next to ST's own import button. */
function injectToolbarButton() {
    if (document.getElementById('lvp_import_top')) return;
    const anchor = document.getElementById('import_oai_preset');
    if (!anchor) return;
    const btn = document.createElement('div');
    btn.id = 'lvp_import_top';
    btn.className = 'menu_button menu_button_icon';
    btn.title = 'Import Lumiverse preset (.preset.json)';
    btn.innerHTML = '<i class="fa-solid fa-moon"></i>';
    btn.addEventListener('click', openImportDialog);
    anchor.insertAdjacentElement('afterend', btn);
}

function renderPanel() {
    const anchor = document.getElementById('completion_prompt_manager');
    if (!anchor) return;
    injectToolbarButton();
    let panel = document.getElementById('lvp_panel');
    if (!panel) {
        panel = document.createElement('div');
        panel.id = 'lvp_panel';
        anchor.insertAdjacentElement('afterend', panel);
    }
    const entry = activeLumiEntry();

    let html = '';
    if (entry) {
        html = '<div class="lvp_active"><i class="fa-solid fa-moon"></i> Lumiverse preset active — variables are inline with their blocks above.</div>';
    }
    panel.innerHTML = html;

    observePromptManager();
    injectInlineVars();
    lumia.renderUI(panel);
}

// ---------- init ----------
(function init() {
    settings();
    ctx.eventSource.on(ctx.eventTypes.CHAT_COMPLETION_PROMPT_READY, onPromptReady);
    ctx.eventSource.on(ctx.eventTypes.OAI_PRESET_CHANGED_AFTER, () => renderPanel());
    ctx.eventSource.on(ctx.eventTypes.APP_READY, () => renderPanel());
    ctx.eventSource.on(ctx.eventTypes.MESSAGE_RECEIVED, (id) => lumia.onMessageReceived(id));
    // late-load safety: the app may already be ready when this module runs
    if (document.getElementById('completion_prompt_manager')) renderPanel();
    console.log('[LumiversePresets] loaded');
})();
