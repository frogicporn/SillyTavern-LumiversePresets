/**
 * Lumiverse Presets for SillyTavern.
 * Import Lumiverse .preset.json files and run their macro language
 * (conditionals, sliders, var scopes, lumia/loom packs) at generation time.
 */
import { createEvaluator } from './src/evaluator.js';
import { convertPreset, convertRegexScripts } from './src/importer.js';
import { createLumiaProvider } from './src/lumia.js';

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
    getSliders: () => activeLumiEntry()?.variables || {},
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
    const { stPreset, report, variables, lumiName } = convertPreset(json);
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
        report: report.summary(),
    };
    ctx.saveSettingsDebounced();

    const preset = presetManager.findPreset(name);
    if (preset !== undefined) presetManager.selectPreset(preset);

    showImportReport(name, stPreset, regexScripts, report.summary(), variables);
    renderPanel();
}

function showImportReport(name, stPreset, regexScripts, summary, variables) {
    const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const list = (arr) => arr.length ? `<code>${arr.map(esc).join('</code>, <code>')}</code>` : '<em>none</em>';
    const html = `
        <h3>Imported “${esc(name)}”</h3>
        <div style="text-align:left">
        <p>${stPreset.prompts.length} prompt blocks · ${regexScripts.length} regex scripts installed · ${Object.keys(variables).length} variables</p>
        <p><strong>Stubbed macros</strong> (Lumiverse server features, resolve to empty): ${list(summary.stubbed)}</p>
        <p><strong>Unknown macros</strong> (left as literal text, same as Lumiverse): ${list(summary.unknown)}</p>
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

function renderPanel() {
    const anchor = document.getElementById('completion_prompt_manager');
    if (!anchor) return;
    let panel = document.getElementById('lvp_panel');
    if (!panel) {
        panel = document.createElement('div');
        panel.id = 'lvp_panel';
        anchor.insertAdjacentElement('afterend', panel);
    }
    const entry = activeLumiEntry();
    const s = settings();

    let html = `
        <div class="lvp_header">
            <b>Lumiverse</b>
            <div class="menu_button lvp_import_btn" title="Import a Lumiverse .preset.json">
                <i class="fa-solid fa-file-import"></i> Import Lumiverse preset
            </div>
        </div>`;

    if (entry) {
        const vars = Object.entries(entry.variables || {});
        html += `<div class="lvp_active">Active Lumiverse preset · ${vars.length} variables</div>`;
        if (vars.length) {
            html += '<div class="lvp_vars">';
            for (const [key, value] of vars) {
                const num = typeof value === 'number' || (value !== '' && !Number.isNaN(Number(value)));
                if (num) {
                    const max = niceMax(value);
                    html += `
                        <div class="lvp_var" data-key="${key}">
                            <span class="lvp_var_name">${key}</span>
                            <input type="range" class="lvp_slider" min="0" max="${max}" step="1" value="${Number(value)}">
                            <input type="number" class="lvp_num" value="${Number(value)}">
                        </div>`;
                } else {
                    html += `
                        <div class="lvp_var" data-key="${key}">
                            <span class="lvp_var_name">${key}</span>
                            <input type="text" class="lvp_text text_pole" value="${String(value).replace(/"/g, '&quot;')}">
                        </div>`;
                }
            }
            html += '</div>';
        }
    } else if (Object.keys(s.presets).length) {
        html += '<div class="lvp_hint">Current preset is not a Lumiverse import.</div>';
    }
    panel.innerHTML = html;

    panel.querySelector('.lvp_import_btn').addEventListener('click', () => {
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
    });

    for (const row of panel.querySelectorAll('.lvp_var')) {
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
        if (slider && numBox) {
            slider.addEventListener('input', () => { numBox.value = slider.value; save(slider.value); });
            numBox.addEventListener('input', () => { slider.value = numBox.value; save(numBox.value); });
        }
        if (textBox) textBox.addEventListener('input', () => save(textBox.value));
    }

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
