import { expect } from '@playwright/test';
import { loadApprovalCredentials } from '../config/approvalTransacNumber.js';
import { URLS } from '../config/urls.js';
import runSettings from '../config/runSettings.json' with { type: 'json' };
import { buildAttestation } from '../utils/hmbDataFactory.js';
import { randomDocumentPath } from '../utils/documentPool.js';
import { clickAndWait, fill, gotoWithRetry, waitForPageReady } from '../utils/formActions.js';
import { logger } from '../utils/logger.js';
import { normalizeRenewalCertificateNumber } from '../utils/renewalCertificateStore.js';
import { DocumentUploadComponent } from './DocumentUploadComponent.js';
import { HmbLoginApplyPage } from './HmbLoginApplyPage.js';

export class HmbRenewApplicationPage {
  constructor(page) {
    this.page = page;
    this.documents = new DocumentUploadComponent(page);
    this.loginApplyPage = new HmbLoginApplyPage(page);
  }

  async renew(user, {
    certificateNumber,
    step = async (_name, action) => action(),
  } = {}) {
    const verifiedCertificateNumber = normalizeRenewalCertificateNumber(certificateNumber);
    await step('Generate HMB renewal notification', () => this.generateRenewalNotification(verifiedCertificateNumber));
    await step('Applicant login', () => this.loginApplyPage.login(user));
    await step('Open renewal application', () => this.openRenewalApplication());
    await step('Navigate renewal sections', () => this.navigateRenewalSections());
    const uploaded = await step('Upload renewal documents', () => this.uploadRenewalDocuments());
    await step('Renewal attestation', () => this.completeRenewalAttestation());
    const submitted = await step('Submit renewal application', () => this.submitRenewal());
    const transactionNumber = submitted
      ? await step('Renewal payment', () => this.loginApplyPage.completePayment())
      : 'Not submitted';

    return {
      legalName: user.entityName,
      dbaName: user.dbaName,
      certificateNumber: verifiedCertificateNumber,
      submitted,
      transactionNumber,
      mandatoryDocumentsUploaded: uploaded,
      personnelDocumentsUploaded: 0,
    };
  }

  async generateRenewalNotification(certificateNumber) {
    logger.section('Generate HMB Renewal Notification');
    await gotoWithRetry(this.page, URLS.loginUrl, {
      waitUntil: 'domcontentloaded',
      timeout: runSettings.navigationTimeout,
    });
    await waitForPageReady(this.page);
    const credentials = loadApprovalCredentials();
    await fill(this.page, this.page.getByRole('textbox', { name: /Login Name/i }), credentials.loginName, {
      label: 'Renewal staff Login Name',
    });
    await fill(this.page, this.page.getByRole('textbox', { name: /^Password/i }), credentials.password, {
      label: 'Renewal staff Password',
    });
    await clickAndWait(this.page, this.page.getByRole('link', { name: /^Login$/i }), {
      label: 'Renewal staff Login', timeout: 60000,
    });

    const licensing = this.page.getByRole('link', { name: 'Licensing', exact: true });
    await expect(licensing).toBeVisible({ timeout: runSettings.navigationTimeout });
    await licensing.hover();
    const notification = this.page.getByRole('link', { name: 'Notification', exact: true });
    if (!await notification.isVisible().catch(() => false)) await licensing.click();
    await expect(notification).toBeVisible({ timeout: runSettings.defaultTimeout });
    await notification.hover();
    await clickAndWait(this.page, this.page.getByRole('link', { name: 'Renewal Notification', exact: true }), {
      label: 'Renewal Notification menu', timeout: 60000,
    });

    await this.page.getByRole('radio', { name: 'Single Licensee' }).check();
    const businessUnit = this.page.getByRole('textbox', { name: '-- Choose One --' });
    await businessUnit.click();
    await this.page.getByRole('option', { name: 'Human Milk Bank', exact: true }).click();
    await fill(this.page, this.page.getByRole('textbox', { name: 'Certificate #*' }), certificateNumber, {
      label: 'HMB Certificate Number',
    });

    await this.submitRenewalNotification();
  }

  async submitRenewalNotification() {
    const historyHeading = this.page.getByRole('heading', { name: 'Renewal Notification History', exact: true });
    const historyTable = historyHeading.locator('xpath=following::table[1]');
    await expect(historyTable, 'Renewal Notification History table should be visible before generation')
      .toBeVisible({ timeout: runSettings.navigationTimeout });
    const historyRows = historyTable.getByRole('row');
    const previousRowCount = await historyRows.count();
    const previousLatestRow = previousRowCount > 1
      ? (await historyRows.nth(1).innerText()).replace(/\s+/g, ' ').trim()
      : '';
    const ok = this.page.getByRole('button', { name: 'Ok', exact: true });
    const acceptDialog = (dialog) => {
      logger.info(`Renewal Notification ${dialog.type()} confirmation: ${dialog.message()}`);
      void dialog.accept().catch((error) => logger.warn(`Could not accept renewal confirmation: ${error.message}`));
    };

    this.page.on('dialog', acceptDialog);
    try {
      await this.page.getByRole('button', { name: 'Generate', exact: true }).click({
        timeout: runSettings.actionTimeout,
      });
      await expect.poll(async () => {
        if (await ok.isVisible().catch(() => false)) return 'acknowledgement';
        const rowCount = await historyRows.count().catch(() => 0);
        const latestRow = rowCount > 1
          ? (await historyRows.nth(1).innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
          : '';
        if (rowCount > previousRowCount || (latestRow && latestRow !== previousLatestRow)) return 'history';
        return '';
      }, {
        message: 'Generate should add a Renewal Notification History row or show its acknowledgement',
        timeout: runSettings.navigationTimeout,
      }).not.toBe('');

      if (await ok.isVisible().catch(() => false)) {
        await clickAndWait(this.page, ok, { label: 'Renewal Notification success acknowledgement' });
      } else {
        logger.info('Renewal Notification generation confirmed by a new or updated history row.');
      }
    } finally {
      this.page.off('dialog', acceptDialog);
    }
  }

  async openRenewalApplication() {
    const renewal = this.page.getByText('RNRenew', { exact: true });
    await expect(renewal, 'The HMB applicant dashboard should offer RNRenew').toBeVisible({
      timeout: runSettings.navigationTimeout,
    });
    await clickAndWait(this.page, renewal, { label: 'RNRenew application' });
  }

  async navigateRenewalSections() {
    const firstRequiredDocument = this.page.locator('#mandatoryDoc0-0');
    const additionalInformation = this.page.getByRole('link', {
      name: 'Additional Information', exact: true,
    });

    if (!await additionalInformation.isVisible().catch(() => false)) {
      await clickAndWait(
        this.page,
        this.page.getByRole('button', { name: 'Next', exact: true }),
        { label: 'Renewal preliminary step Next', timeout: runSettings.navigationTimeout },
      );
    }

    await this.loginApplyPage.openApplicationSection(
      'Additional Information',
      [firstRequiredDocument],
      { timeout: runSettings.navigationTimeout },
    );

    for (const id of ['mandatoryDoc0-0', 'mandatoryDoc1-0', 'mandatoryDoc2-0', 'mandatoryDoc3-0']) {
      await expect(this.page.locator(`#${id}`), `Expected renewal mandatory document control #${id}`)
        .toBeVisible({ timeout: runSettings.navigationTimeout });
    }
  }

  async uploadRenewalDocuments() {
    let uploaded = 0;
    for (const id of ['mandatoryDoc0-0', 'mandatoryDoc1-0', 'mandatoryDoc2-0', 'mandatoryDoc3-0']) {
      await clickAndWait(this.page, this.page.locator(`#${id}`), { label: `Renewal document ${id}` });
      await this.documents.uploadVisibleFile(randomDocumentPath(), runSettings.uploadComment);
      uploaded += 1;
    }

    const personnelDocuments = this.page.getByRole('link', { name: 'Documents (0)', exact: true });
    await expect(personnelDocuments.first()).toBeVisible({ timeout: runSettings.navigationTimeout });
    await clickAndWait(this.page, personnelDocuments.first(), { label: 'Renewal personnel document' });
    await this.documents.uploadVisibleFile(randomDocumentPath(), runSettings.uploadComment);
    uploaded += 1;

    await clickAndWait(this.page, this.page.getByRole('button', { name: 'next', exact: true }), {
      label: 'Next renewal personnel document page',
    });
    await expect(personnelDocuments.first()).toBeVisible({ timeout: runSettings.navigationTimeout });
    await clickAndWait(this.page, personnelDocuments.first(), { label: 'Renewal personnel document page 2' });
    await this.documents.uploadVisibleFile(randomDocumentPath(), runSettings.uploadComment);
    uploaded += 1;

    return uploaded;
  }

  async completeRenewalAttestation() {
    const certification = this.page.getByRole('checkbox', { name: 'I, the undersigned, certify' });
    if (!await certification.isVisible().catch(() => false)) {
      const next = this.page.getByRole('button', { name: 'Next', exact: true });
      await clickAndWait(this.page, next, {
        label: 'Renewal attestation Next',
        timeout: runSettings.navigationTimeout,
      });
    }
    await expect(certification, 'Renewal Attestation certification checkbox should be visible')
      .toBeVisible({ timeout: runSettings.navigationTimeout });
    await certification.check();
    await fill(this.page, this.page.getByRole('textbox', { name: 'Operator*' }), buildAttestation().operator, {
      label: 'Renewal Operator',
    });
  }

  async submitRenewal() {
    if (!runSettings.submitApplication) {
      logger.warn('submitApplication=false. Renewal application not submitted.');
      return false;
    }
    await clickAndWait(this.page, this.page.getByRole('button', { name: 'Submit Application', exact: true }), {
      label: 'Submit renewal application',
      timeout: 60000,
    });
    return true;
  }
}
