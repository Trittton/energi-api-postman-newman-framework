// Tests for the tests. Each case switches on one bug in the mock API and states exactly
// which checks must fail. If a check is weakened or removed, a case here goes red.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { startMock } from '../mock/server.mjs';
import { deliveryDays, runCollection, yesterdayInDenmark } from '../scripts/run.mjs';

const [ordinaryDay, clocksForward, clocksBack] = deliveryDays();

async function failingChecks(defect, day = ordinaryDay) {
  const mock = await startMock({ defect });
  try {
    const { failures } = await runCollection({ baseUrl: mock.url, iterationData: [day], quiet: true });
    return [...new Set(failures.map((f) => f.check))].sort();
  } finally {
    await mock.close();
  }
}

const SCHEMA_PRICES = 'Response matches the DayAheadPrices schema';
const RATE = 'DKK and EUR prices agree with the fixed exchange-rate band';
const count = (area, n) => `${area}: the delivery day has ${n} quarter-hours`;
const continuous = (area) => `${area}: quarter-hours are continuous, no gaps or repeats`;

describe('a healthy API', () => {
  for (const day of deliveryDays()) {
    it(`passes on: ${day.label}`, async () => {
      assert.deepEqual(await failingChecks(undefined, day), []);
    });
  }
});

describe('seeded defects', () => {
  const cases = [
    ['missing field', ordinaryDay, [SCHEMA_PRICES]],
    ['price sent as text', ordinaryDay, [SCHEMA_PRICES]],
    ['interval missing', ordinaryDay, [count('DK1', 96), continuous('DK1')]],
    ['interval repeated', ordinaryDay, [continuous('DK1')]],
    ['day cut in UTC', ordinaryDay, ['Every interval belongs to the requested Danish day']],
    ['every day has 24 hours', clocksForward, ['Every interval belongs to the requested Danish day', count('DK1', 92), count('DK2', 92)]],
    ['every day has 24 hours', clocksBack, [count('DK1', 100), count('DK2', 100)]],
    ['currencies swapped', ordinaryDay, [RATE]],
    ['filter ignored', ordinaryDay, ['Only the requested price areas are returned']],
    ['limit ignored', ordinaryDay, ['No more records than the limit']],
    ['negative emission', ordinaryDay, ['Response matches the CO2Emis schema']],
    ['bad date accepted', ordinaryDay, ['Rejected with 400 and a readable reason']],
  ];

  for (const [defect, day, expected] of cases) {
    it(`${defect} (${day.label})`, async () => {
      assert.deepEqual(await failingChecks(defect, day), [...expected].sort());
    });
  }
});

describe('yesterday in Denmark', () => {
  it('follows the Danish calendar, not UTC', () => {
    // 23:30 UTC on 1 December is already 2 December in Denmark.
    assert.deepEqual(yesterdayInDenmark(Date.parse('2026-12-01T23:30:00Z')), { label: 'yesterday', day: '2026-12-01', nextDay: '2026-12-02', intervals: 96 });
  });

  it('knows the days when the clocks change', () => {
    assert.equal(yesterdayInDenmark(Date.parse('2026-03-30T08:00:00Z')).intervals, 92);
    assert.equal(yesterdayInDenmark(Date.parse('2026-10-26T08:00:00Z')).intervals, 100);
  });
});
