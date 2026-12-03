# `nexa/` — NexaLance OmniRoute child-theme overlay

This fork of `diegosouzapw/OmniRoute` keeps the **upstream base byte-for-byte pristine** and puts
**every** NexaLance customization in this one folder — the WordPress "child theme" model for a
Node app. Updates run on demand in a pristine integration checkout.

## How an upstream release is checked

The updater selects the newest stable release tag. Use `--main` to select the development branch
explicitly. It tests the selected commit against the patch sequence and every `new/` destination
before advancing the local branches. It stops if upstream occupies a destination, a retired-patch
decision needs review on the new base, or a local change would be overwritten.

Applying the overlay records the original and generated file identities in `nexa/.work/applied.json`.
Restore verifies the index and working files against this receipt before changing them. If someone
edited a generated file, save those edits and resolve the reported path before retrying restore.
A source-only export needs an integration checkout with its pinned `upstream-main` commit to apply.

## Layout

| Path               | What                                                                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `patches/`         | surgical unified diffs vs pristine upstream (one per file), applied with `git apply --3way`                                                                           |
| `new/`             | net-new files, mirrored to their real repo paths; copied into place at build                                                                                          |
| `config/`          | env / `next.config` params (Phase-2 promotion target)                                                                                                                 |
| `plugins/`         | OmniRoute-native plugins — rarely usable (API can't set headers/see streaming/combo); most stay patches                                                               |
| `skill/`, `agent/` | the `nexa-overlay` skill + `nexa-overlay-maintainer` agent (installed to `.claude/` by setup)                                                                         |
| `lib/overlay.mjs`  | the engine (inventory, guard, apply/restore, patch-health)                                                                                                            |
| `manifest.json`    | registry of every item (layer, class, upstream target, PR status)                                                                                                     |
| `docs/`            | durable references that must survive upstream updates — e.g. `CODEX-IMAGE-GENERATION.md` (the `codex/gpt-5.5` images endpoint + model matrix + post-update checklist) |

## Commands (run from repo root)

```bash
node nexa/status.mjs          # base version, pristine state, patch health, drift
node nexa/setup.mjs           # install skill+agent into local .claude/ (once per clone)
node nexa/apply.mjs --check   # check patches and new-file destinations in a temporary index
node nexa/build.mjs           # apply → npm run build → auto-restore (the deploy build)
node nexa/update.mjs          # preflight latest stable and advance the paired local branches
node nexa/restore.mjs         # restore files and index entries recorded by apply
node nexa/check/pristine-base.mjs   # the guard — fails if anything outside nexa/ drifts
node nexa/check/combo-models.mjs    # live-roster guard — fails if a combo tier is a nonexistent model
node nexa/gen-manifest.mjs    # regenerate manifest.json from live contents
```

### After ANY combo edit, run the roster guard

Combos live in the **gateway database**, not in git — so a bad edit leaves no diff and no test failure.
On 2026-07-25 `nexa/hermes-brain` was found pointing at `cx/gpt-5.6-sol-high`, **an id that does not
exist**: the Codex tier failed instantly on every call and was silently skipped, so the owner's
Claude → Codex → GLM cascade had been running as Claude → GLM. Nothing looked broken.

```bash
set -a; source ~/.nexalance/omniroute-cloud.env; set +a
node nexa/check/combo-models.mjs
```

A dead tier is invisible from the outside — the combo still answers, it just quietly lost a layer of
redundancy. Never write a model id into a combo without confirming it appears in `GET /v1/models`.

## Golden rules

1. **Never edit an upstream file on `nexalance`.** Put the edit in `patches/` (or `new/` for net-new).
   The guard (`check/pristine-base.mjs`) enforces this.
2. **Never commit from an APPLIED tree.** `build.mjs` auto-restores; if you ran `apply.mjs` by hand,
   run `restore.mjs` before committing.
3. **`npm run dev` is BANNED** (OOM). Deploy is the production standalone via `build.mjs` + launchd.

Full workflow, invariants, re-cut recipe, and the deploy/rollback runbook: the **`nexa-overlay`
skill** (`nexa/skill/nexa-overlay/`, auto-installed to `.claude/` by `setup.mjs`).

Native Agent Bridge routing also requires the normal macOS resolver to use its loopback hosts
entries. The updater rejects enabled routing that bypasses those entries; the native ingress
installer preserves stopped intent and verifies an unchanged-content hosts reload when necessary.
See [native DNS recovery and verification](docs/AGENT-BRIDGE-NATIVE-DNS-RECOVERY-2026-10-02.md)
for the Local coexistence incident, native request evidence and remaining validation limits.
