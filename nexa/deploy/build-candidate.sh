#!/bin/bash
set -euo pipefail
OUTDIR="$1"
export DATA_DIR="$OUTDIR/build-data"
export MITM_AUTO_RECOVER=false
mkdir -p "$DATA_DIR"
# Production includes the dashboard used to manage native routing and quotas.
unset OMNIROUTE_BUILD_BACKEND_ONLY OMNIROUTE_BUILD_PROFILE OMNIROUTE_SKIP_STANDALONE
npx --no-install fumadocs-mdx
npm run typecheck:core
node --import tsx/esm --test --test-concurrency=1 tests/unit/nexa-google-account-health.test.ts tests/unit/nexa-google-terms-account.test.ts tests/unit/nexa-google-terms-chat-combo.test.ts tests/unit/nexa-google-terms-probes.test.ts tests/unit/nexa-google-terms-stop-routing.test.ts tests/unit/nexa-google-account-routing.test.ts tests/unit/nexa-google-quota-token-refresh.test.ts tests/unit/nexa-model-test-connection.test.ts tests/unit/model-test-route.test.ts tests/unit/model-test-runner.test.ts tests/unit/probe-testall-isolation.test.ts tests/unit/token-refresh-serialized-stale-rotation.test.ts
node --test --test-concurrency=1 nexa/deploy/bootstrap-launchdaemon.test.mjs nexa/deploy/native-ingress.test.mjs nexa/deploy/ensure-free-space.test.mjs nexa/deploy/stop-owned-bridge.test.mjs nexa/deploy/run-bounded-build.test.mjs nexa/deploy/bridge-gate.test.mjs nexa/deploy/dashboard-gate.test.mjs nexa/deploy/build-candidate.test.mjs nexa/deploy/tsc-ratchet.test.mjs nexa/deploy/smoke-package-migrations.test.mjs nexa/deploy/package-install.test.mjs tests/unit/deployment-policy.test.mjs
python3 nexa/deploy/snapshot-local.test.py
python3 nexa/deploy/compressed-database.test.py
node scripts/check/check-tsc-ratchet.mjs --ratchet | tee "$OUTDIR/tsc-ratchet.log"
if grep -q 'tscErrors=SKIP' "$OUTDIR/tsc-ratchet.log" || ! grep -Eq '^tscErrors=[0-9]+$' "$OUTDIR/tsc-ratchet.log"; then
  printf '%s\n' 'TypeScript ratchet did not complete; production build blocked.' >&2
  exit 1
fi
node nexa/deploy/run-bridge-tests.mjs
node --import tsx/esm --import ./open-sse/utils/setupPolyfill.ts --import ./tests/_setup/isolateDataDir.ts --test --test-concurrency=1 \
  tests/integration/services/cliproxy-coexistence.test.ts \
  tests/integration/services/route-guard-services.int.test.ts
node --import tsx/esm --test --test-concurrency=1 tests/unit/chatcore-upstream-body.test.ts tests/unit/model-family-fallback-notation.test.ts tests/unit/claude-code-obfuscation.test.ts tests/unit/claude-native-passthrough-tools.test.ts tests/unit/claude-code-tool-casing-identity-echo.test.ts tests/unit/claude-codex-identity-version-sync.test.ts
node --import tsx/esm --test --test-concurrency=1 tests/unit/traffic-inspector-event-stream.test.ts tests/unit/security/audit-remediation.test.ts tests/unit/security/audit-remediation-guards.test.ts tests/unit/provider-validation-ssrf-guard.test.ts tests/unit/combo-diagnostics-trace.test.ts tests/unit/idempotency-fusion-collision.test.ts
npm run build:release
node nexa/deploy/dashboard-gate.mjs dist/.build/next
npm run build:cli-api
npm run build:cli
OMNIROUTE_ALLOW_CANARY_BUILD=1 npm run check:pack-artifact
mkdir "$OUTDIR/unsealed"
/usr/local/bin/node /usr/local/lib/node_modules/npm/bin/npm-cli.js pack --pack-destination "$OUTDIR/unsealed"
node nexa/deploy/publication-lock.mjs "$PWD" /usr/local/lib/node_modules/npm/package.json "$OUTDIR/publication-lock"
PACKAGE_VERSION="$(node -p 'require("./package.json").version')"
python3 nexa/deploy/seal-package.py "$OUTDIR/unsealed/omniroute-$PACKAGE_VERSION.tgz" \
  package-lock.json "$OUTDIR/publication-lock/npm-shrinkwrap.json" \
  "$OUTDIR/omniroute-$PACKAGE_VERSION.tgz" \
  --effective-edges "$OUTDIR/publication-lock/effective-edges.json"
