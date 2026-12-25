// A small stand-in for api.energidataservice.dk.
//
// It generates records instead of replaying a recording, so any delivery day works
// (including the two days a year when Danish clocks change) and no market data is
// redistributed. Status codes and error texts were copied from the real API.
//
// `defect` switches on one deliberate bug. test/defects.test.mjs uses that to prove
// that the collection notices each of them.
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const MINUTE = 60_000;
const EUR_TO_DKK = 7.4604;

const copenhagen = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Copenhagen',
  dateStyle: 'short',
  timeStyle: 'medium',
});

const utcText = (ms) => new Date(ms).toISOString().slice(0, 19);
const danishText = (ms) => copenhagen.format(ms).replace(' ', 'T');

/** Epoch time of a Danish wall-clock time such as 2026-10-25T00:00. */
export function danishToEpoch(text) {
  const wanted = Date.parse(`${text.length === 10 ? `${text}T00:00` : text}Z`);
  // Copenhagen is UTC+1 or UTC+2: try both and keep the one that reads back correctly.
  return [120, 60].map((m) => wanted - m * MINUTE).find((ms) => Date.parse(`${danishText(ms)}Z`) === wanted) ?? wanted - 60 * MINUTE;
}

const DATASETS = {
  DayAheadPrices: {
    stepMinutes: 15,
    areas: ['DE', 'DK1', 'DK2', 'NO2', 'SE3', 'SE4'],
    record(ms, area) {
      const wave = Math.sin(ms / (6 * 60 * MINUTE));
      const eur = Number((90 + 60 * wave + area.length * area.charCodeAt(area.length - 1) * 0.1).toFixed(6));
      return {
        TimeUTC: utcText(ms),
        TimeDK: danishText(ms),
        PriceArea: area,
        DayAheadPriceEUR: eur,
        DayAheadPriceDKK: Number((eur * EUR_TO_DKK).toFixed(6)),
      };
    },
  },
  CO2Emis: {
    stepMinutes: 5,
    areas: ['DK1', 'DK2'],
    record(ms, area) {
      const base = area === 'DK1' ? 110 : 70;
      return {
        Minutes5UTC: utcText(ms),
        Minutes5DK: danishText(ms),
        PriceArea: area,
        CO2Emission: Math.round(base + 40 * Math.sin(ms / (5 * 60 * MINUTE))),
      };
    },
  },
};

const DEFECTS = {
  'missing field': (records) => { delete records[3]?.DayAheadPriceDKK; },
  'price sent as text': (records) => { if (records[3]?.DayAheadPriceEUR) records[3].DayAheadPriceEUR = String(records[3].DayAheadPriceEUR); },
  'interval missing': (records) => { if (records[0]?.TimeUTC && records.length > 40) records.splice(20, 1); },
  'interval repeated': (records) => { if (records[0]?.TimeUTC && records.length > 40) records[20] = { ...records[22] }; },
  'currencies swapped': (records) => {
    for (const r of records) {
      if ('DayAheadPriceEUR' in r) [r.DayAheadPriceEUR, r.DayAheadPriceDKK] = [r.DayAheadPriceDKK, r.DayAheadPriceEUR];
    }
  },
  'negative emission': (records) => { if (records[0] && 'CO2Emission' in records[0]) records[0].CO2Emission = -5; },
};

const isDate = (text) => /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/.test(text) && !Number.isNaN(Date.parse(text));

function respond(url, defect) {
  const [, root, name] = url.pathname.split('/');
  const dataset = root === 'dataset' ? DATASETS[name] : undefined;
  if (!dataset) return { status: 404, text: `dataset not found ${name}` };

  const q = Object.fromEntries(url.searchParams);
  if (![q.start, q.end].every((d) => d === undefined || isDate(d))) {
    if (defect === 'bad date accepted') return { status: 200, json: { total: 0, filters: '', limit: 100, dataset: name, records: [] } };
    return { status: 400, text: 'Invalid period specified' };
  }

  let filter = {};
  try {
    filter = q.filter ? JSON.parse(q.filter) : {};
  } catch {
    return { status: 400, text: 'Invalid json in filter' };
  }

  const known = Object.keys(dataset.record(0, dataset.areas[0]));
  const unknown = (q.columns?.split(',') ?? []).find((c) => !known.includes(c));
  if (unknown) return { status: 400, text: `Invalid column ${unknown}` };

  const toEpoch = defect === 'day cut in UTC' ? (t) => Date.parse(`${t}Z`) : danishToEpoch;
  const from = toEpoch(q.start ?? '2026-12-01T00:00');
  let to = toEpoch(q.end ?? '2026-12-02T00:00');
  if (defect === 'every day has 24 hours' && to - from > 20 * 60 * MINUTE) to = from + 24 * 60 * MINUTE;

  const areas = defect === 'filter ignored' ? dataset.areas : dataset.areas.filter((a) => !filter.PriceArea || filter.PriceArea.includes(a));
  let records = [];
  for (let ms = from; ms < to; ms += dataset.stepMinutes * MINUTE) {
    for (const area of areas) records.push(dataset.record(ms, area));
  }
  if (!q.sort) records.reverse(); // the real API answers newest first unless asked to sort

  const limit = Number(q.limit ?? 100);
  if (limit > 0 && defect !== 'limit ignored') records = records.slice(0, limit);
  DEFECTS[defect]?.(records);

  return { status: 200, json: { total: records.length, filters: q.filter ?? '', limit, dataset: name, records } };
}

/** Starts the mock and resolves to { url, close }. */
export function startMock({ port = 0, defect } = {}) {
  const server = http.createServer((req, res) => {
    const { status, text, json } = respond(new URL(req.url, 'http://mock'), defect);
    res.writeHead(status, { 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8' });
    res.end(json ? JSON.stringify(json) : text);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((done) => server.close(done)),
    }));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { url } = await startMock({ port: Number(process.env.PORT ?? 4010), defect: process.env.DEFECT });
  console.log(`Mock Energi Data Service on ${url}`);
}
