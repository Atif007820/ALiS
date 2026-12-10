import {
  numberWithDigitLength,
  phone,
  pick,
  simplePerson,
  zip,
} from '../../ALiS_BusinessEntity_Baseline/utils/randomData.js';
import { testData } from '../../ALiS_BusinessEntity_Baseline/config/testData.js';

const craneProductTypes = {
  certifiedEmployer: 'Certifier Employer',
  primeContractor: 'Prime Contractor',
  craneOwner: 'Crane Owner',
};

export function buildCraneRunData(productType) {
  const radioName = craneProductTypes[productType];
  if (!radioName) {
    throw new Error(`Unknown CRN product type "${productType}". Supported: ${Object.keys(craneProductTypes).join(', ')}.`);
  }

  const primaryContact = simplePerson(testData);
  const createEntityFields = [];
  if (productType === 'primeContractor') {
    createEntityFields.push(
      { type: 'textbox', name: 'General Contractor License #', value: `GCL${numberWithDigitLength(4)}` },
      { type: 'textbox', name: 'Crane Owner ID', value: `CRN${numberWithDigitLength(3)}` },
      { type: 'textbox', name: 'UBI #', value: `${numberWithDigitLength(3)}-${numberWithDigitLength(3)}-${numberWithDigitLength(3)}` },
    );
  }

  createEntityFields.push(
    { type: 'textbox', name: 'First Name', value: primaryContact.firstName },
    { type: 'textbox', name: 'Last Name', value: primaryContact.lastName },
    { type: 'textbox', name: 'Email', value: testData.primaryEmail },
    {
      type: 'locatorFill',
      description: 'Phone',
      selector: '#txtPhone',
      value: phone(),
    },
    { type: 'textbox', name: 'Address', value: `${numberWithDigitLength(3)} ${pick(testData.streetNames)} Street` },
    { type: 'textbox', name: 'Suite/Apt/Unit/etc.', value: `${pick(testData.unitPrefixes)} ${numberWithDigitLength(2)}` },
    { type: 'textbox', name: 'City', value: pick(testData.cities) },
    { type: 'textbox', name: 'Zip', value: zip() },
    { type: 'selectByLabel', label: 'County', value: '12' },
    {
      type: 'locatorFill',
      description: 'Primary Phone #',
      selector: 'input[id^="txtPrimaryPhone"], input[aria-label="Primary Phone #"]',
      value: phone(),
    },
    { type: 'textbox', name: 'Primary E-mail', value: testData.primaryEmail },
  );

  return {
    beforeCreateEntityActions: [
      { type: 'radio', name: radioName, exact: true },
    ],
    createEntityFields,
  };
}
