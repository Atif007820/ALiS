import { createEntity } from '../../ALiS_BusinessEntity_Baseline/flows/CreateEntityFlow.js';
import { BaseRegistrationStrategy } from './BaseRegistrationStrategy.js';
import { generateEntityName, resolveBusinessEntityRunData } from '../utils/randomData.js';
import runSettings from '../config/runSettings.json' with { type: 'json' };

export class EntityStrategy extends BaseRegistrationStrategy {
  async createRecord() {
    const source = resolveBusinessEntityRunData(this.product.sourceBusinessUnit);
    const productData = this.product.runDataFactory?.() || {};
    const prefix = this.product.entityPrefix || this.product.key;
    const recordName = await generateEntityName(prefix);
    const businessUnit = {
      ...source,
      ...productData,
      entityPrefix: prefix,
      createSaveAttempts: source.createSaveAttempts ?? runSettings.retryLimit,
      validationRetryLimit: source.validationRetryLimit ?? runSettings.validationRetryLimit,
      fieldStabilityRetryLimit: source.fieldStabilityRetryLimit ?? runSettings.formStabilityRetryLimit,
      // Stop after Save; do not open the follow-up search.
      preferPostCreateEditLink: false,
    };

    this.annotate(recordName);
    const created = await createEntity(this.page, { businessUnit, entityName: recordName });
    const savedName = created.entityName || recordName;
    return {
      kind: 'entity',
      recordName: savedName,
      entityName: savedName,
      productKey: this.product.key,
      sourceBusinessUnit: this.product.sourceBusinessUnit,
    };
  }
}
