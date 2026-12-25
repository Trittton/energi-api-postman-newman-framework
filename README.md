# Contract tests for the Danish Energi Data Service API

[![Tests](https://github.com/Trittton/energi-api-postman-newman-framework/actions/workflows/tests.yml/badge.svg)](https://github.com/Trittton/energi-api-postman-newman-framework/actions/workflows/tests.yml)
[![Live API check](https://github.com/Trittton/energi-api-postman-newman-framework/actions/workflows/live-check.yml/badge.svg)](https://github.com/Trittton/energi-api-postman-newman-framework/actions/workflows/live-check.yml)

A Postman collection, run with Newman, that checks electricity prices and CO2 emissions published by [Energinet](https://www.energidataservice.dk/). CI tests the mock on pushes to main and pull requests. A separate workflow checks the live API weekly and when that workflow changes.

**[Latest results](https://trittton.github.io/energi-api-postman-newman-framework/)** · [The checks](postman/collections/EnergiDataService.postman_collection.json) · [Seeded defects](test/defects.test.mjs)

## What it checks

A response can have the right shape and still be wrong, so the price checks look at meaning as well as schema:

- A delivery day has 96 quarter-hours. It has 92 when the clocks go forward and 100 when they go back. The suite runs all three.
- Quarter-hours are continuous, with no gaps or repeats.
- The day is cut at Danish midnight, not at UTC midnight.
- DKK and EUR prices agree with the fixed exchange-rate band of the krone.
- Bad dates, filters and columns are rejected with a readable reason.

## How I know the checks work

[`test/defects.test.mjs`](test/defects.test.mjs) puts one bug at a time into the mock, such as a repeated interval, swapped currencies or a day that always has 24 hours. For each bug it states exactly which checks must fail. Weaken a check and one of these cases goes red.

A repeated interval shows why this matters. The record count stays at 96 and the schema still matches. Only the continuity check notices.

## Run it

Needs Node.js 22 or newer.

```bash
npm ci
npm test                # collection against the mock, no network needed
npm run test:defects    # proves that seeded bugs are caught
npm run test:live       # real API, one request per dataset
```

Reports are written to `reports/`. To see a failing report, seed a bug:

```bash
DEFECT="interval repeated" npm test
```

In PowerShell: `$env:DEFECT="interval repeated"; npm test`

## Why there is a mock

The first version called the live API for everything. From 14 May 2026 its scheduled run failed every day. The logs had expired by the time I looked into it, so I reproduced the failure:

- The API allows about one request per dataset per minute. Its response headers said `TotalCalls: 1` and `RemainingCalls: 0`.
- The suite sent three requests to the same dataset in a row and got HTTP 429 for the second and third.
- It also tested `Elspotprices`, which stopped receiving data on 30 September 2025. `DayAheadPrices` replaced it.

So the work is now split:

| | Mock | Live API |
|---|---|---|
| Runs | every push and pull request | weekly and on demand |
| Answers | Is this change good? | Does the real API still behave as expected? |
| Requests | all, for three delivery days | one per dataset, for yesterday |
| On HTTP 429 | not applicable | waits up to 330 seconds and retries once, then reports "not verified" if rate limiting persists |

The mock generates its records, so no market data is redistributed here. I copied its status codes and error texts from real responses.

## Limits

- Two datasets are covered.
- The mock is only as good as my reading of the API. The weekly live run is there to notice when the two drift apart.
- Response time has a loose 5-second ceiling. This is not a performance test.

## Layout

```
postman/     collection, JSON Schemas, environments, delivery days (CSV)
mock/        mock API with switchable defects
scripts/     Newman runner
test/        seeded-defect tests
```

## License

[ISC](LICENSE)
