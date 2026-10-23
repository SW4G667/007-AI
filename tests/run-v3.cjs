'use strict';
const { execFileSync } = require('node:child_process');
const path = require('node:path');
for (const file of ['patch-manager.test.cjs', 'python-core-repair.test.cjs', 'subscriptions-v3.test.cjs', 'imap-v3.test.cjs', 'panel-v3.test.cjs', 'v4-fixes.test.cjs', 'r14-database.test.cjs', 'r15-flows.test.cjs', 'robux-payments-r18.test.cjs', 'plan-public-r18.test.cjs', 'r19-delivery.test.cjs', 'r27-patch.test.cjs', 'r28-storefront.test.cjs', 'r45-transfer.test.cjs', 'r45-hosting.test.cjs', 'r45-publication.test.cjs', 'r45-supervisor.test.cjs', 'r46-flows.test.cjs', 'r47-panels.test.cjs', 'r48-supervisor.test.cjs', 'r49-hosting-control.test.cjs', 'r50-reliability.test.cjs', 'r52-routing.test.cjs', 'r53-control-api.test.cjs', 'r54-plan-info.test.cjs', 'r54-slash-cleanup.test.cjs', 'r54-expiration-retry.test.cjs', 'r54-panel-error.test.cjs', 'r55-panel-runtime.test.cjs', 'r55-central-preservation.test.cjs', 'r55-provisioning.test.cjs', 'r56-shared-restart.test.cjs', 'r56-isolation.test.cjs']) {
  execFileSync(process.execPath, [path.join(__dirname, file)], { stdio: 'inherit' });
}
