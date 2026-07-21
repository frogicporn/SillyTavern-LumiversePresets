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

## License & provenance

This extension is MIT-licensed and **contains no code from the Lumiverse project**.

- It is an independent, original implementation of a *macro language compatible
  with* Lumiverse presets. Macro names, aliases, argument conventions, and
  observable behavior match what presets are written against — that
  compatibility surface (like any file format or API) is what this extension
  exists to support. All implementation code here is our own.
- The Lumia/Loom **content pack** subsystem is adapted from
  [SillyTavern-LumiverseHelper](https://github.com/prolix-oc/SillyTavern-LumiverseHelper),
  which its author **Prolix OCs** published under the MIT license. That is the
  only third-party lineage in this codebase, and it is attributed in `LICENSE`.
- "Lumiverse" is the name of [Prolix OCs' project](https://github.com/prolix-oc/Lumiverse)
  and is used here only to describe compatibility. This extension is **not
  affiliated with, endorsed by, or derived from** the Lumiverse project, and it
  does not redistribute Lumiverse or any portion of it.

If you believe any part of this repository infringes your rights, please open
an issue and it will be addressed promptly.

## Credits

- **Prolix OCs** — author of Lumiverse and of the MIT-licensed
  SillyTavern-LumiverseHelper that the pack subsystem builds on. The preset
  ecosystem this extension serves exists because of their work.
