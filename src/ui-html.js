/**
 * Pure HTML string builders for the extension UI.
 * Plain data in → HTML string out. No DOM, no ctx, no fetch — importable in
 * bare node (see test/ui-tests.mjs). All glue (element creation, event
 * binding, observers) stays in index.js / src/lumia.js.
 */

export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function niceMax(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 10;
    const m = Math.max(10, Math.abs(n) * 2);
    return Math.pow(10, Math.ceil(Math.log10(m)));
}

/** One editable variable row (slider/number/select/switch/text, inferred and dice-mode variants). */
export function varRowHtml(def, value, diceFormula) {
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

/** Collapsible variable-group block (the details/summary wrapper injected per prompt block). */
export function varsBlockHtml(vars, values, diceVars) {
    return `<details open><summary><i class="fa-solid fa-sliders"></i> ${vars.length} variable${vars.length > 1 ? 's' : ''}</summary>
            <div class="lvp_vars">${vars.map(v => varRowHtml(v, values[v.name], diceVars?.[v.name])).join('')}</div></details>`;
}

/** Post-import report popup body. */
export function importReportHtml(name, promptCount, regexCount, varCount, summary, inferredVariables) {
    const list = (arr) => arr.length ? `<code>${arr.map(esc).join('</code>, <code>')}</code>` : '<em>none</em>';
    return `
        <h3>Imported “${esc(name)}”</h3>
        <div style="text-align:left">
        <p>${promptCount} prompt blocks · ${regexCount} regex scripts installed · ${varCount} variables</p>
        <p><strong>Stubbed macros</strong> (Lumiverse server features, resolve to empty): ${list(summary.stubbed)}</p>
        <p><strong>Unknown macros</strong> (left as literal text, same as Lumiverse): ${list(summary.unknown)}</p>
        <p><strong>Undeclared variables</strong> (read by the preset but never defined — editable rows added under their blocks): ${list(inferredVariables)}</p>
        <p>Variables are editable in the <strong>Lumiverse</strong> panel under the prompt list in AI Response Configuration.</p>
        </div>`;
}

/** One installed pack's section in the Lumia/Loom panel, with selection checkboxes. */
export function packHtml(pack, selection, loomCategories) {
    const opt = (key, label, kind, multi) => {
        const sel = multi ? selection[kind].includes(key) : selection[kind] === key;
        return `<label class="checkbox_label"><input type="checkbox" data-kind="${kind}" data-key="${esc(key)}" data-multi="${multi ? 1 : 0}" ${sel ? 'checked' : ''}><span>${esc(label)}</span></label>`;
    };
    let html = `<div class="lvp_pack"><div class="lvp_pack_head"><b>${esc(pack.name)}</b> <small>${esc(pack.author)}</small>
                <i class="fa-solid fa-trash lvp_pack_del" data-pack="${esc(pack.name)}" title="Remove pack"></i></div>`;
    if (pack.lumias.length) {
        html += '<div class="lvp_sect">Definition (pick one):</div>';
        for (const l of pack.lumias) html += opt(`${pack.name}/${l.name}`, l.name, 'def', false);
        html += '<div class="lvp_sect">Behaviors:</div>';
        for (const l of pack.lumias.filter(x => x.behavior)) html += opt(`${pack.name}/${l.name}`, l.name, 'behaviors', true);
        html += '<div class="lvp_sect">Personalities:</div>';
        for (const l of pack.lumias.filter(x => x.personality)) html += opt(`${pack.name}/${l.name}`, l.name, 'personalities', true);
    }
    for (const [cat, kind] of Object.entries(loomCategories)) {
        const items = pack.looms.filter(l => l.category === kind);
        if (!items.length) continue;
        html += `<div class="lvp_sect">${cat}:</div>`;
        for (const l of items) html += opt(`${pack.name}/${l.name}`, l.name, kind, true);
    }
    return html + '</div>';
}

/** One row of the lucid.cards hub catalog. `p` is a raw catalog entry. */
export function hubRowHtml(p, installed) {
    const parts = [];
    if (p.lumiaCount) parts.push(`${p.lumiaCount} lumias`);
    const loom = (p.narrativeStyleCount || 0) + (p.loomUtilityCount || 0) + (p.loomRetrofitCount || 0);
    if (loom) parts.push(`${loom} loom items`);
    return `<div class="lvp_hub_row">
                        <img src="${esc(p.coverUrl || '')}" loading="lazy" alt="">
                        <div class="lvp_hub_info"><b>${esc(p.packName)}</b><small>${esc(p.packAuthor || '')} · ${parts.join(', ') || 'empty'}</small></div>
                        <div class="menu_button lvp_hub_get" data-slug="${esc(p.slug)}" data-name="${esc(p.packName)}" title="${installed ? 'Update installed pack' : 'Install pack'}"><i class="fa-solid ${installed ? 'fa-rotate' : 'fa-download'}"></i></div>
                    </div>`;
}
