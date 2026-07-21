# Lumiverse Presets for SillyTavern

Import and run [Lumiverse](https://github.com/prolix-oc/Lumiverse) presets (`.preset.json`) in SillyTavern — conditionals, sliders, variable scopes, regex scripts, and lumia/loom content packs, evaluated at generation time with Lumiverse semantics.

## Features

- **One-click import** of Lumiverse preset files (schema 1 and 2) into SillyTavern's native prompt manager — blocks, ordering, roles, and enabled states preserved.
- **Full macro runtime**: `{{if}}/{{elseif}}/{{else}}/{{unless}}` with comparison operators, `{{.var}}`/`{{$var}}`/`{{@var}}` shorthands, all three Lumiverse variable scopes (per-generation, per-chat, global), dead branches never execute side effects.
- **The stateless macro library**: logic (`and`/`or`/`not`/`eq`/`switch` with scoped cases…), math (`calc` expression parser, `clamp`, `round`…), strings (`upper`/`replace`/`regex`/`join`/`truncate`…), lists (`range`/`sort`/`unique`/`sum`/`slice`…), iteration (`foreach`/`map`/`filter`/`some`/`every` with loop-variable bindings), `let` scoping, `bullets`/`numbered`, Lumiverse-semantics `random`/`pick`/`dice`, and all documented aliases.
- **Preset sliders**: a Lumiverse panel appears under the prompt list in AI Response Configuration with the preset's variables as live sliders/inputs.
- **Regex scripts auto-install** (namespaced per preset, replaced on re-import).
- **Lumia/Loom packs**: load packs by URL or file (native and World Book formats), select definitions/behaviors/personalities/styles/utils/retrofits, Sovereign Hand, `<loom_sum>` summary capture.
- **Honest degradation**: Lumiverse server-backed macros (`{{arc}}`, `{{memorySalience}}`, cortex/databank) resolve empty and are listed in the import report.

## Installation

Extensions → Install Extension → paste:

```
https://github.com/frogicporn/SillyTavern-LumiversePresets
```

Requires SillyTavern 1.18+ with a Chat Completion API.

## Usage

1. Open **AI Response Configuration** (chat completion API).
2. Find the **Lumiverse** panel under the prompt list → **Import Lumiverse preset** → pick a `.preset.json`.
3. The preset is imported, selected, and its variables appear as sliders. Toggle/edit blocks in the normal prompt manager.

## Compatibility notes

- **Stubbed macros**: Lumiverse server-backed features have no SillyTavern backend — `{{arc}}`, `{{memorySalience}}`, `{{relationships}}`, `{{entities}}`, `{{cortexActive}}`, `{{memories}}`, `{{databank}}` and friends resolve to empty strings. The import report lists exactly which ones a preset uses.
- **Unknown macros** pass through as literal text, matching Lumiverse's own behavior.
- **Council mode** is not implemented; council macros resolve empty (identical to council-off in Lumiverse).
- **Model tips**: presets tuned for Claude often end with assistant-role "prefill" blocks. Some APIs (e.g. DeepSeek) treat these as a finished turn and return an empty reply — toggle off trailing assistant blocks, or enable the preset's own model-trigger block if it ships one. Reasoning models also need a generous response-token budget.

## Testing

```bash
node test/run-tests.mjs [dir-with-preset-files]
```

Unit tests always run. The corpus regression additionally runs against any `*.preset.json` files in `test/presets/` (git-ignored — drop your own presets there).

## Credits

- Pack formats and lumia/loom macro design adapted from [SillyTavern-LumiverseHelper](https://github.com/prolix-oc/SillyTavern-LumiverseHelper) (MIT) by **Prolix OCs**.
- Macro language semantics reimplemented from [Lumiverse](https://github.com/prolix-oc/Lumiverse) by the same author.

## License

MIT
