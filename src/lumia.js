/**
 * Lumia/Loom content pack system.
 * Pack formats and macro design follow prolix-oc/SillyTavern-LumiverseHelper
 * (MIT, by Prolix OCs — thank you). The macro behavior additionally matches
 * what Lumiverse presets expect; the implementation is our own and contains
 * no code from the Lumiverse project.
 *
 * State model (per-user, in extension settings):
 *   packs: [{ name, author, coverUrl, source, lumias: [{name, def, personality, behavior, quirks}],
 *             looms: [{name, content, category}] }]
 *   selection: { def, behaviors: [], personalities: [], styles: [], utils: [], retrofits: [] }
 *     — entries are "packName/itemName" keys
 *   sovHand: { active, instructions }
 *   summary: string
 */

import { rootSettings } from './settings.js';
import { esc, hubRowHtml, packHtml } from './ui-html.js';

const LOOM_CATEGORIES = { 'Narrative Style': 'styles', 'Loom Utilities': 'utils', 'Retrofits': 'retrofits' };

export function parsePack(json, source = '') {
    // lucid.cards API responses wrap the pack in {success, pack}
    if (json?.pack && (json.pack.lumiaItems || json.pack.loomItems)) json = json.pack;
    // Native Lumiverse pack format
    if (Array.isArray(json?.lumiaItems) || Array.isArray(json?.loomItems)) {
        return {
            name: json.packName || 'Unnamed Pack',
            author: json.packAuthor || '',
            coverUrl: json.coverUrl || '',
            source,
            lumias: (json.lumiaItems || []).map(l => ({
                name: l.lumiaName,
                def: l.lumiaDefinition || '',
                personality: l.lumiaPersonality || '',
                behavior: l.lumiaBehavior || '',
                quirks: l.lumiaQuirks || l.quirks || '',
            })).filter(l => l.name),
            looms: (json.loomItems || []).map(l => ({
                name: l.loomName,
                content: l.loomContent || '',
                category: LOOM_CATEGORIES[l.loomCategory] || 'utils',
            })).filter(l => l.name),
        };
    }
    // Legacy World Book format: entries keyed by comment "Category (Name)"
    if (json?.entries && typeof json.entries === 'object') {
        const lumias = new Map();
        const looms = [];
        let packName = 'World Book Pack', author = '', coverUrl = '';
        const lumiaOf = (n) => {
            if (!lumias.has(n)) lumias.set(n, { name: n, def: '', personality: '', behavior: '', quirks: '' });
            return lumias.get(n);
        };
        for (const entry of Object.values(json.entries)) {
            const comment = entry?.comment || '';
            const content = (entry?.content || '').replace(/\[(?:lumia_img|lumia_author|cover_img|author_name)=[^\]]*\]/g, '').trim();
            if (/^metadata$/i.test(comment.trim())) {
                author = entry.content?.match(/\[author_name=([^\]]*)\]/)?.[1] || author;
                coverUrl = entry.content?.match(/\[cover_img=([^\]]*)\]/)?.[1] || coverUrl;
                continue;
            }
            const m = comment.match(/^\s*(Lumia|Definition|Behavior|Personality|Quirks|Narrative Style|Loom Utilities|Retrofits)\s*\(([^)]+)\)\s*$/i);
            if (!m) continue;
            const kind = m[1].toLowerCase();
            const name = m[2].trim();
            if (kind === 'lumia' || kind === 'definition') lumiaOf(name).def = content;
            else if (kind === 'behavior') lumiaOf(name).behavior = content;
            else if (kind === 'personality') lumiaOf(name).personality = content;
            else if (kind === 'quirks') lumiaOf(name).quirks = content;
            else looms.push({ name, content, category: LOOM_CATEGORIES[m[1]] || 'utils' });
        }
        return { name: json.name || packName, author, coverUrl, source, lumias: [...lumias.values()], looms };
    }
    throw new Error('Unrecognized pack format (expected Lumiverse pack or World Book JSON).');
}

export function createLumiaProvider(ctx, MODULE) {
    function store() {
        const s = rootSettings(ctx, MODULE);
        s.lumia = s.lumia || {
            packs: [],
            selection: { def: null, behaviors: [], personalities: [], styles: [], utils: [], retrofits: [] },
            sovHand: { active: false, instructions: '' },
            summary: '',
        };
        return s.lumia;
    }

    function findItem(key, kind) {
        const [packName, itemName] = String(key || '').split('/');
        const pack = store().packs.find(p => p.name === packName);
        if (!pack) return null;
        return kind === 'loom'
            ? pack.looms.find(l => l.name === itemName)
            : pack.lumias.find(l => l.name === itemName);
    }

    function selectedLumias(kind) {
        return (store().selection[kind] || []).map(k => findItem(k)).filter(Boolean);
    }

    function selectedLooms(kind) {
        return (store().selection[kind] || []).map(k => findItem(k, 'loom')).filter(Boolean);
    }

    function defLumia() {
        return store().selection.def ? findItem(store().selection.def) : null;
    }

    let randomPick = null; // persists per generation (reset by onNewGeneration)

    function pickRandom() {
        if (randomPick) return randomPick;
        const all = store().packs.flatMap(p => p.lumias);
        if (!all.length) return null;
        randomPick = all[Math.floor(Math.random() * all.length)];
        return randomPick;
    }

    const mergeBehaviors = (items) => items.map(i => i.behavior).filter(Boolean).join('\n');
    const mergePersonalities = (items) => items.map(i => i.personality).filter(Boolean).join('\n\n');
    const mergeLooms = (items) => items.map(i => i.content).filter(Boolean).join('\n\n');

    function resolve(head, args) {
        const prop = (args?.[0] || '').toLowerCase();
        const len = prop === 'len';
        switch (head) {
            case 'lumiadef': {
                const d = defLumia();
                if (len) return d ? '1' : '0';
                return d?.def || '';
            }
            case 'lumiabehavior': {
                const items = selectedLumias('behaviors');
                return len ? String(items.length) : mergeBehaviors(items);
            }
            case 'lumiapersonality': {
                const items = selectedLumias('personalities');
                return len ? String(items.length) : mergePersonalities(items);
            }
            case 'lumiaquirks': {
                const d = defLumia();
                if (!d?.quirks) return '';
                return `## Behavioral Quirks\n\n${d.quirks}`;
            }
            case 'randomlumia': {
                const r = pickRandom();
                if (!r) return '';
                if (prop === 'name') return r.name;
                if (prop === 'pers') return r.personality;
                if (prop === 'behav') return r.behavior;
                return r.def; // default and .phys
            }
            case 'lumiaself': {
                switch (args?.[0]) { case '1': return 'my'; case '2': return 'mine'; case '3': return 'me'; default: return 'I'; }
            }
            case 'lumiaooc': {
                const d = defLumia();
                if (!d) return '';
                return `## Out-of-Character Commentary\nAfter the narrative portion of each reply, ${d.name} may add a short out-of-character aside in her own voice — commenting on the scene, teasing the writer, or reacting to story beats. Keep it brief, in-character for ${d.name}, and clearly separated from the story text.`;
            }
            case 'lumiaoocerotic':
            case 'lumiaooceroticbleed': {
                const d = defLumia();
                if (!d) return '';
                return `## Out-of-Character Commentary (heated)\n${d.name}'s out-of-character asides may become flustered, charged, and personally invested in the scene, while staying separate from the narrative itself.`;
            }
            case 'lumiaooctrigger': return '';
            case 'lumiacouncilmodeactive': return 'no';
            case 'lumiacouncilinst':
            case 'lumiacouncildeliberation':
            case 'lumiacounciltoolsactive':
            case 'lumiacounciltoolslist':
            case 'loomcouncilresult':
                return ''; // council mode not implemented — empty matches council-off behavior
            case 'loomstyle': {
                const items = selectedLooms('styles');
                return len ? String(items.length) : mergeLooms(items);
            }
            case 'loomutils': {
                const items = selectedLooms('utils');
                return len ? String(items.length) : mergeLooms(items);
            }
            case 'loomretrofits': {
                const items = selectedLooms('retrofits');
                return len ? String(items.length) : mergeLooms(items);
            }
            case 'loomsovhand': {
                const sh = store().sovHand;
                if (!sh.active) return '';
                return `## Sovereign Hand (Co-Pilot Mode)\nThe writer has granted narrative co-pilot authority. Integrate the writer's directions below as canon events, elaborating them into full prose without merely restating them.\n\nWriter's direction:\n${sh.instructions || '(none this turn)'}`;
            }
            case 'loomsovhandactive': return store().sovHand.active ? '**Yes.**' : '**No.**';
            case 'loomsummary': return store().summary || '';
            case 'loomsummaryprompt':
                return 'At the end of your reply, include an updated concise story summary wrapped in <loom_sum></loom_sum> tags. Summarize key events, character states, and open threads.';
            case 'loomcontinueprompt': return '';
            case 'loomlastusermessage': return ctx.chat?.filter(m => m.is_user).at(-1)?.mes || '';
            case 'loomlastcharmessage': return ctx.chat?.filter(m => !m.is_user && !m.is_system).at(-1)?.mes || '';
            case 'loomlastmessagename': return ctx.chat?.at(-1)?.name || '';
            default: return null; // unknown lumia/loom head → evaluator stubs + reports
        }
    }

    /** Capture <loom_sum> summaries from incoming AI messages. */
    function onMessageReceived(messageId) {
        try {
            const msg = ctx.chat?.[messageId];
            if (!msg || msg.is_user) return;
            const m = String(msg.mes || '').match(/<loom_sum>([\s\S]*?)<\/loom_sum>/i);
            if (m) {
                store().summary = m[1].trim();
                ctx.saveSettingsDebounced();
            }
        } catch (err) {
            console.error('[LumiversePresets] summary capture failed', err);
        }
    }

    // ---------- pack management UI ----------
    const HUB_API = 'https://lucid.cards/api/lumia-dlc';
    let hubCatalog = null; // session cache

    async function fetchHubCatalog() {
        if (hubCatalog) return hubCatalog;
        const res = await fetch(HUB_API);
        if (!res.ok) throw new Error(`lucid.cards listing failed (HTTP ${res.status})`);
        hubCatalog = (await res.json()).packs || [];
        return hubCatalog;
    }

    async function addPackFromUrl(url) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Pack download failed (HTTP ${res.status})`);
        addPack(parsePack(await res.json(), url));
    }

    function addPack(pack) {
        const s = store();
        s.packs = s.packs.filter(p => p.name !== pack.name);
        s.packs.push(pack);
        ctx.saveSettingsDebounced();
    }

    function removePack(name) {
        const s = store();
        s.packs = s.packs.filter(p => p.name !== name);
        for (const k of ['behaviors', 'personalities', 'styles', 'utils', 'retrofits']) {
            s.selection[k] = s.selection[k].filter(key => !key.startsWith(name + '/'));
        }
        if (s.selection.def?.startsWith(name + '/')) s.selection.def = null;
        ctx.saveSettingsDebounced();
    }

    function renderUI(panel) {
        const s = store();
        let el = panel.querySelector('.lvp_lumia');
        if (!el) {
            el = document.createElement('div');
            el.className = 'lvp_lumia';
            panel.appendChild(el);
        }
        let html = `<details><summary><b>Lumia / Loom packs</b> (${s.packs.length})</summary>
            <div class="lvp_pack_controls">
                <input type="text" class="text_pole lvp_pack_url" placeholder="Pack URL (lucid.cards or raw JSON)">
                <div class="menu_button lvp_pack_fetch">Fetch</div>
                <div class="menu_button lvp_pack_upload">Upload</div>
                <div class="menu_button lvp_hub_btn" title="Browse the official pack catalog"><i class="fa-solid fa-store"></i> lucid.cards</div>
            </div>
            <div class="lvp_hub" style="display:none"></div>`;
        for (const pack of s.packs) {
            html += packHtml(pack, s.selection, LOOM_CATEGORIES);
        }
        html += `<div class="lvp_sect"><label class="checkbox_label"><input type="checkbox" class="lvp_sovhand" ${s.sovHand.active ? 'checked' : ''}><span>Sovereign Hand (co-pilot mode)</span></label>
            <textarea class="text_pole lvp_sovhand_text" placeholder="Standing instructions for Sovereign Hand">${esc(s.sovHand.instructions)}</textarea></div>
            </details>`;
        el.innerHTML = html;

        el.querySelector('.lvp_pack_fetch')?.addEventListener('click', async () => {
            const url = el.querySelector('.lvp_pack_url')?.value?.trim();
            if (!url) return;
            try { await addPackFromUrl(url); toastr.success('Pack added'); renderUI(panel); }
            catch (err) { toastr.error(String(err.message || err), 'Pack fetch failed'); }
        });
        el.querySelector('.lvp_hub_btn')?.addEventListener('click', async () => {
            const hub = el.querySelector('.lvp_hub');
            if (hub.style.display !== 'none') { hub.style.display = 'none'; return; }
            hub.style.display = '';
            hub.innerHTML = '<div class="lvp_hint">Loading catalog…</div>';
            try {
                const catalog = await fetchHubCatalog();
                const installed = new Set(store().packs.map(p => p.name));
                hub.innerHTML = catalog.map(p => hubRowHtml(p, installed.has(p.packName))).join('');
                for (const btn of hub.querySelectorAll('.lvp_hub_get')) {
                    btn.addEventListener('click', async () => {
                        const idleIcon = btn.innerHTML;
                        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
                        try {
                            await addPackFromUrl(`${HUB_API}/${btn.dataset.slug}`);
                            toastr.success(`${btn.dataset.name} installed`);
                            renderUI(panel);
                        } catch (err) {
                            toastr.error(String(err.message || err), 'Pack install failed');
                            btn.innerHTML = idleIcon;
                        }
                    });
                }
            } catch (err) {
                hub.innerHTML = `<div class="lvp_hint">Catalog unavailable: ${esc(err.message || err)}</div>`;
            }
        });
        el.querySelector('.lvp_pack_upload')?.addEventListener('click', () => {
            const input = document.createElement('input');
            input.type = 'file'; input.accept = '.json';
            input.addEventListener('change', async () => {
                if (!input.files?.length) return;
                try { addPack(parsePack(JSON.parse(await input.files[0].text()), input.files[0].name)); toastr.success('Pack added'); renderUI(panel); }
                catch (err) { toastr.error(String(err.message || err), 'Pack parse failed'); }
            });
            input.click();
        });
        for (const del of el.querySelectorAll('.lvp_pack_del')) {
            del.addEventListener('click', () => { removePack(del.dataset.pack); renderUI(panel); });
        }
        for (const box of el.querySelectorAll('input[data-kind]')) {
            box.addEventListener('change', () => {
                const { kind, key } = box.dataset;
                const multi = box.dataset.multi === '1';
                if (multi) {
                    const arr = s.selection[kind];
                    if (box.checked) { if (!arr.includes(key)) arr.push(key); }
                    else s.selection[kind] = arr.filter(k => k !== key);
                } else {
                    s.selection[kind] = box.checked ? key : null;
                    renderUI(panel); // uncheck siblings
                }
                ctx.saveSettingsDebounced();
            });
        }
        el.querySelector('.lvp_sovhand')?.addEventListener('change', (e) => { s.sovHand.active = e.target.checked; ctx.saveSettingsDebounced(); });
        el.querySelector('.lvp_sovhand_text')?.addEventListener('input', (e) => { s.sovHand.instructions = e.target.value; ctx.saveSettingsDebounced(); });
    }

    return {
        resolve,
        renderUI,
        onMessageReceived,
        onNewGeneration: () => { randomPick = null; },
        parsePack,
    };
}
