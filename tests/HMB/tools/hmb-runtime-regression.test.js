import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { HmbApproveApplicationPage } from '../pages/HmbApproveApplicationPage.js';
import { HmbLoginApplyPage } from '../pages/HmbLoginApplyPage.js';
import { HmbRenewApplicationPage } from '../pages/HmbRenewApplicationPage.js';
import { DocumentUploadComponent } from '../pages/DocumentUploadComponent.js';
import runSettings from '../config/runSettings.json' with { type: 'json' };
import { check, clearBlockingOverlay, fill, gotoWithRetry, waitAfterAction } from '../utils/formActions.js';
import { loadLoginApplyUser, registeredUserPath, saveRegisteredUser } from '../utils/userStore.js';
import { loadApprovalTransaction, saveApplicationTransaction } from '../utils/transactionStore.js';
import {
  loadRenewalCertificateNumber,
  normalizeRenewalCertificateNumber,
  saveRenewalCertificateNumber,
} from '../utils/renewalCertificateStore.js';

test('HMB stores registered accounts separately for each browser project', () => {
  const chromiumPath = registeredUserPath('chromium');
  const edgePath = registeredUserPath('msedge');

  assert.notEqual(chromiumPath, edgePath);
  assert.equal(path.dirname(chromiumPath), path.dirname(edgePath));
  assert.match(path.basename(chromiumPath), /\.chromium\.json$/);
  assert.match(path.basename(edgePath), /\.msedge\.json$/);
});

test('HMB keeps standalone Apply and Approval inputs separate from E2E handoffs', async (t) => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'hmb-handoff-'));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const testInfo = { project: { name: 'chromium' } };
  const env = {
    HMB_FLOW_RUN_ID: 'current-run',
    HMB_FLOW_REPEAT: '0',
    HMB_LOGIN_SOURCE: 'current-run',
    HMB_REGISTRATION_PATH: path.join(tempDir, 'registration.json'),
    HMB_TRANSACTION_SOURCE: 'current-run',
    HMB_TRANSACTION_PATH: path.join(tempDir, 'transaction.json'),
  };
  const standaloneCredentials = { loginName: 'configured-user', password: 'configured-password' };
  const standaloneTransactionNumber = '9001';
  const currentUser = {
    loginName: 'registered-user',
    password: 'registered-password',
    entityName: 'Current Entity',
  };

  await assert.rejects(
    () => loadLoginApplyUser(testInfo, { env, standaloneCredentials }),
    /Script 01 did not save a readable registration handoff/,
  );
  assert.throws(
    () => loadApprovalTransaction(testInfo, { env, standaloneTransactionNumber }),
    /Script 02 did not save a valid HMB transaction/,
  );

  await saveRegisteredUser(currentUser, testInfo, { env });
  assert.deepEqual(
    await loadLoginApplyUser(testInfo, { env, standaloneCredentials }),
    { user: currentUser, freshRegistration: true },
  );
  saveApplicationTransaction({ submitted: true, transactionNumber: '9002' }, currentUser, testInfo, { env });
  const approval = loadApprovalTransaction(testInfo, { env, standaloneTransactionNumber });
  assert.equal(approval.transactionNumber, '9002');
  assert.equal(approval.entityName, currentUser.entityName);

  const renewalEnv = {
    ...env,
    HMB_TRANSACTION_PHASE: 'renewal',
    HMB_TRANSACTION_PATH: path.join(tempDir, 'renewal-transaction.json'),
  };
  saveApplicationTransaction({ submitted: true, transactionNumber: '9003' }, currentUser, testInfo, { env: renewalEnv });
  const renewalApproval = loadApprovalTransaction(testInfo, { env: renewalEnv, standaloneTransactionNumber });
  assert.equal(renewalApproval.transactionNumber, '9003');
  assert.equal(renewalApproval.phase, 'renewal');
  assert.equal(renewalApproval.baseUrl, 'http://172.16.3.2/ALiSNJDOH2TESTING11.4.43.02/LoginNJ.aspx');
  assert.throws(
    () => loadApprovalTransaction(testInfo, { env: { ...renewalEnv, HMB_TRANSACTION_PHASE: 'initial' } }),
    /transaction handoff is stale/,
  );

  const nextRepeatEnv = { ...env, HMB_FLOW_REPEAT: '1' };
  await assert.rejects(
    () => loadLoginApplyUser(testInfo, { env: nextRepeatEnv, standaloneCredentials }),
    /belongs to a different HMB run/,
  );
  assert.throws(
    () => loadApprovalTransaction(testInfo, { env: nextRepeatEnv, standaloneTransactionNumber }),
    /transaction handoff is stale/,
  );

  const standaloneEnv = { ...env, HMB_LOGIN_SOURCE: 'standalone', HMB_TRANSACTION_SOURCE: 'standalone' };
  assert.deepEqual(
    await loadLoginApplyUser(testInfo, { env: standaloneEnv, standaloneCredentials }),
    { user: standaloneCredentials, freshRegistration: false },
  );
  await assert.rejects(
    () => loadLoginApplyUser(testInfo, {
      env: standaloneEnv,
      standaloneCredentials: { loginName: 'configured-user' },
    }),
    /LoginCredentials.js must provide both loginName and password/,
  );
  assert.equal(
    loadApprovalTransaction(testInfo, { env: standaloneEnv, standaloneTransactionNumber }).transactionNumber,
    standaloneTransactionNumber,
  );
  assert.equal(loadApprovalTransaction(testInfo, {
    env: { ...standaloneEnv, HMB_TRANSACTION_NUMBER: '2733' },
    standaloneTransactionNumber,
  }).transactionNumber, '2733');
});

test('HMB CLI credential override replaces the complete applicant pair only for existing users', async () => {
  const testInfo = { project: { name: 'chromium' } };
  const standaloneCredentials = { loginName: 'configured-user', password: 'configured-password' };
  const env = { HMB_APPLICANT_LOGIN_NAME: 'override-user', HMB_APPLICANT_PASSWORD: 'Override@123' };
  assert.deepEqual(await loadLoginApplyUser(testInfo, { env, standaloneCredentials }), {
    user: { loginName: 'override-user', password: 'Override@123' },
    freshRegistration: false,
  });
  await assert.rejects(
    () => loadLoginApplyUser(testInfo, { env: { ...env, HMB_APPLICANT_PASSWORD: undefined }, standaloneCredentials }),
    /applicant override .* must provide both loginName and password/i,
  );
});

test('HMB renewal certificate comes from the initial Work Queue approval handoff', async (t) => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'hmb-renewal-certificate-'));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const testInfo = { project: { name: 'chromium' } };
  const env = {
    HMB_FLOW_RUN_ID: 'renewal-run',
    HMB_FLOW_REPEAT: '0',
    HMB_RENEWAL_CERTIFICATE_PATH: path.join(tempDir, 'renewal-certificate.json'),
  };

  const saved = saveRenewalCertificateNumber('10230', '9002', testInfo, { env });
  assert.equal(saved.certificateNumber, '10230');
  assert.equal(saved.initialTransactionNumber, '9002');
  assert.deepEqual(loadRenewalCertificateNumber(testInfo, { env }), {
    certificateNumber: '10230',
    initialTransactionNumber: '9002',
  });
  assert.throws(
    () => loadRenewalCertificateNumber(testInfo, { env: { ...env, HMB_FLOW_RUN_ID: 'another-run' } }),
    /Certificate # handoff is stale/,
  );
  assert.throws(() => normalizeRenewalCertificateNumber(''), /must contain digits only/);
});

test('HMB captures Certificate # from its named Work Queue column, independent of column position', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const approval = new HmbApproveApplicationPage(page);
  await page.setContent(`
    <table>
      <thead><tr><th>Name</th><th>TXN #</th><th>Application Type</th><th>Certificate #</th></tr></thead>
      <tbody><tr><td>HMB Entity</td><td>6527</td><td>Initial</td><td>10230</td></tr></tbody>
    </table>`);
  const row = page.getByRole('row').nth(1);

  assert.equal(await approval.readCertificateNumberFromRow(row, '6527', { required: true }), '10230');
  await page.setContent(`
    <table><thead><tr><th>TXN #</th><th>Certificate Number</th></tr></thead>
      <tbody><tr><td>6528</td><td></td></tr></tbody></table>`);
  await assert.rejects(
    () => approval.readCertificateNumberFromRow(page.getByRole('row').nth(1), '6528', { required: true }),
    /Certificate # cell is blank for initial transaction 6528/,
  );
});

test('HMB renewal approval randomly selects only Complete or Waived Off for each visible question', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const approval = new HmbApproveApplicationPage(page);
  await page.setContent(`
    <div role="dialog">
      <label>Application Status<select aria-label="Application Status">
        <option value="PEN">Pending</option><option value="APR">Approved</option>
      </select></label>
      <table>
        <tbody>
          <tr><td>Renewal insurance document</td><td><select aria-label="item-status">
            <option value="PEN">Pending</option><option value="COMPLETE">Complete</option>
            <option value="WAIVED">Waived Off</option></select></td></tr>
          <tr><td>Renewal inspection</td><td><select aria-label="item-status">
            <option value="PEN">Pending</option><option value="COMPLETE">Complete</option>
            <option value="WAIVED">Waived Off</option></select></td></tr>
          <tr><td>Renewal fee</td><td><select aria-label="item-status">
            <option value="PEN">Pending</option><option value="COMPLETE" disabled>Complete</option>
            <option value="WAIVED">Waived Off</option></select></td></tr>
        </tbody>
      </table>
      <button type="button" onclick="window.approvalValues = [...document.querySelectorAll('[aria-label=item-status]')].map(select => select.value); this.closest('[role=dialog]').remove()">Save</button>
    </div>`);

  await approval.reviewChecklist({ phase: 'renewal' });
  const values = await page.evaluate(() => window.approvalValues);
  assert.equal(values.length, 3);
  assert.ok(values.every(value => ['COMPLETE', 'WAIVED'].includes(value)));
  assert.equal(values[2], 'WAIVED');
});

test('HMB renewal approval skips Pull when absent and uses it only when enabled on the exact row', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const approval = new HmbApproveApplicationPage(page);

  await page.setContent('<table><tbody><tr><td>Transaction 1001</td></tr></tbody></table>');
  assert.equal(await approval.pullTransactionIfAvailable(page.getByRole('row'), '1001'), false);

  await page.setContent(`<table><tbody><tr><td>Transaction 1002</td><td>
    <button type="button" onclick="this.remove()">Pull</button></td></tr></tbody></table>`);
  assert.equal(await approval.pullTransactionIfAvailable(page.getByRole('row'), '1002'), true);
  assert.equal(await page.getByRole('button', { name: 'Pull' }).count(), 0);
});

test('HMB renewal generation accepts the confirmation and verifies a new history row', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const renewal = new HmbRenewApplicationPage(page);
  await page.setContent(`
    <h2>Renewal Notification History</h2>
    <table>
      <thead><tr><th>Generated On</th><th>Comments</th></tr></thead>
      <tbody><tr><td>Earlier</td><td>Previous notification</td></tr></tbody>
    </table>
    <button type="button" onclick="if (confirm('Generate renewal notice?')) {
      const row = document.createElement('tr');
      row.innerHTML = '<td>Just now</td><td>New renewal notice</td>';
      document.querySelector('tbody').prepend(row);
    }">Generate</button>`);

  await renewal.submitRenewalNotification();
  assert.equal(await page.getByRole('row').count(), 3);
  assert.match(await page.getByRole('row').nth(1).innerText(), /Just now/);
});

test('HMB CLI --list previews each flow and credential source without executing tests', () => {
  const register = '01_RegisterUser.spec.js';
  const apply = '02_LoginApply.spec.js';
  const approve = '03_ApproveApplication.spec.js';
  const renewal = '04_RenewApplication.spec.js';
  const override = ['--LoginName=PreviewApplicant', '--password=Preview@123'];
  const cases = [
    [['--user=new'], [register, apply, approve], 'Approval: transaction from this run'],
    [['--user=existing'], [apply, approve], 'Applicant: config/LoginCredentials.js'],
    [['initial', '--user=new'], [register, apply, approve], 'Approval: transaction from this run'],
    [['initial', '--user=existing'], [apply, approve], 'Applicant: config/LoginCredentials.js'],
    [['initial', '--apply'], [apply], 'Applicant: config/LoginCredentials.js'],
    [['initial', '--regapply'], [register, apply]],
    [['ren', '--user=new'], [register, apply, approve, renewal, approve], 'Renewal: generate notification'],
    [['ren', '--user=existing'], [apply, approve, renewal, approve], 'Applicant: config/LoginCredentials.js'],
    [['ren', '--apply'], [apply, approve, renewal], 'Applicant: config/LoginCredentials.js'],
    [['ren', '--regapply'], [register, apply, approve, renewal]],
    [['--user=existing', ...override], [apply, approve], 'Applicant: command-line override'],
    [['--apply'], [apply], 'Applicant: config/LoginCredentials.js'],
    [['--apply', ...override], [apply], 'Applicant: command-line override'],
    [['--regapply'], [register, apply]],
    [['--reg'], [register]],
    [['--approve'], [approve], 'Approval: config/approvalTransacNumber.js'],
    [['--approve', '--TransacNum=2733'], [approve], 'Approval: command-line transaction (2733)'],
    [['--approve', '--transaction=12345'], [approve], 'Approval: command-line transaction'],
    [['--spec=register'], [register]],
  ];
  for (const [args, specs, source] of cases) {
    const result = previewHmb(args);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.split(/\r?\n/).includes(`HMB serial flow: ${specs.join(' -> ')}`), result.stdout);
    assert.deepEqual([...result.stdout.matchAll(/^\s+\[chromium\].*?(\d{2}_\w+\.spec\.js):/gm)]
      .map(match => match[1]), [...new Set(specs)]);
    if (source) assert.ok(result.stdout.includes(source), result.stdout);
    assert.doesNotMatch(result.stdout + result.stderr, /PreviewApplicant|Preview@123/);
  }
});

test('HMB CLI --list rejects ambiguous modes, wrong credentials and unsafe approval repeats', () => {
  const cases = [
    [['--user=unknown'], /--user must be new or existing/],
    [['--user=existing', '--apply'], /Choose one HMB mode/],
    [['initial', 'ren', '--user=new'], /Choose one HMB workflow/],
    [['ren', '--reg'], /registration-only shortcut/],
    [['--reg', '--approve'], /Choose one HMB mode/],
    [['--regapply', '--spec=apply'], /Do not combine an HMB mode/],
    [['--user=new', '--LoginName=PreviewApplicant', '--password=Preview@123'], /require --user=existing or --apply/],
    [['--apply', '--LoginName=PreviewApplicant'], /must provide both loginName and password/],
    [['--approve', '--repeat-each=2'], /must target one project and one repeat/],
    [['--approve', '--TransacNum=ABC'], /must contain digits only/],
    [['--approve', '--TransacNum='], /--TransacNum requires a transaction number/],
    [['--approve', '--TransacNum=2733', '--transaction=12345'], /Provide only one transaction number override/],
    [['--user=existing', '--TransacNum=2733'], /uses the transaction captured by Script 02/],
    [['--apply', '--TransacNum=2733'], /only be used with standalone approval/],
  ];
  for (const [args, message] of cases) {
    const result = previewHmb(args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stdout, /Listing tests/);
  }
});

function previewHmb(args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key)));
  const result = spawnSync(process.execPath, ['scripts/run-hmb.mjs', ...args, '--project=chromium', '--list'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  });
  assert.ifError(result.error);
  return result;
}

test('HMB retries initial navigation after a transient network change', async () => {
  let attempts = 0;
  const delays = [];
  const page = {
    async goto() {
      attempts += 1;
      if (attempts === 1) throw new Error('page.goto: net::ERR_NETWORK_CHANGED');
    },
    async waitForTimeout(delay) {
      delays.push(delay);
    },
  };

  await gotoWithRetry(page, 'http://hmb.test/LoginNJ.aspx');

  assert.equal(attempts, 2);
  assert.deepEqual(delays, [1000]);
});

test('HMB gives a clear error after bounded transient navigation retries', async () => {
  let attempts = 0;
  const delays = [];
  const page = {
    async goto() {
      attempts += 1;
      throw new Error('page.goto: net::ERR_NETWORK_CHANGED');
    },
    async waitForTimeout(delay) {
      delays.push(delay);
    },
  };

  await assert.rejects(
    () => gotoWithRetry(page, 'http://hmb.test/LoginNJ.aspx'),
    /Navigation to http:\/\/hmb\.test\/LoginNJ\.aspx failed after 3 attempts.*ERR_NETWORK_CHANGED/,
  );
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [1000, 2000]);
});

test('HMB application entry waits for the delayed Angular list-item menu', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  const application = new HmbLoginApplyPage(page);
  await page.setContent('<main><ul id="dashboard-menu"></ul></main>');

  await page.evaluate(() => {
    setTimeout(() => {
      document.querySelector('#dashboard-menu').innerHTML = `
        <li id="apply"><span>NL</span><span>Apply for RA-HMB</span></li>`;
      document.querySelector('#apply').addEventListener('click', () => {
        document.querySelector('main').innerHTML = '<label><input type="radio"> Initial Registration</label>';
      });
    }, 250);
  });

  await application.openApplication();
  assert.equal(await page.getByRole('radio', { name: /Initial Registration/i }).isVisible(), true);
});

test('HMB application entry retains semantic link support', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  const application = new HmbLoginApplyPage(page);
  await page.setContent(`
    <a href="#apply">Apply for RA-HMB</a>
    <script>document.querySelector('a').addEventListener('click', () => {
      document.body.innerHTML = '<label><input type="radio"> Initial Registration</label>';
    });</script>`);

  await application.openApplication();
  assert.equal(await page.getByRole('radio', { name: /Initial Registration/i }).isVisible(), true);
});

test('HMB fresh registration skips pending-application probes', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  await page.setContent('<a href="#apply">Apply for RA-HMB</a>');
  const application = new HmbLoginApplyPage(page);
  const requestedActions = [];
  const portalAction = application.portalAction.bind(application);
  application.portalAction = async (name, options) => {
    requestedActions.push(name);
    return portalAction(name, options);
  };
  application.isApplicationScreenVisible = async () => true;

  await application.openApplication({ freshRegistration: true });

  assert.equal(requestedActions.length, 1);
});

test('HMB opens named application sections instead of relying on page-wide Next order', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  const application = new HmbLoginApplyPage(page);
  await page.setContent(`
    <main>
      <a href="#address">Address Information</a>
      <a href="#owner">Owner, Director and Personnel</a>
      <button>Next</button><button>Next</button>
      <p>Please review Information for accuracy.</p>
    </main>
    <script>
      document.querySelector('a[href="#owner"]').addEventListener('click', () => {
        document.querySelector('main').innerHTML = '<section id="divOwnershipInfo"><a>Add</a></section>';
      });
    </script>`);

  const owner = page.locator('#divOwnershipInfo');
  await application.openApplicationSection('Owner, Director and Personnel', owner, { timeout: 5000 });
  assert.equal(await owner.isVisible(), true);
});

test('HMB resumes the current Angular grid application when no Continue link is rendered', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  const application = new HmbLoginApplyPage(page);
  await page.setContent(`
    <main>
      <li id="pending-menu">View Pending Online Application(s)</li>
      <div role="row" id="incomplete">Initial Registration and Accreditation by Deemed Status — Incomplete</div>
    </main>
    <script>
      document.querySelector('#incomplete').addEventListener('click', () => {
        document.querySelector('main').innerHTML = '<label><input type="radio"> Initial Registration</label>';
      });
    </script>`);

  await application.openPendingApplication();
  assert.equal(await page.getByRole('radio', { name: /Initial Registration/i }).isVisible(), true);
});

test('HMB keeps Ownership and Personnel dialogs isolated when both Angular modals are present', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  const application = new HmbLoginApplyPage(page);
  await page.setContent(`
    <div role="dialog"><ownership-details><input aria-label="Last Name"><button>Save</button></ownership-details></div>
    <div role="dialog"><agency-personnel-detail><input aria-label="Last Name"><input type="radio" aria-label="HMB ADMINISTRATOR"><button>Save</button></agency-personnel-detail></div>`);

  const owner = await application.visibleOwnershipDialog();
  const personnel = await application.visiblePersonnelDialog();

  assert.equal(await owner.evaluate((element) => element.tagName), 'OWNERSHIP-DETAILS');
  assert.equal(await personnel.evaluate((element) => element.tagName), 'AGENCY-PERSONNEL-DETAIL');
  assert.equal(await personnel.getByRole('radio', { name: 'HMB ADMINISTRATOR' }).isVisible(), true);
});

test('HMB stops mandatory uploads when the application advances to Attestation', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  const application = new HmbLoginApplyPage(page);
  await page.setContent(`
    <main>
      <section id="MandatoryDocument">
        <a id="mandatoryDoc0-0">Documents (0)</a>
        <a id="mandatoryDoc1-0">Documents (0)</a>
      </section>
    </main>`);

  const uploadedIds = [];
  application.documents.uploadFromLink = async (link) => {
    const id = await link.getAttribute('id');
    uploadedIds.push(id);
    if (id === 'mandatoryDoc1-0') {
      await page.locator('main').evaluate((element) => {
        element.innerHTML = '<h2>Attestation</h2>';
      });
    } else {
      await link.evaluate((element) => { element.textContent = 'Documents (1)'; });
    }
  };

  const uploaded = await application.uploadMandatoryDocuments();

  assert.equal(uploaded, 2);
  assert.deepEqual(uploadedIds, ['mandatoryDoc0-0', 'mandatoryDoc1-0']);
  assert.equal(await application.isAttestationPageVisible(), true);
});

test('HMB waits for asynchronously rendered mandatory rows and finds them without legacy IDs', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  await page.setContent(`
    <main>
      <h2>Mandatory Required Document(S)</h2>
      <table><tbody id="documents"></tbody></table>
      <div><span id="page">Page 1 of 2</span><button id="next" aria-label="next">next</button></div>
    </main>
    <script>
      const renderRows = (first, last) => {
        document.querySelector('#documents').innerHTML = Array.from({ length: last - first + 1 }, (_, index) => {
          const item = first + index;
          return '<tr><td>' + item + '</td><td>RA-HMB</td><td>Document ' + item + '</td><td><a href="#upload">Documents (0)</a></td></tr>';
        }).join('');
      };
      setTimeout(() => renderRows(1, 5), 150);
      document.querySelector('#next').addEventListener('click', () => {
        setTimeout(() => {
          renderRows(6, 7);
          document.querySelector('#page').textContent = 'Page 2 of 2';
        }, 200);
      });
    </script>`);

  const application = new HmbLoginApplyPage(page);
  const firstDocument = await application.ensureMandatoryDocumentLink('mandatoryDoc0-0');
  assert.equal(await firstDocument.innerText(), 'Documents (0)');

  const sixthDocument = await application.ensureMandatoryDocumentLink('mandatoryDoc5-0');
  assert.equal(await sixthDocument.innerText(), 'Documents (0)');
  assert.equal(await page.getByText('Page 2 of 2').isVisible(), true);
});

test('HMB mandatory paging never clicks unrelated page-wide controls', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  const application = new HmbLoginApplyPage(page);
  await page.setContent(`
    <main>
      <button id="unrelated-next">Next</button>
      <script>
        window.unrelatedClicks = 0;
        document.querySelector('#unrelated-next').addEventListener('click', () => window.unrelatedClicks += 1);
      </script>
    </main>`);

  assert.equal(await application.clickMandatoryPager('next'), false);
  assert.equal(await page.evaluate(() => window.unrelatedClicks), 0);
});

test('HMB recovers a resumed application through Additional Information before Attestation', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  const application = new HmbLoginApplyPage(page);
  application.resumedPendingApplication = true;
  await page.setContent(`
    <main>
      <nav>
        <a id="owner" href="#owner">Owner, Director and Personnel</a>
        <a id="additional" href="#additional">Additional Information</a>
        <a id="attestation" href="#attestation">Attestation</a>
      </nav>
      <section id="content"></section>
    </main>
    <script>
      document.querySelector('#owner').addEventListener('click', () => {
        document.querySelector('#content').innerHTML = '<button>Back</button><button>Next</button><button>Reset</button>';
      });
      document.querySelector('#additional').addEventListener('click', () => {
        if (!confirm('You have unsaved changes.\\n\\nClick OK to discard the changes and continue on next page, or Cancel to stay on current page.')) return;
        document.querySelector('#content').innerHTML = '<h2>Mandatory Required Document(S)</h2><table><tbody><tr><td>1</td><td>Document</td><td><a href="#upload">Documents (0)</a></td></tr></tbody></table>';
      });
    </script>`);

  await application.fillOwnerDirectorPersonnel();

  assert.equal(await application.isMandatoryDocumentsPageVisible(), true);
  assert.equal(application.personnelDocumentsUploaded, 0);
});

test('HMB fails when the fee service rejects lookup and payment action is absent', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  await page.route('**/FeeDetail', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: `<h1>Fee Detail</h1><script>
      fetch('/api/Common/GetApplicationFee', { method: 'POST' });
    </script>`,
  }));
  await page.route('**/GetApplicationFee', (route) => route.fulfill({
    status: 404,
    contentType: 'application/json',
    body: '{"error":"not found"}',
  }));
  await page.setContent('<h1>Submitted</h1>');

  const application = new HmbLoginApplyPage(page);
  await assert.rejects(
    () => application.completePayment({ required: true }),
    /GetApplicationFee returned HTTP 404/,
  );
});

test('HMB retries transient Fee Detail API failures and continues when payment becomes available', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  let feeLookupAttempts = 0;
  await page.route('**/FeeDetail', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: `<h1>Fee Detail</h1><script>
      fetch('/api/Common/GetApplicationFee', { method: 'POST' }).then((response) => {
        if (response.ok) document.body.insertAdjacentHTML('beforeend', '<button>Submit Application and Pay By Credit Card</button>');
      });
    </script>`,
  }));
  await page.route('**/GetApplicationFee', async (route) => {
    feeLookupAttempts += 1;
    await route.fulfill({
      status: feeLookupAttempts === 1 ? 500 : 200,
      contentType: 'application/json',
      body: feeLookupAttempts === 1 ? '{"error":"temporary"}' : '{}',
    });
  });
  await page.setContent('<h1>Submitted</h1>');

  const application = new HmbLoginApplyPage(page);
  application.captureTransactionNumber = async () => '12345';
  const transaction = await application.completePayment({ required: true });

  assert.equal(transaction, '12345');
  assert.equal(feeLookupAttempts, 2);
});

test('HMB reports persistent Fee Detail API 500 responses with actionable diagnostics', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  let feeLookupAttempts = 0;
  await page.route('**/FeeDetail', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: `<h1>Fee Detail</h1><script>
      fetch('/api/Common/GetApplicationFee', { method: 'POST' });
    </script>`,
  }));
  await page.route('**/GetApplicationFee', async (route) => {
    feeLookupAttempts += 1;
    await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"temporary"}' });
  });
  await page.setContent('<h1>Submitted</h1>');

  const application = new HmbLoginApplyPage(page);
  const expectedAttempts = Math.min(10, Math.max(0, Math.floor(Number(runSettings.paymentApiRetries) || 0))) + 1;
  await assert.rejects(
    () => application.completePayment({ required: true }),
    (error) => {
      assert.match(
        error.message,
        new RegExp(`GetApplicationFee returned HTTP 500 after ${expectedAttempts} attempts.*fee service kept returning a retryable error`, 's'),
      );
      return true;
    },
  );
  assert.equal(feeLookupAttempts, expectedAttempts);
});

test('HMB fails when payment click has no transaction confirmation', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  await page.route('**/FeeDetail', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: '<h1>Fee Detail</h1><button>Submit Application and Pay By Credit Card</button>',
  }));
  await page.setContent('<h1>Submitted</h1>');

  const application = new HmbLoginApplyPage(page);
  application.captureTransactionNumber = async () => 'Not captured';
  await assert.rejects(
    () => application.completePayment({ required: true }),
    /no transaction or receipt confirmation was found/,
  );
});

test('HMB waits for all loading overlays, including one matching multiple selectors', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`
    <div id="overlay" class="blockUI blockOverlay">Saving</div>
    <div class="k-loading-mask">Refreshing</div>`);
  await page.evaluate(() => {
    window.completedLoads = 0;
    [document.querySelector('#overlay'), document.querySelector('.k-loading-mask')].forEach((element, index) => {
      setTimeout(() => {
        element.hidden = true;
        window.completedLoads += 1;
      }, 100 + index * 300);
    });
  });

  await clearBlockingOverlay(page);
  assert.equal(await page.evaluate(() => window.completedLoads), 2);
  assert.equal(await page.locator('#overlay').evaluate((element) => element.style.pointerEvents), '');
});

test('HMB readiness waits for a postback without blocking on Angular background timers', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<p>Loading form</p>');
  await page.evaluate(() => {
    window.postbackPending = true;
    window.angularStable = false;
    window.Sys = { WebForms: { PageRequestManager: { getInstance: () => ({
      get_isInAsyncPostBack: () => window.postbackPending,
    }) } } };
    window.getAllAngularTestabilities = () => [{ isStable: () => window.angularStable }];
    setTimeout(() => { window.postbackPending = false; }, 400);
  });

  await waitAfterAction(page);
  assert.deepEqual(await page.evaluate(() => [window.postbackPending, window.angularStable]), [false, false]);
});

test('HMB fill still waits for a disabled field to become editable', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<input aria-label="Contact" disabled>');
  await page.evaluate(() => {
    setTimeout(() => { document.querySelector('input').disabled = false; }, 300);
  });

  await fill(page, page.getByRole('textbox', { name: 'Contact' }), 'Updated contact');
  assert.equal(await page.getByRole('textbox', { name: 'Contact' }).inputValue(), 'Updated contact');
});

test('HMB selects a covered Material radio through its associated label fallback', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`
    <mat-radio-button style="display:block;position:relative">
      <input id="role" type="radio" style="position:absolute;left:0;top:0">
      <div class="mat-mdc-radio-touch-target" style="position:relative;background:white;width:40px;height:40px"></div>
      <label for="role"><label>Administrator</label></label>
    </mat-radio-button>`);

  await check(page, page.getByRole('radio', { name: 'Administrator' }), { timeout: 1500 });
  assert.equal(await page.getByRole('radio', { name: 'Administrator' }).isChecked(), true);
});

for (const deferredInput of [false, true]) {
  test(`HMB uploads through ${deferredInput ? 'a file chooser when required' : 'an existing file input directly'}`, async (t) => {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    let chooserEvents = 0;
    page.on('filechooser', () => { chooserEvents += 1; });
    await page.setContent(`
      <div role="dialog">
        <h2>Upload document</h2><a href="#add">Add</a>
        ${deferredInput ? '' : '<input type="file" hidden>'}
        <button id="file">file</button>
        <input aria-label="Comments">
        <button id="upload">Upload</button><button id="close">Close</button>
      </div>
      <script>
        document.querySelector('#file').onclick = () => {
          const input = document.createElement('input');
          input.type = 'file';
          input.hidden = true;
          document.querySelector('[role="dialog"]').append(input);
          input.click();
        };
        document.querySelector('#upload').onclick = () => {
          window.uploaded = {
            file: document.querySelector('input[type="file"]').files[0].name,
            comment: document.querySelector('input[aria-label="Comments"]').value,
          };
        };
        document.querySelector('#close').onclick = () => document.querySelector('[role="dialog"]').remove();
      </script>`);

    await new DocumentUploadComponent(page).uploadVisibleFile(
      fileURLToPath(new URL('../Documents/Text1.doc', import.meta.url)), 'Upload verification',
    );
    assert.deepEqual(await page.evaluate(() => window.uploaded), { file: 'Text1.doc', comment: 'Upload verification' });
    assert.equal(chooserEvents, deferredInput ? 1 : 0);
    assert.equal(await page.getByRole('dialog').count(), 0);
  });
}
