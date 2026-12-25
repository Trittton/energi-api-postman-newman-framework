// Runs the Postman collection against the local mock or the live API.
//
//   node scripts/run.mjs mock   every request, three delivery days, no network
//   node scripts/run.mjs live   one request per dataset, yesterday's prices
//
// Exit code 0 = passed, 1 = a check failed, 3 = the live API kept refusing us (HTTP 429),
// so nothing was verified.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import newman from 'newman';
import { danishToEpoch, startMock } from '../mock/server.mjs';

const root = path.resolve(import.meta.dirname, '..');
const file = (...parts) => path.join(root, ...parts);
const readJson = (...parts) => JSON.parse(fs.readFileSync(file(...parts), 'utf8'));

const schemas = ['DayAheadPrices', 'CO2Emis'].map((name) => ({
  key: `schema.${name}`,
  value: JSON.stringify(readJson('postman', 'schemas', `${name}.schema.json`)),
  enabled: true,
}));

/** Runs the collection once and resolves to a plain summary. */
export function runCollection({ baseUrl, iterationData, folder, report, title, quiet = false }) {
  const environment = readJson('postman', 'environments', 'mock.postman_environment.json');
  environment.values = [{ key: 'baseUrl', value: baseUrl, enabled: true }];

  const options = {
    collection: readJson('postman', 'collections', 'EnergiDataService.postman_collection.json'),
    environment,
    globals: { values: schemas },
    iterationData,
    folder,
    timeoutRequest: 30_000,
    reporters: [...(quiet ? [] : ['cli']), ...(report ? ['htmlextra'] : [])],
    reporter: report ? { htmlextra: { export: report, title, browserTitle: title, skipSensitiveData: true } } : {},
  };

  return new Promise((resolve, reject) => {
    newman.run(options, (error, summary) => {
      if (error) return reject(error);
      const { run } = summary;
      return resolve({
        assertions: run.stats.assertions.total,
        failedAssertions: run.stats.assertions.failed,
        requests: run.stats.requests.total,
        // Script crashes and network errors count as failures too, not only assertions.
        failures: run.failures.map((f) => ({ check: f.error.test ?? f.error.name, request: f.source?.name, message: f.error.message })),
        throttled: run.executions
          .filter((e) => e.response?.code === 429)
          .map((e) => Number(/in (\d+) seconds/.exec(e.response.text())?.[1] ?? 60)),
      });
    });
  });
}

export const deliveryDays = () => {
  const [header, ...rows] = fs.readFileSync(file('postman', 'data', 'delivery-days.csv'), 'utf8').trim().split(/\r?\n/).map((l) => l.split(','));
  return rows.map((row) => Object.fromEntries(header.map((key, i) => [key, row[i]])));
};

/** Yesterday in Denmark, with the number of quarter-hours that day really has. */
export function yesterdayInDenmark(now = Date.now()) {
  const danishDate = (ms) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Copenhagen' }).format(ms);
  const nextDay = danishDate(now);
  const day = danishDate(danishToEpoch(nextDay) - 1);
  return { label: 'yesterday', day, nextDay, intervals: (danishToEpoch(nextDay) - danishToEpoch(day)) / (15 * 60_000) };
}

async function runMock() {
  const mock = await startMock({ defect: process.env.DEFECT });
  try {
    return await runCollection({
      baseUrl: mock.url,
      iterationData: deliveryDays(),
      report: file('reports', 'report.html'),
      title: 'Energi Data Service: contract checks against the mock',
    });
  } finally {
    await mock.close();
  }
}

async function runLive() {
  const options = {
    baseUrl: readJson('postman', 'environments', 'live.postman_environment.json').values[0].value,
    iterationData: [yesterdayInDenmark()],
    folder: 'Live-safe',
    report: file('reports', 'live.html'),
    title: 'Energi Data Service: live API check',
  };
  const first = await runCollection(options);
  if (first.throttled.length === 0) return first;

  // The API says how long to wait. Believe it once, then give up visibly.
  const seconds = Math.min(Math.max(...first.throttled) + 5, 330);
  console.log(`Rate limited (HTTP 429). Waiting ${seconds}s before the only retry.`);
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  return runCollection(options);
}

async function main(target) {
  const result = await (target === 'live' ? runLive() : runMock());
  if (result.requests === 0 || result.assertions === 0) {
    result.failures.push({ check: 'Coverage', message: 'No requests or assertions ran.' });
  }
  const status = result.throttled.length > 0 ? 'rate-limited' : result.failures.length > 0 ? 'failed' : 'passed';
  fs.mkdirSync(file('reports'), { recursive: true });
  fs.writeFileSync(file('reports', `${target}.json`), JSON.stringify({ target, status, finishedAt: new Date().toISOString(), revision: process.env.GITHUB_SHA ?? 'local', ...result }, null, 2));
  console.log(`\n${target}: ${status}, ${result.assertions - result.failedAssertions}/${result.assertions} assertions passed`);
  process.exitCode = { passed: 0, failed: 1, 'rate-limited': 3 }[status];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const target = process.argv[2];
  if (!['mock', 'live'].includes(target)) {
    console.error('Usage: node scripts/run.mjs mock|live');
    process.exit(2);
  }
  await main(target);
}
