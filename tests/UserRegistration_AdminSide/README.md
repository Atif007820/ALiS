# ALiS Registration Framework

An independent Playwright framework for creating configured ALiS registrations. Each test signs in with the configured account, creates one selected product, and stops after Save. The framework has its own command runner, Playwright configuration, URL/version settings, site/product registry, strategy layer, reports, and documentation. Conveyance and crane products are configured under the single `LNI` site.

## Run commands

Run these commands from `tests/UserRegistration_AdminSide`.

```powershell
npm run validate
npm run register -- --list --site ALL --product ALL
```

`--list` shows the selected URLs and Playwright discovery without opening a browser or creating records.

Run all products for one site:

```powershell
npm run register -- --site DPBH --product ALL
npm run register -- --site NJ --product ALL
npm run register -- --site LNI --product ALL
npm run register -- --site NVRCP --product ALL
```

Run one product:

```powershell
npm run register -- --site DPBH --product HF
npm run register -- --site NJ --product HMB
npm run register -- --site LNI --product CONV_CC
npm run register -- --site LNI --product CRN_CE
npm run register -- --site LNI --product CRN_PC
npm run register -- --site LNI --product CRN_CO
npm run register -- --site NVRCP --product MQSA
npm run register -- --site NVRCP --product MAMMO
```

Run headed or in parallel:

```powershell
npm run register -- --site DPBH --product HF --headed
npm run register -- --site ALL --product ALL --headed --parallel 4
```

`--env` is rejected because each site has one configured URL. Supported browser project: `chromium`.

## Site and product mappings

| Site | Product keys |
| --- | --- |
| `DPBH` | `CCP`, `EHS`, `HF`, `KPS`, `ML` |
| `NJ` | `BB`, `CLAB`, `ESF`, `HMB` |
| `LNI` | `CL`, `HLS`, `CONV_BO`, `CONV_CC`, `CONV_PM`, `CRN_CertifiedEmployer` (`CRN_CE`), `CRN_PrimeContractor` (`CRN_PC`), `CRN_CraneOwner` (`CRN_CO`) |
| `NVRCP` | `MQSA`, `RM`, `RPM`, `MAMMO` |

Product mappings specify their source data key, command aliases, and strategy in `config/sites.js`. Conveyance and crane products share the single `LNI` site entry and existing entity creation flow; the three CRN products retain randomized product-specific data. Their short keys (`CRN_CE`, `CRN_PC`, `CRN_CO`) and descriptive keys are both supported. `MQSA` uses source key `MAMMO`; the separate `MAMMO` key uses the NVRCP name helper.

## Data, credentials, and URLs

- Names and required details are generated at runtime using the maintained ALiS data builders. Fixed selections and source product rules remain in their existing configuration.
- The login name and password are editable in `config/editableData.js`; credentials are excluded from reports and logs.
- Login URLs are centralized in `config/urls.js`. The global version override in `config/runSettings.json` changes only the versioned application folder.
- Shared ALiS login, create, save, field stabilization, and name generation helpers are reused by the framework.
- Site definitions and product mappings are data-driven. Add a URL profile and a site mapping for a new site; add product mappings that reference a configured source data key. A registered strategy can be reused or extended when a site needs different behavior.

## Reports and validation

The Playwright report uses the `AllUserRegistration` heading and includes Site, Site Key, Login URL, Configured Login URL when overridden, URL Version, Version Source, Product, Product Key, and Name annotations. It is written to `playwright-report/index.html`.

An Excel report is also generated after each run, with Summary and Registration Results worksheets. It is saved to `test-results/latest-registration-report.xlsx` and copied to `playwright-report/latest-registration-report.xlsx` so the HTML report can link to it. Both report open options are controlled independently in `config/runSettings.json`:

- `openPlaywrightReport`: `true` opens the HTML report after the run.
- `openExcelReport`: `true` opens the Excel workbook after the run; it defaults to `false`.

The same settings file controls workers, headed mode, action/navigation timeouts, and retries:

- `retries`: Playwright whole-test retries; defaults to `0` to avoid a duplicate if a Save succeeded but confirmation was lost.
- `retryLimit`: maximum Save attempts for standard product forms.
- `profileRetryLimit`: maximum Save attempts for the NVRCP name form.
- `validationRetryLimit`: maximum validation recovery attempts.
- `formStabilityRetryLimit`: passes used to recheck that required values remain set before Save.

`npm run validate` checks configured mappings, source data, strategy references, runtime settings, and URL overrides without opening a browser. The checks derive their expected mapping count from configuration, so new sites and products do not require a hard-coded count change. `npm run register -- --list --site ALL --product ALL` also checks Playwright discovery without creating records.

Install dependencies for a clean checkout:

```powershell
npm install
npm run browsers:install
```
