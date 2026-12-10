import { createEntity } from '../../ALiS_BusinessEntity_Baseline/flows/CreateEntityFlow.js';
import { createProfile } from '../../ALiS_IndividualProfile_Baseline/flows/CreateEntityFlow.js';
import { BaseRegistrationStrategy } from './BaseRegistrationStrategy.js';
import { generateEntityName, resolveBusinessEntityRunData, resolveIndividualProfileRunData } from '../utils/randomData.js';
import runSettings from '../config/runSettings.json' with { type: 'json' };

export class NvrcpStrategy extends BaseRegistrationStrategy {
  async createRecord() {
    if (this.product.kind === 'profile') {
      return this.createIndividualProfile();
    }
    return this.createBusinessEntity();
  }

  async createBusinessEntity() {
    const source = resolveBusinessEntityRunData(this.product.sourceBusinessUnit);
    const prefix = this.product.entityPrefix || this.product.key;
    const entityName = await generateEntityName(prefix);
    const businessUnit = {
      ...source,
      entityPrefix: prefix,
      createSaveAttempts: source.createSaveAttempts ?? runSettings.retryLimit,
      validationRetryLimit: source.validationRetryLimit ?? runSettings.validationRetryLimit,
      fieldStabilityRetryLimit: source.fieldStabilityRetryLimit ?? runSettings.formStabilityRetryLimit,
      preferPostCreateEditLink: false,
    };

    this.annotate(entityName);
    const created = await createEntity(this.page, { businessUnit, entityName });
    const savedName = created.entityName || entityName;
    return {
      kind: 'entity',
      recordName: savedName,
      entityName: savedName,
      productKey: this.product.key,
      sourceBusinessUnit: this.product.sourceBusinessUnit,
    };
  }

  async createIndividualProfile() {
    const source = resolveIndividualProfileRunData(this.product.sourceBusinessUnit);
    const businessUnit = {
      ...source,
      profileSaveAttempts: source.profileSaveAttempts ?? runSettings.profileRetryLimit,
      validationRetryLimit: source.validationRetryLimit ?? runSettings.validationRetryLimit,
      fieldStabilityRetryLimit: source.fieldStabilityRetryLimit ?? runSettings.formStabilityRetryLimit,
    };
    this.annotate(businessUnit.fullName);
    const created = await createProfile(this.page, { businessUnit });
    const fullName = created.fullName || businessUnit.fullName;
    return {
      kind: 'profile',
      recordName: fullName,
      fullName,
      firstName: created.firstName || businessUnit.firstName,
      lastName: created.lastName || businessUnit.lastName,
      productKey: this.product.key,
      sourceBusinessUnit: this.product.sourceBusinessUnit,
    };
  }
}
