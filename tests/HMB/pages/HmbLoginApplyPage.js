import { expect } from '@playwright/test';
import { HMB_DATA } from '../config/editableData.js';
import { URLS } from '../config/urls.js';
import runSettings from '../config/runSettings.json' with { type: 'json' };
import { randomDocumentPath } from '../utils/documentPool.js';
import { readEntityNames } from '../utils/entityNames.js';
import {
  buildAddressInformation,
  buildApplicant,
  buildAttestation,
  buildAuthorizedLocation,
  buildOwner,
  expandPersonnelEntries,
} from '../utils/hmbDataFactory.js';
import {
  check,
  checkIfVisible,
  click,
  clickAndWait,
  fill,
  fillIfVisible,
  firstVisible,
  gotoWithRetry,
  select,
  selectIfVisible,
  visibleDialog,
  waitAfterAction,
  waitForPageReady,
} from '../utils/formActions.js';
import { logger } from '../utils/logger.js';
import { DocumentUploadComponent } from './DocumentUploadComponent.js';

class EmptyApplicationSectionError extends Error {
  constructor(sectionName) {
    super(
      `ALiS opened the ${sectionName} tab but returned an empty section shell (no form fields or Add control). `
      + 'This is a portal response/state issue, not a locator failure.',
    );
    this.name = 'EmptyApplicationSectionError';
  }
}

export class HmbLoginApplyPage {
  constructor(page) {
    this.page = page;
    this.documents = new DocumentUploadComponent(page);
    this.resumedPendingApplication = false;
  }

  async loginAndApply(user, {
    step = async (_name, action) => action(),
    freshRegistration = false,
  } = {}) {
    logger.section('Login and Apply for RA-HMB');
    await step('Login', () => this.login(user));
    await step('Open application', () => this.openApplication({ freshRegistration }));
    const entity = await step('Entity Information', () => this.fillEntityInformation());
    await step('Applicant Information', () => this.fillApplicantInformation());
    await step('Address Information', () => this.fillAddressInformation());
    await step('Owner, Director and Personnel', () => this.fillOwnerDirectorPersonnel());
    const mandatoryDocumentsUploaded = await step('Mandatory documents', () => this.uploadMandatoryDocuments());
    await step('Other Authorized Location', () => this.addOtherAuthorizedLocation());
    await step('Open Attestation', () => this.goToAttestation());
    const submitted = await step('Submit application', () => this.submitApplication());
    const transactionNumber = submitted ? await step('Payment', () => this.completePayment()) : 'Not submitted';

    return {
      ...entity,
      submitted,
      transactionNumber,
      personnelDocumentsUploaded: this.personnelDocumentsUploaded,
      mandatoryDocumentsUploaded,
    };
  }

  async login(user, { loginUrl = URLS.loginUrl } = {}) {
    await gotoWithRetry(this.page, loginUrl, {
      waitUntil: 'domcontentloaded',
      timeout: runSettings.navigationTimeout,
    });
    await waitForPageReady(this.page);
    await this.selectHumanMilkBankPortal();
    await fill(this.page, this.page.getByRole('textbox', { name: /Login Name/i }), user.loginName, { label: 'Login Name' });
    await fill(this.page, this.page.getByRole('textbox', { name: /^Password/i }), user.password, { label: 'Password' });
    await clickAndWait(this.page, this.page.getByRole('link', { name: /^Login$/i }), { label: 'Login link', timeout: 60000 });
    await this.throwIfLoginFailed();
  }

  async selectHumanMilkBankPortal() {
    const portal = this.page.getByText('Human Milk Bank', { exact: true });
    if (await portal.first().isVisible().catch(() => false)) {
      await clickAndWait(this.page, portal.first(), { label: 'Human Milk Bank portal' });
    }
  }

  async throwIfLoginFailed() {
    const body = await this.page.locator('body').innerText().catch(() => '');
    if (/invalid login|login failed|incorrect password/i.test(body)) {
      throw new Error(`Login failed: ${body.replace(/\s+/g, ' ').trim().slice(0, 500)}`);
    }
  }

  async openApplication({ freshRegistration = false } = {}) {
    const applyName = HMB_DATA.loginApply.applicationLink;
    const applyLink = await this.portalAction(applyName, { timeout: runSettings.navigationTimeout });
    const pendingLink = freshRegistration
      ? null
      : await this.portalAction('View Pending Online Application(s)', { timeout: 1500 }).catch(() => null);

    const applyHref = await applyLink.getAttribute('href').catch(() => '');
    if (/already started|pending/i.test(decodeURIComponent(applyHref || '')) && pendingLink) {
      await this.openPendingApplication();
      return;
    }

    await clickAndWait(this.page, applyLink, { label: applyName, timeout: 60000 });
    if (await this.isApplicationScreenVisible()) return;

    // Legacy pages return an href that tells us to resume; the current Angular
    // dashboard uses a clickable menu item with no href. In the latter case,
    // allow the application action to decide whether to open/resume the form.
    // A fresh registration may already have an incomplete application on the
    // dashboard. Flow 3 exposed that ALiS can leave Apply selected without
    // opening the wizard, so probe for a resumable application after the Apply
    // action fails even when this run just registered the user.
    const resumedLink = await this.portalAction('View Pending Online Application(s)', { timeout: 1500 }).catch(() => null);
    if (resumedLink) {
      await this.openPendingApplication();
      if (await this.isApplicationScreenVisible()) return;
    }

    throw new Error('Apply for RA-HMB did not open an application or a resumable pending application.');
  }

  async openPendingApplication() {
    logger.info('Pending RA-HMB application found; opening it.');
    this.resumedPendingApplication = true;
    await clickAndWait(this.page, await this.portalAction('View Pending Online Application(s)', { timeout: runSettings.navigationTimeout }), {
      label: 'View Pending Online Application(s)',
      timeout: 60000,
    });

    const continueLink = await this.portalAction('Continue Application', { timeout: 5000 }).catch(() => null);
    if (continueLink) {
      await clickAndWait(this.page, continueLink, { label: 'Continue Application', timeout: 60000 });
      return;
    }

    // ALiS 11.4.41.04 renders in-process applications as Angular grid rows rather
    // than a "Continue Application" link. Selecting the HMB row resumes its form.
    const pendingApplication = await firstVisible(this.pendingApplicationCandidates(), {
      label: 'incomplete RA-HMB application row',
      timeout: runSettings.navigationTimeout,
    });
    await clickAndWait(this.page, pendingApplication, {
      label: 'incomplete RA-HMB application row',
      timeout: 60000,
    });
  }

  pendingApplicationCandidates() {
    const hmbApplication = /Initial Registration and Accreditation/i;
    return [
      this.page.getByRole('row', { name: hmbApplication }).first(),
      this.page.locator('[role="row"], .ag-row, .k-master-row').filter({ hasText: hmbApplication }).first(),
      this.page.getByText(hmbApplication).first(),
    ];
  }

  async isApplicationScreenVisible() {
    const applicationScreen = [
      this.page.getByRole('radio', { name: /Initial Registration|Deemed Status/i }).first(),
      this.page.getByLabel('Ownership Type').first(),
      this.page.locator('#ContactName_PHL, #divOwnershipInfo, cc-ownership-info').first(),
      this.page.getByRole('heading', { name: /Mandatory Required Document|Attestation/i }).first(),
      ...this.applicationSectionCandidates('Entity Information'),
      ...this.applicationSectionCandidates('Address Information'),
      ...this.applicationSectionCandidates('Owner, Director and Personnel'),
    ];
    return Boolean(await firstVisible(applicationScreen, {
      label: 'HMB application content',
      timeout: 1500,
    }).catch(() => null));
  }

  portalActionCandidates(name) {
    const pattern = new RegExp(`^\\s*${escapeRegex(name)}\\s*$`, 'i');
    const exactText = this.page.getByText(pattern);

    return [
      this.page.getByRole('link', { name: pattern }).first(),
      this.page.getByRole('button', { name: pattern }).first(),
      this.page.locator('a, button, [role="link"], [role="button"]').filter({ hasText: pattern }).first(),
      // ALiS 11.4.41.04 renders dashboard actions as Angular list items instead
      // of anchors. Click the owning list item because it owns the handler.
      this.page.locator('li').filter({ has: exactText }).first(),
      exactText.first(),
    ];
  }

  async portalAction(name, { timeout = runSettings.actionTimeout } = {}) {
    return firstVisible(this.portalActionCandidates(name), {
      label: `HMB dashboard action "${name}"`,
      timeout,
    });
  }

  async fillEntityInformation() {
    logger.section('Entity Information');
    const { registrationType, services } = HMB_DATA.loginApply;
    const registrationRadio = await firstVisible([
      this.page.getByRole('radio', { name: /Deemed Status/i }).first(),
      this.page.getByRole('radio', { name: registrationType }).first(),
      this.page.getByRole('radio', { name: /Initial Registration and Accreditation/i }).first(),
    ], { label: 'Registration Type radio', timeout: 15000 }).catch(() => null);

    const entity = await readEntityNames(this.page);
    if (!registrationRadio) {
      logger.info('Entity Information page is already complete or not visible; skipping.');
      return entity;
    }

    await check(this.page, registrationRadio, { label: 'Registration Type radio' });

    for (const service of services) {
      await click(this.page, [
        this.page.locator('span').filter({ hasText: new RegExp(`^\\s*${escapeRegex(service)}\\s*$`, 'i') }),
        this.page.getByText(service, { exact: true }),
      ], { label: `${service} service` });
    }

    await clickAndWait(this.page, this.page.getByRole('button', { name: /^Next$/i }).first(), {
      label: 'Entity Information Next',
      timeout: 60000,
    });
    await this.resumePendingApplicationIfReturnedToDashboard('Entity Information');
    return entity;
  }

  async resumePendingApplicationIfReturnedToDashboard(stage) {
    if (await this.isApplicationScreenVisible()) return;

    const pendingLink = await this.portalAction('View Pending Online Application(s)', { timeout: 3000 }).catch(() => null);
    if (!pendingLink) return;

    logger.info(`${stage} returned to the dashboard; resuming the incomplete RA-HMB application.`);
    await this.openPendingApplication();
    if (!(await this.isApplicationScreenVisible())) {
      throw new Error(`Could not resume the incomplete RA-HMB application after ${stage}.`);
    }
  }

  async fillApplicantInformation() {
    logger.section('Applicant Information');
    const applicant = buildApplicant();
    if (!(await this.page.getByLabel('Ownership Type').isVisible().catch(() => false))) {
      logger.info('Applicant Information page is already complete or not visible; skipping.');
      return;
    }

    await select(this.page, this.page.getByLabel('Ownership Type'), applicant.ownershipType, { label: 'Ownership Type' });
    await fill(this.page, this.page.getByRole('textbox', { name: /^First Name$/i }), applicant.firstName, { label: 'First Name' });
    await fill(this.page, this.page.getByRole('textbox', { name: /^Last Name$/i }), applicant.lastName, { label: 'Last Name' });
    await select(this.page, this.page.getByLabel('Role'), applicant.role, { label: 'Role' });
    await fill(this.page, this.page.getByRole('textbox', { name: /^Email$/i }), HMB_DATA.common.primaryEmail, { label: 'Email' });
    await fill(this.page, this.page.locator('#txtPhone, input[name="txtPhone"]').first(), applicant.phone, { label: 'Applicant Phone' });
    await clickAndWait(this.page, this.page.getByRole('button', { name: /^Next$/i }).nth(1), {
      label: 'Applicant Information Next',
      timeout: 60000,
    });
  }

  async fillAddressInformation() {
    logger.section('Address Information');
    const address = buildAddressInformation();
    const addressFields = this.page.locator('#ContactName_PHL');
    const addressVisible = await addressFields.isVisible().catch(() => false);
    if (!addressVisible && await this.canOpenApplicationSection('Address Information')) {
      await this.openApplicationSection('Address Information', addressFields, { timeout: 60000 });
    }

    if (!(await addressFields.isVisible().catch(() => false))) {
      logger.info('Address Information page is already complete or not visible; skipping.');
      return;
    }

    await fillIfVisible(this.page, this.page.locator('#ContactName_MLG'), address.mailingContactName, { label: 'Mailing Contact Name' });
    await fill(this.page, this.page.locator('#ContactName_PHL'), address.physicalContactName, { label: 'Physical Contact Name' });
    await fill(this.page, this.page.locator('#txtAddress_PHL'), address.physicalAddress, { label: 'Physical Address' });
    await fill(this.page, this.page.locator('#lblApt_PHL'), address.physicalApt, { label: 'Physical Apt' });
    await fill(this.page, this.page.locator('#txtCity_PHL'), address.physicalCity, { label: 'Physical City' });
    await fill(this.page, this.page.locator('#txtZip_PHL'), address.physicalZip, { label: 'Physical Zip' });
    await this.selectAndVerify(this.page.locator('#ddlCounty_PHL'), address.physicalCounty, 'Physical County');
    await fill(this.page, this.page.locator('#txtPrimaryPhone_PHL'), address.physicalPrimaryPhone, { label: 'Physical Primary Phone' });
    await fillIfVisible(this.page, this.page.locator('#txtAlternatePhone_PHL'), address.physicalAlternatePhone, { label: 'Physical Alternate Phone' });
    await fill(this.page, this.page.locator('#txtFax_PHL'), address.physicalFax, { label: 'Physical Fax' });
    await fill(this.page, this.page.locator('#txtPrimaryEmail_PHL'), HMB_DATA.common.primaryEmail, { label: 'Physical Primary Email' });
    await fill(this.page, this.page.locator('#txtAlternateEmail_PHL'), HMB_DATA.common.alternateEmail, { label: 'Physical Alternate Email' });
    await fill(this.page, this.page.getByRole('textbox', { name: 'Web Site URL' }), address.webSiteUrl, { label: 'Website URL' });
    await select(this.page, this.page.locator('#ddlCopy_RAA'), address.copyResidentialAddress, { label: 'Residential Copy From' });
    await fillIfVisible(this.page, this.page.locator('#txtAlternatePhone_RAA'), address.physicalAlternatePhone, {
      label: 'Residential Alternate Phone',
    });
    await clickAndWait(this.page, this.page.getByRole('button', { name: /^Next$/i }).nth(1), {
      label: 'Address Information Next',
      timeout: 60000,
    });
  }

  async fillOwnerDirectorPersonnel() {
    logger.section('Owner, Director and Personnel');
    if (await this.isAttestationPageVisible()) {
      logger.info('Owner/Personnel page is already complete; application is on Attestation.');
      this.personnelDocumentsUploaded = 0;
      return;
    }

    if (await this.isMandatoryDocumentsPageVisible()) {
      logger.info('Owner/Personnel page is already complete; continuing from Mandatory Documents.');
      this.personnelDocumentsUploaded = 0;
      return;
    }

    const ownerSection = this.page.locator('#divOwnershipInfo, cc-ownership-info').first();
    if (!(await ownerSection.isVisible().catch(() => false))
      && await this.canOpenApplicationSection('Owner, Director and Personnel')) {
      try {
        await this.openApplicationSection('Owner, Director and Personnel', ownerSection, { timeout: 60000 });
      } catch (error) {
        if (error instanceof EmptyApplicationSectionError
          && await this.recoverResumedApplicationAtAdditionalInformation('Owner, Director and Personnel')) {
          this.personnelDocumentsUploaded = 0;
          return;
        }
        throw error;
      }
    }

    await this.addOwner();
    this.personnelDocumentsUploaded = await this.addPersonnel();
    await this.goFromPersonnelToMandatoryDocuments();
  }

  async isMandatoryDocumentsPageVisible() {
    return this.page
      .getByRole('heading', { name: /Mandatory Required Document/i })
      .isVisible()
      .catch(() => false);
  }

  async addOwner() {
    if (await this.ownerAlreadyAdded()) {
      logger.info('Ownership row already exists; skipping owner add.');
      return;
    }

    const owner = buildOwner();
    await click(this.page, [
      this.page.locator('#divOwnershipInfo').getByRole('link', { name: /^Add$/i }),
      this.page.locator('cc-ownership-info').getByRole('link', { name: /^Add$/i }),
    ], { label: 'Owner Add link', timeout: 60000 });

    const dialog = await this.visibleOwnershipDialog();
    await fill(this.page, dialog.getByRole('textbox', { name: /^Last Name$/i }), owner.lastName, { label: 'Owner Last Name' });
    await fill(this.page, dialog.getByRole('textbox', { name: /^First Name$/i }), owner.firstName, { label: 'Owner First Name' });
    await fillIfVisible(this.page, dialog.getByRole('textbox', { name: /^Comments$/i }), owner.comments, { label: 'Owner Comments' });
    await fill(this.page, dialog.getByRole('textbox', { name: /^Contact Person$/i }), owner.contactPerson, { label: 'Owner Contact Person' });
    await fill(this.page, dialog.getByRole('textbox', { name: /^Address$/i }), owner.address, { label: 'Owner Address' });
    await fillIfVisible(this.page, dialog.getByRole('textbox', { name: /Suite|Apt|Unit/i }), owner.apt, { label: 'Owner Apt' });
    await fill(this.page, dialog.getByRole('textbox', { name: /^City$/i }), owner.city, { label: 'Owner City' });
    await fill(this.page, dialog.getByRole('textbox', { name: /^Zip$/i }), owner.zip, { label: 'Owner Zip' });
    await selectIfVisible(this.page, dialog.getByLabel('County'), owner.county, { label: 'Owner County' });
    await fill(this.page, dialog.getByRole('textbox', { name: /^Primary Phone #$/i }), owner.primaryPhone, { label: 'Owner Phone' });
    await fillIfVisible(this.page, dialog.getByRole('textbox', { name: /^Alternate Phone #$/i }), owner.alternatePhone, {
      label: 'Owner Alternate Phone',
    });
    await fillIfVisible(this.page, dialog.getByRole('textbox', { name: /^Fax$/i }), owner.fax, { label: 'Owner Fax' });
    await fill(this.page, dialog.getByRole('textbox', { name: /^Primary E-mail$/i }), HMB_DATA.common.primaryEmail, {
      label: 'Owner Primary Email',
    });
    await fill(this.page, dialog.getByRole('textbox', { name: /^Alternate E-mail$/i }), HMB_DATA.common.alternateEmail, {
      label: 'Owner Alternate Email',
    });
    await this.saveDialog(dialog, 'Owner', { requireClose: true });
  }

  applicationSectionCandidates(name) {
    const pattern = new RegExp(`^\\s*${escapeRegex(name)}\\s*$`, 'i');
    const exactText = this.page.getByText(pattern);

    return [
      this.page.getByRole('link', { name: pattern }).first(),
      this.page.getByRole('button', { name: pattern }).first(),
      this.page.locator('a, button, [role="link"], [role="button"]').filter({ hasText: pattern }).first(),
      exactText.first(),
    ];
  }

  async canOpenApplicationSection(name) {
    return Boolean(await firstVisible(this.applicationSectionCandidates(name), {
      label: `HMB application section "${name}"`,
      timeout: 1500,
    }).catch(() => null));
  }

  async openApplicationSection(name, readyCandidates, { timeout = runSettings.actionTimeout } = {}) {
    const ready = await firstVisible(readyCandidates, {
      label: `${name} content`,
      timeout: 1500,
    }).catch(() => null);
    if (ready) return ready;

    const section = await firstVisible(this.applicationSectionCandidates(name), {
      label: `HMB application section "${name}"`,
      timeout,
    });
    await clickAndWait(this.page, section, { label: `${name} section`, timeout });

    const quickReady = await firstVisible(readyCandidates, {
      label: `${name} content`,
      timeout: 3000,
    }).catch(() => null);
    if (quickReady) return quickReady;

    const emptySectionShell = await this.hasEmptyApplicationSectionShell();
    if (emptySectionShell) throw new EmptyApplicationSectionError(name);

    return firstVisible(readyCandidates, { label: `${name} content`, timeout }).catch(async () => {
      const pageText = await this.page.locator('main, body').first().innerText().catch(() => '');
      if (await this.hasEmptyApplicationSectionShell()) throw new EmptyApplicationSectionError(name);

      throw new Error(
        `ALiS did not render ${name} content after selecting its tab. `
        + `Visible page text: ${pageText.replace(/\s+/g, ' ').trim().slice(0, 500)}`,
      );
    });
  }

  async hasEmptyApplicationSectionShell() {
    const main = this.page.locator('main').first();
    const [hasBack, hasNext, hasReset] = await Promise.all([
      main.getByRole('button', { name: /^Back$/i }).first().isVisible().catch(() => false),
      main.getByRole('button', { name: /^Next$/i }).first().isVisible().catch(() => false),
      main.getByRole('button', { name: /^Reset$/i }).first().isVisible().catch(() => false),
    ]);
    const hasNavigationShell = hasBack && hasNext && hasReset;
    const hasSectionContent = await main
      .locator('input, select, textarea, table, [role="grid"], [role="dialog"]')
      .filter({ visible: true })
      .count()
      .then((count) => count > 0)
      .catch(() => false);
    const hasAddControl = await main
      .getByRole('link', { name: /^Add$/i })
      .or(main.getByRole('button', { name: /^Add$/i }))
      .first()
      .isVisible()
      .catch(() => false);

    return hasNavigationShell && !hasSectionContent && !hasAddControl;
  }

  async recoverResumedApplicationAtAdditionalInformation(stage) {
    if (!this.resumedPendingApplication) return false;

    const additionalInformationSection = await firstVisible(this.applicationSectionCandidates('Additional Information'), {
      label: 'Additional Information application section',
      timeout: 3000,
    }).catch(() => null);
    if (!additionalInformationSection) return false;

    logger.warn(`${stage} returned an empty completed-section shell; checking mandatory documents before Attestation.`);
    const dialogHandled = this.page.waitForEvent('dialog', { timeout: 5000 })
      .then(async (dialog) => {
        const message = dialog.message();
        if (!/unsaved changes[\s\S]*discard the changes/i.test(message)) {
          await dialog.dismiss();
          throw new Error(`Unexpected dialog while recovering at Additional Information: ${message}`);
        }
        await dialog.accept();
        logger.info('Accepted the portal confirmation to discard the empty section state.');
        return true;
      })
      .catch((error) => {
        if (error?.name === 'TimeoutError') return false;
        throw error;
      });

    await click(this.page, additionalInformationSection, { label: 'Additional Information section recovery', timeout: 60000 });
    await dialogHandled;
    await waitAfterAction(this.page);
    if (!(await this.isMandatoryDocumentsPageVisible())) return false;

    logger.info('Resumed application recovered at Additional Information.');
    return true;
  }

  async ownerAlreadyAdded() {
    const ownerSection = this.page.locator('#divOwnershipInfo, cc-ownership-info').first();
    if (!(await ownerSection.isVisible().catch(() => false))) return false;

    const text = await ownerSection.innerText().catch(() => '');
    return /MOHDATIF\.JAMAL@OPS1\.ADVANCEDGRC\.COM|1 to \d+ of \d+/i.test(text)
      && !/Please click 'Add' to add a new row\.\s*$/i.test(text.trim());
  }

  async addPersonnel() {
    let uploaded = 0;
    const existingRoleCounts = await this.personnelRoleCounts();
    if ([...existingRoleCounts.values()].some((count) => count > 0)) {
      logger.info('Personnel rows already exist; adding only missing roles and scanning for pending Documents (0).');
    }

    for (const entry of expandPersonnelEntries()) {
      const roleKey = normalizeRole(entry.role);
      const existingCount = existingRoleCounts.get(roleKey) || 0;
      if (existingCount >= entry.occurrence) {
        logger.info(`Personnel already exists: ${entry.role}${entry.occurrence > 1 ? ` #${entry.occurrence}` : ''}. Skipping add.`);
        continue;
      }

      logger.info(`Adding Personnel: ${entry.role}${entry.occurrence > 1 ? ` #${entry.occurrence}` : ''}`);
      await click(this.page, this.personnelAddLink(), { label: 'Personnel Add link', timeout: 60000 });
      const dialog = await this.visiblePersonnelDialog();

      await fill(this.page, dialog.getByRole('textbox', { name: /^Last Name$/i }), entry.lastName, { label: 'Personnel Last Name' });
      await fill(this.page, dialog.getByRole('textbox', { name: /^First Name$/i }), entry.firstName, { label: 'Personnel First Name' });
      await this.checkPersonnelRole(dialog, entry);
      await checkIfVisible(this.page, dialog.getByRole('radio', { name: entry.boardCertified || 'No', exact: true }), {
        label: 'Board Certified option',
      });
      await fill(this.page, dialog.getByRole('textbox', { name: /^Address$/i }), entry.address, { label: 'Personnel Address' });
      await fill(this.page, dialog.getByRole('textbox', { name: /^City$/i }), entry.city, { label: 'Personnel City' });
      await fill(this.page, dialog.getByRole('textbox', { name: /^Zip$/i }), entry.zip, { label: 'Personnel Zip' });
      await fill(this.page, dialog.getByRole('textbox', { name: /^Primary Phone #$/i }), entry.primaryPhone, {
        label: 'Personnel Primary Phone',
      });
      await fillIfVisible(this.page, dialog.getByRole('textbox', { name: /^Alternate Phone #$/i }), entry.alternatePhone, {
        label: 'Personnel Alternate Phone',
      });
      await fill(this.page, dialog.getByRole('textbox', { name: /^Primary E-mail$/i }), HMB_DATA.common.primaryEmail, {
        label: 'Personnel Primary Email',
      });
      await fill(this.page, dialog.getByRole('textbox', { name: /^Alternate E-mail$/i }), HMB_DATA.common.alternateEmail, {
        label: 'Personnel Alternate Email',
      });
      await this.saveDialog(dialog, `Personnel ${entry.role}`, { requireClose: true });
      await this.uploadLatestPersonnelDocument(entry.uploadComment || 'Test');
      existingRoleCounts.set(roleKey, existingCount + 1);
      uploaded += 1;
    }

    return uploaded + await this.uploadPendingPersonnelDocumentsAcrossPages();
  }

  async personnelRoleCounts() {
    const section = this.page.locator('cc-agency-personnel-info');
    const counts = new Map(HMB_DATA.loginApply.personnel.map((entry) => [normalizeRole(entry.role), 0]));
    if (!(await section.isVisible().catch(() => false))) return counts;

    await this.clickPersonnelPager('first').catch(() => false);

    for (let pageIndex = 1; pageIndex <= 5; pageIndex++) {
      const text = normalizeRole(await section.innerText().catch(() => ''));
      for (const entry of HMB_DATA.loginApply.personnel) {
        const roleKey = normalizeRole(entry.role);
        const matches = text.match(new RegExp(escapeRegex(roleKey), 'g')) || [];
        counts.set(roleKey, (counts.get(roleKey) || 0) + matches.length);
      }

      const movedNext = await this.clickPersonnelPager('next');
      if (!movedNext) break;
    }

    await this.clickPersonnelPager('first').catch(() => false);
    return counts;
  }

  async uploadPendingPersonnelDocumentsAcrossPages() {
    let uploaded = 0;
    await this.clickPersonnelPager('first').catch(() => false);

    for (let pageIndex = 1; pageIndex <= 5; pageIndex++) {
      while (await this.pendingPersonnelDocumentLink().isVisible().catch(() => false)) {
        await this.documents.uploadFromLink(this.pendingPersonnelDocumentLink(), randomDocumentPath(), 'Test');
        uploaded += 1;
      }

      const movedNext = await this.clickPersonnelPager('next');
      if (!movedNext) break;
    }

    if (uploaded > 0) {
      logger.info(`Uploaded ${uploaded} pending personnel document(s).`);
    }

    return uploaded;
  }

  pendingPersonnelDocumentLink() {
    return this.page
      .locator('cc-agency-personnel-info a[data-action-type="Document"]')
      .filter({ hasText: /Documents\s*\(\s*0\s*\)/i })
      .first();
  }

  async clickPersonnelPager(action) {
    const scope = this.page.locator('cc-agency-personnel-info');
    const button = await firstVisible([
      scope.getByRole('button', { name: new RegExp(`^${action}$`, 'i') }),
      scope.locator(`button.image-button-${action}, button[aria-label="${action}"], .image-button-${action}`),
    ], { label: `Personnel ${action} pager`, timeout: 1500 }).catch(() => null);

    if (!button) return false;
    if (!(await button.isEnabled().catch(() => false))) return false;

    await clickAndWait(this.page, button, { label: `Personnel ${action} page`, timeout: 60000 });
    return true;
  }

  personnelAddLink() {
    return this.page
      .locator('cc-agency-personnel-info')
      .getByRole('link', { name: /^Add$/i })
      .or(this.page.locator('cc-agency-personnel-info a#custom-add0'))
      .or(this.page.locator('cc-agency-personnel-info a[data-action-type="Add"]'));
  }

  async visibleOwnershipDialog() {
    return this.visibleComponentDialog([
      'ownership-details',
      'cc-ownership-detail',
      '#divOwnershipDetailPopUp',
    ], 'Ownership dialog');
  }

  async visiblePersonnelDialog() {
    return this.visibleComponentDialog([
      'agency-personnel-detail',
      'cc-agency-personnel-detail',
      '#divAgencyPersonnelDetailPopUp',
    ], 'Personnel dialog');
  }

  async visibleComponentDialog(componentSelectors, label) {
    const candidates = componentSelectors.flatMap((selector) => [
      this.page.locator(`[role="dialog"] ${selector}`).first(),
      this.page.locator(`mat-dialog-container ${selector}`).first(),
      this.page.locator(selector).first(),
    ]);

    return firstVisible(candidates, { label, timeout: 30000 });
  }

  async checkPersonnelRole(dialog, entry) {
    const roleByLabel = dialog.getByRole('radio', { name: entry.role, exact: true });
    if (await roleByLabel.isVisible().catch(() => false)) {
      await check(this.page, roleByLabel, { label: `${entry.role} radio` });
      return;
    }

    const roleByPartialLabel = dialog.getByRole('radio', { name: new RegExp(escapeRegex(entry.role), 'i') });
    if (await roleByPartialLabel.isVisible().catch(() => false)) {
      await check(this.page, roleByPartialLabel, { label: `${entry.role} radio` });
      return;
    }

    await check(this.page, dialog.locator(`mat-radio-group[formcontrolname="Role"] input[type="radio"][value="${entry.roleValue}"]`), {
      label: `${entry.role} value radio`,
    });
  }

  async uploadLatestPersonnelDocument(comment = 'Test') {
    const link = this.page
      .locator('cc-agency-personnel-info a[data-action-type="Document"]')
      .filter({ hasText: /Documents\s*\(\s*0\s*\)/i })
      .last();

    await this.documents.uploadFromLink(link, randomDocumentPath(), comment);
  }

  async goFromPersonnelToMandatoryDocuments() {
    await clickAndWait(this.page, [
      this.page.locator('cc-agency-personnel-info button').filter({ hasText: /^Next$/i }).last(),
      this.page.getByRole('button', { name: /^Next$/i }).last(),
    ], { label: 'Personnel Next', timeout: 60000 });
  }

  async uploadMandatoryDocuments() {
    logger.section('Mandatory Required Documents');
    if (await this.isAttestationPageVisible()) {
      logger.info('Mandatory documents are already complete; application is on Attestation.');
      return 0;
    }

    if (!(await this.waitForMandatoryDocumentGrid())) return 0;

    let uploaded = 0;

    for (const doc of HMB_DATA.loginApply.mandatoryDocuments) {
      if (await this.isAttestationPageVisible()) {
        logger.info(`Mandatory document workflow completed after ${uploaded} upload(s); application advanced to Attestation.`);
        break;
      }

      const link = await this.ensureMandatoryDocumentLink(doc.id);
      if (!link) {
        logger.info(`Mandatory document workflow completed after ${uploaded} upload(s); application advanced to Attestation.`);
        break;
      }

      const linkText = await link.innerText().catch(() => '');
      if (!/Documents\s*\(\s*0\s*\)/i.test(linkText)) {
        logger.info(`${doc.id} already has uploaded document(s): ${linkText.trim()}. Skipping.`);
        continue;
      }

      await this.documents.uploadFromLink(link, randomDocumentPath(), runSettings.uploadComment || 'Test12');
      uploaded += 1;

      if (await this.isAttestationPageVisible()) {
        logger.info(`Mandatory document workflow completed after ${uploaded} upload(s); application advanced to Attestation.`);
        break;
      }
    }

    return uploaded;
  }

  async ensureMandatoryDocumentLink(docId) {
    if (!(await this.waitForMandatoryDocumentGrid())) return null;

    for (let attempt = 1; attempt <= 5; attempt++) {
      if (await this.isAttestationPageVisible()) return null;

      const link = await this.findMandatoryDocumentLink(docId);
      if (link) return link;

      if (!(await this.clickMandatoryPager('next'))) break;
    }

    if (await this.isAttestationPageVisible()) return null;

    const rows = await this.page.getByRole('row').allInnerTexts().catch(() => []);

    throw new Error(`Mandatory document link "${docId}" was not found. Visible rows: ${JSON.stringify(rows.slice(0, 12))}`);
  }

  async waitForMandatoryDocumentGrid() {
    if (await this.isAttestationPageVisible()) return false;

    const documentLinks = this.page.getByRole('link', { name: /^Documents\s*\(\s*\d+\s*\)$/i });
    const legacyDocumentLinks = this.page.locator('a[id^="mandatoryDoc"]');
    await firstVisible([documentLinks.first(), legacyDocumentLinks.first()], {
      label: 'mandatory documents section',
      timeout: runSettings.navigationTimeout,
    });

    if (await this.isAttestationPageVisible()) return false;
    await firstVisible([documentLinks.first(), legacyDocumentLinks.first()], {
      label: 'mandatory document rows',
      timeout: runSettings.navigationTimeout,
    });
    return true;
  }

  async findMandatoryDocumentLink(docId) {
    const idLink = this.page.locator(`#${docId}`).or(this.page.locator(`a[id^="${docId.replace(/-\d+$/, '-')}"]`)).first();
    if (await idLink.isVisible().catch(() => false)) return idLink;

    const itemIndex = Number(docId.match(/^mandatoryDoc(\d+)-/)?.[1]);
    if (!Number.isInteger(itemIndex)) return null;

    const itemNumber = itemIndex + 1;
    const rows = this.page.getByRole('row');
    const rowCount = await rows.count().catch(() => 0);

    for (let index = 0; index < rowCount; index++) {
      const row = rows.nth(index);
      const rowText = await row.innerText().catch(() => '');
      if (!/Documents\s*\(\s*\d+\s*\)/i.test(rowText)) continue;

      const cells = await row.getByRole('cell').allInnerTexts().catch(() => []);
      const displayedItemNumber = cells[0]?.trim() || rowText.trim().split(/\s+/)[0];
      if (displayedItemNumber !== String(itemNumber)) continue;

      const rowLink = row.getByRole('link').filter({ hasText: /^Documents\s*\(\s*\d+\s*\)$/i }).first();
      return await rowLink.isVisible().catch(() => false) ? rowLink : null;
    }

    return null;
  }

  async clickMandatoryPager(action) {
    const pageIndicator = this.page.getByText(/^Page\s+\d+\s+of\s+\d+$/i).first();
    const indicatorVisible = await pageIndicator.isVisible().catch(() => false);
    const indicatorText = indicatorVisible ? (await pageIndicator.innerText()).trim() : '';
    const currentPage = indicatorText.match(/^Page\s+(\d+)\s+of\s+(\d+)$/i);
    if (action === 'next' && currentPage && Number(currentPage[1]) >= Number(currentPage[2])) return false;

    const name = new RegExp(`^${escapeRegex(action)}$`, 'i');
    const scopes = indicatorVisible
      ? [pageIndicator.locator('xpath=..'), pageIndicator.locator('xpath=../..')]
      : [];
    scopes.push(this.page.locator('#MandatoryDocument, cc-mandatory-document').first());

    let button = null;
    for (const scope of scopes) {
      const candidate = scope.getByRole('button', { name })
        .or(scope.locator(`button.image-button-${action}, button[aria-label="${action}"], .image-button-${action}`))
        .first();
      if (await candidate.isVisible().catch(() => false)) {
        button = candidate;
        break;
      }
    }

    if (!button) return false;
    if (!(await button.isEnabled().catch(() => false))) {
      if (!currentPage || Number(currentPage[1]) >= Number(currentPage[2])) return false;
      await expect(button).toBeEnabled({ timeout: runSettings.navigationTimeout });
    }

    await clickAndWait(this.page, button, { label: `Mandatory ${action} page`, timeout: 60000 });
    if (indicatorVisible) {
      await expect.poll(async () => pageIndicator.innerText().catch(() => ''), {
        timeout: runSettings.navigationTimeout,
      }).not.toBe(indicatorText);
    }
    return true;
  }

  async addOtherAuthorizedLocation() {
    logger.section('Other Authorized Location');
    if (await this.isAttestationPageVisible()) {
      logger.info('Other Authorized Location step is already complete; application is on Attestation.');
      return;
    }

    const location = buildAuthorizedLocation();

    await click(this.page, this.page.getByRole('link', { name: /^Add$/i }).last(), {
      label: 'Other Authorized Location Add',
      timeout: 60000,
    });

    const dialog = await visibleDialog(this.page, /HMB Service|Primary E-mail|Name/i, 'Other Authorized Location dialog');
    await fill(this.page, dialog.getByRole('textbox', { name: /^Name$/i }), location.name, { label: 'Authorized Location Name' });
    await fill(this.page, dialog.getByRole('textbox', { name: /HMB Service\(s\) Performed/i }), location.servicesPerformed, {
      label: 'HMB Services Performed',
    });
    await fill(this.page, dialog.getByRole('textbox', { name: /^Address$/i }), location.address, { label: 'Authorized Location Address' });
    await fill(this.page, dialog.getByRole('textbox', { name: /^Zip$/i }), location.zip, { label: 'Authorized Location Zip' });
    await fill(this.page, dialog.getByRole('textbox', { name: /^Primary Phone #$/i }), location.primaryPhone, {
      label: 'Authorized Location Primary Phone',
    });
    await fillIfVisible(this.page, dialog.getByRole('textbox', { name: /^Alternate Phone #$/i }), location.alternatePhone, {
      label: 'Authorized Location Alternate Phone',
    });
    await fill(this.page, dialog.getByRole('textbox', { name: /^Primary E-mail$/i }), HMB_DATA.common.primaryEmail, {
      label: 'Authorized Location Primary Email',
    });
    await fill(this.page, dialog.getByRole('textbox', { name: /^City$/i }), location.city, { label: 'Authorized Location City' });
    await selectIfVisible(this.page, dialog.getByLabel('County'), HMB_DATA.common.defaultCounty, {
      label: 'Authorized Location County',
    });
    await this.saveDialog(dialog, 'Other Authorized Location');
  }

  async goToAttestation() {
    if (await this.isAttestationPageVisible()) {
      logger.info('Already on Attestation; no navigation needed.');
      return;
    }

    await clickAndWait(this.page, this.page.getByRole('button', { name: /^Next$/i }).last(), {
      label: 'Additional Information Next',
      timeout: 60000,
    });
  }

  async isAttestationPageVisible() {
    return this.page
      .getByRole('heading', { name: /^Attestation$/i })
      .isVisible()
      .catch(() => false);
  }

  async submitApplication() {
    logger.section('Attestation');
    const attestation = buildAttestation();

    await check(this.page, this.page.getByRole('checkbox', { name: /I, the undersigned, certify/i }), {
      label: 'Certification checkbox',
      timeout: 60000,
    });
    await fill(this.page, this.page.getByRole('textbox', { name: /Operator\*/i }), attestation.operator, {
      label: 'Operator',
    });

    if (!runSettings.submitApplication) {
      logger.warn('submitApplication=false. Application not submitted.');
      return false;
    }

    await clickAndWait(this.page, this.page.getByRole('button', { name: /^Submit Application$/i }), {
      label: 'Submit Application',
      timeout: 60000,
    });
    return true;
  }

  async completePayment({ required = runSettings.submitPayment, feeDetailUrl = URLS.feeDetailUrl } = {}) {
    if (!required) {
      logger.warn('submitPayment=false. Payment not submitted.');
      return 'Payment skipped';
    }

    logger.section('Payment');
    const payButton = await this.findPaymentAction({ feeDetailUrl });

    await clickAndWait(this.page, payButton, { label: 'Submit Application and Pay By', timeout: 60000 });
    const transactionNumber = await this.captureTransactionNumber();
    if (!transactionNumber || transactionNumber === 'Not captured') {
      throw new Error(
        `Payment action was clicked, but no transaction or receipt confirmation was found. `
        + `URL: ${this.page.url()}.`,
      );
    }
    logger.info(`Transaction Number: ${transactionNumber}`);
    return transactionNumber;
  }

  async findPaymentAction({ feeDetailUrl = URLS.feeDetailUrl } = {}) {
    const readyTimeout = Math.max(1000, Number(runSettings.paymentReadyTimeoutMs) || 20000);
    // This is a read-only fee lookup, so retry transient statuses for a bounded
    // window. A server-side limit prevents an accidental config value from
    // keeping a test stuck indefinitely while still allowing recovery windows
    // longer than the original five total requests.
    const retries = Math.min(10, Math.max(0, Math.floor(Number(runSettings.paymentApiRetries) || 0)));
    const attempts = retries + 1;
    const retryDelay = Math.max(0, Number(runSettings.paymentRetryDelayMs) || 0);
    const maxRetryDelay = Math.max(retryDelay, Number(runSettings.paymentRetryMaxDelayMs) || retryDelay);
    const retryJitter = Math.max(0, Number(runSettings.paymentRetryJitterMs) || 0);
    const payButton = this.paymentActionLocator();

    try {
      await payButton.waitFor({ state: 'visible', timeout: Math.min(3000, readyTimeout) });
      return payButton;
    } catch {}

    let lastFeeResponse = null;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const feeResponsePromise = this.page.waitForResponse(
        (response) => /\/GetApplicationFee(?:[/?#]|$)/i.test(response.url()),
        { timeout: readyTimeout },
      ).catch(() => null);

      await gotoWithRetry(this.page, feeDetailUrl, {
        waitUntil: 'domcontentloaded',
        timeout: runSettings.navigationTimeout,
      });
      await waitForPageReady(this.page);

      if (await payButton.isVisible().catch(() => false)) return payButton;

      const feeResponse = await feeResponsePromise;
      if (feeResponse) lastFeeResponse = feeResponse;

      if (feeResponse && isRetryableFeeStatus(feeResponse.status())) {
        if (attempt < attempts) {
          const delay = getFeeRetryDelay(feeResponse, attempt, retryDelay, maxRetryDelay, retryJitter);
          logger.warn(
            `Fee lookup returned HTTP ${feeResponse.status()} (attempt ${attempt}/${attempts}); retrying in ${delay} ms.`,
          );
          if (delay) await this.page.waitForTimeout(delay);
          continue;
        }

        throw new Error(
          `Fee Detail could not load payment data: GetApplicationFee returned HTTP ${feeResponse.status()} `
          + `after ${attempts} attempts. URL: ${feeResponse.url()}. `
          + 'The fee service kept returning a retryable error; check the HMB API/server logs and application state.',
        );
      }

      if (feeResponse && !feeResponse.ok()) {
        throw new Error(
          `Fee Detail could not load payment data: GetApplicationFee returned HTTP ${feeResponse.status()}. `
          + `URL: ${feeResponse.url()}.`,
        );
      }

      try {
        await payButton.waitFor({ state: 'visible', timeout: readyTimeout });
        return payButton;
      } catch {}

      if (!feeResponse && attempt < attempts) {
        const delay = getFeeRetryDelay(null, attempt, retryDelay, maxRetryDelay, retryJitter);
        logger.warn(`Fee Detail did not return GetApplicationFee (attempt ${attempt}/${attempts}); retrying in ${delay} ms.`);
        if (delay) await this.page.waitForTimeout(delay);
        continue;
      }

      break;
    }

    const pageText = await this.page.locator('body').innerText().catch(() => '');
    const apiStatus = lastFeeResponse
      ? `GetApplicationFee returned HTTP ${lastFeeResponse.status()}.`
      : 'No GetApplicationFee response was observed.';
    throw new Error(
      `Fee Detail loaded without the "Submit Application and Pay By" action. ${apiStatus} `
      + `URL: ${this.page.url()}. Page text: ${pageText.replace(/\s+/g, ' ').trim().slice(0, 500)}`,
    );
  }

  paymentActionLocator() {
    const name = /Submit Application and Pay By/i;
    return this.page.getByRole('button', { name })
      .or(this.page.getByRole('link', { name }))
      .first();
  }

  async captureTransactionNumber() {
    const body = await this.page.locator('body').innerText().catch(() => '');
    const labeled = body.match(/(?:Transaction|Confirmation|Application|Receipt)\s*(?:Number|No\.?|#)?\s*:?\s*(\d{4,})/i);
    if (labeled) return labeled[1];

    const visibleNumber = this.page.getByText(/^\d{4,}$/).first();
    if (await expect(visibleNumber).toBeVisible({ timeout: 10000 }).then(() => true).catch(() => false)) {
      return (await visibleNumber.textContent())?.trim() || 'Not captured';
    }

    const fallback = body.match(/\b\d{4,}\b/);
    return fallback?.[0] || 'Not captured';
  }

  async selectAndVerify(locator, value, label) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      await select(this.page, locator, value, { label: `${label} attempt ${attempt}` });
      await waitAfterAction(this.page);
      const actual = await locator.inputValue().catch(() => '');
      if (actual === value) return;
      logger.warn(`${label} reset after selection. Expected "${value}", actual "${actual}".`);
    }

    throw new Error(`Could not persist ${label} selection "${value}".`);
  }

  async saveDialog(dialog, label, { requireClose = false } = {}) {
    const isBodyScope = await dialog
      .evaluate((element) => element.tagName?.toLowerCase() === 'body')
      .catch(() => false);

    if (requireClose && isBodyScope) {
      throw new Error(`Refusing to save ${label} from the page-body scope; a component-scoped modal is required.`);
    }

    await clickAndWait(this.page, dialog.getByRole('button', { name: /^Save$/i }), {
      label: `Save ${label}`,
      timeout: 60000,
    });

    if (isBodyScope) {
      await waitAfterAction(this.page);
      return;
    }

    await dialog.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
    await waitAfterAction(this.page);

    if (await dialog.isVisible().catch(() => false)) {
      const text = await dialog.innerText().catch(() => '');
      throw new Error(`${label} dialog stayed open after Save. Text: ${text.replace(/\s+/g, ' ').slice(0, 1000)}`);
    }
  }
}

function isRetryableFeeStatus(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function getFeeRetryDelay(response, attempt, baseDelay, maxDelay, jitterMs = 0) {
  const retryAfter = response?.headers?.()['retry-after'];
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const retryAfterMs = Number.isFinite(seconds)
      ? seconds * 1000
      : Date.parse(retryAfter) - Date.now();
    if (Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
      return Math.min(maxDelay, retryAfterMs);
    }
  }

  const backoff = baseDelay * (2 ** (attempt - 1));
  const jitter = jitterMs > 0 ? Math.floor(Math.random() * (jitterMs + 1)) : 0;
  return Math.min(maxDelay, backoff + jitter);
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeRole(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().toUpperCase();
}
