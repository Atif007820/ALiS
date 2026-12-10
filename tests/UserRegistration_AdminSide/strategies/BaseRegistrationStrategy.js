import { login } from '../../ALiS_BusinessEntity_Baseline/flows/LoginFlow.js';
import { editableData } from '../config/editableData.js';
import { resolveSiteUrl } from '../config/urls.js';
import { addRegistrationAnnotations } from '../utils/annotations.js';
import { logger } from '../utils/logger.js';

export class BaseRegistrationStrategy {
  constructor({ site, product, page, testInfo }) {
    this.site = site;
    this.product = product;
    this.page = page;
    this.testInfo = testInfo;
    this.urlDetails = resolveSiteUrl(site.urlKey || site.key);
  }

  async register() {
    this.annotate();
    logger.section(`${this.site.key}-${this.product.key} Registration`);
    logger.info(`Login URL: ${this.urlDetails.loginUrl}`);
    logger.info(`URL Version: ${this.urlDetails.urlVersion || 'Not versioned'} (${this.urlDetails.versionSource})`);
    logger.info(`Product: ${this.product.name}`);
    await login(this.page, {
      environment: { loginUrl: this.urlDetails.loginUrl },
      credentials: editableData.credentials,
    });

    const record = await this.createRecord();
    this.annotate(record.recordName);
    logger.info(`Name: ${record.recordName}`);
    return record;
  }

  annotate(recordName) {
    addRegistrationAnnotations(this.testInfo, {
      site: this.site,
      product: this.product,
      url: this.urlDetails,
      recordName,
    });
  }

  async createRecord() {
    throw new Error(`${this.constructor.name}.createRecord() is not implemented.`);
  }
}
