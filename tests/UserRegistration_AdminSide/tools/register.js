import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import runSettings from '../config/runSettings.json' with { type: 'json' };
import { resolveRunMatrix } from '../utils/runMatrix.js';
import { resolveSiteUrl } from '../config/urls.js';

const frameworkRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = resolve(frameworkRoot, '../..');

try {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    process.exit(0);
  }
  if (!args.list && (!args.siteProvided || !args.productProvided)) {
    throw new Error('Choose both --site and --product before a live run. Use --site ALL --product ALL only when you intend to run every registration.');
  }

  const combinations = resolveRunMatrix({ site: args.site, product: args.product });
  if (args.list) printPlan(combinations, args);
  await runPlaywright(args, combinations);
} catch (error) {
  console.error(`Registration runner: ${error.message}`);
  process.exitCode = 1;
}

function parseArgs(argv) {
  const options = {
    site: 'ALL',
    product: 'ALL',
    siteProvided: false,
    productProvided: false,
    list: false,
    help: false,
    headed: false,
    parallel: false,
    workers: '',
    project: '',
    playwrightArgs: [],
  };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--help' || token === '-h') options.help = true;
    else if (token === '--list') options.list = true;
    else if (token === '--headed') options.headed = true;
    else if (token === '--parallel') {
      options.parallel = true;
      const next = argv[index + 1];
      if (next && !next.startsWith('--')) {
        options.workers = setWorkers(options.workers, next, '--parallel');
        index += 1;
      }
    } else if (token.startsWith('--parallel=')) {
      options.parallel = true;
      options.workers = setWorkers(options.workers, token.slice('--parallel='.length), '--parallel');
    }
    else if (token === '--env' || token.startsWith('--env=')) {
      throw new Error('Environment selection is not supported: this framework has one configured URL per site.');
    } else if (token === '--site' || token === '--product' || token === '--workers' || token === '--project') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${token} requires a value.`);
      index += 1;
      if (token === '--site') { options.site = value; options.siteProvided = true; }
      else if (token === '--product') { options.product = value; options.productProvided = true; }
      else if (token === '--workers') options.workers = setWorkers(options.workers, value, '--workers');
      else options.project = validateProject(value);
    } else if (token.startsWith('--site=')) {
      options.site = token.slice('--site='.length); options.siteProvided = true;
    } else if (token.startsWith('--product=')) {
      options.product = token.slice('--product='.length); options.productProvided = true;
    } else if (token.startsWith('--workers=')) {
      options.workers = setWorkers(options.workers, token.slice('--workers='.length), '--workers');
    } else if (token.startsWith('--project=')) {
      options.project = validateProject(token.slice('--project='.length));
    } else {
      throw new Error(`Unsupported option "${token}". Run npm run register -- --help to see supported options.`);
    }
  }

  return options;
}

function validateWorkers(value) {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('Parallel worker count must be a positive whole number.');
  return String(count);
}

function setWorkers(current, value, option) {
  const workers = validateWorkers(value);
  if (current && current !== workers) {
    throw new Error(`${option} specifies ${workers} workers, conflicting with the earlier value ${current}.`);
  }
  return workers;
}

function validateProject(value) {
  if (value !== 'chromium') throw new Error(`Unsupported project "${value}". Available project: chromium.`);
  return value;
}

function printPlan(combinations, args) {
  console.log(`ALiS Registration -- ${combinations.length} test(s)`);
  if (args.parallel) {
    console.log(`Execution mode: parallel${args.workers ? ` with ${args.workers} workers` : ' with configured worker count'}`);
  }
  for (const { site, product } of combinations) {
    const url = resolveSiteUrl(site.urlKey || site.key);
    console.log(`  ${site.key}/${product.key} | ${url.loginUrl} (${url.versionSource})`);
  }
  console.log('\nPlaywright discovery follows; no browser or ALiS registration is started by --list.');
}

async function runPlaywright(args) {
  const cliCandidates = [
    resolve(frameworkRoot, 'node_modules/@playwright/test/cli.js'),
    resolve(repositoryRoot, 'node_modules/@playwright/test/cli.js'),
  ];
  const cliPath = cliCandidates.find((candidate) => existsSync(candidate));
  if (!cliPath) throw new Error('Playwright CLI was not found. Run npm install in this framework folder.');

  const cliArgs = [cliPath, 'test', '--config', resolve(frameworkRoot, 'playwright.config.js')];
  if (args.list) {
    cliArgs.push('--list');
    cliArgs.push('--reporter=list');
  }
  if (args.headed) cliArgs.push('--headed');
  const project = args.project || runSettings.defaultProject;
  if (project) cliArgs.push(`--project=${project}`);
  if (args.workers) cliArgs.push(`--workers=${args.workers}`);

  const child = spawn(process.execPath, cliArgs, {
    cwd: frameworkRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      REGISTER_SITE: args.site,
      REGISTER_PRODUCT: args.product,
      REGISTER_PARALLEL: args.parallel ? 'true' : 'false',
      REGISTER_HEADED: args.headed ? 'true' : 'false',
      ...(args.workers ? { REGISTER_WORKERS: args.workers } : {}),
    },
  });

  const exitCode = await new Promise((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (signal) reject(new Error(`Playwright exited because of signal ${signal}.`));
      else resolveExit(code ?? 1);
    });
  });
  if (exitCode !== 0) process.exitCode = exitCode;
}

function printHelp() {
  console.log(`ALiS registration commands:
  npm run register -- --site DPBH --product HF
  npm run register -- --site LNI --product CRN_CO
  npm run register -- --site NVRCP --product MQSA
  npm run register -- --site NVRCP --product MAMMO
  npm run register -- --site ALL --product ALL --headed --parallel 4
  npm run register -- --list --site ALL --product ALL

Options:
  --site DPBH|NJ|LNI|NVRCP|ALL
  --product PRODUCT_KEY|ALL (comma-separated keys and configured aliases are supported)
  --headed, --parallel [N], --workers N, --project chromium, --list

This framework has no --env option.`);
}
