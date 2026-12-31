import assert from 'node:assert';
import { check, group } from './harness.mjs';
import { checkToken, pickSize, retryDelay, statusAction } from '../build-test/tmdb.mjs';

group('statusAction');
await check('each status leads to one action', () => {
	const expected = { 200: 'ok', 204: 'ok', 401: 'bad-token', 404: 'not-found', 429: 'retry', 400: 'fail', 403: 'fail', 500: 'fail', 503: 'fail', 304: 'fail' };
	for (const status of Object.keys(expected)) assert.equal(statusAction(Number(status)), expected[status], status);
});

group('retryDelay');
await check('seconds, a date, and nothing usable', () => {
	const now = Date.parse('2026-01-01T00:00:00Z');
	assert.equal(retryDelay('7', now), 7000);
	assert.equal(retryDelay('Thu, 01 Jan 2026 00:00:30 GMT', now), 30000);
	assert.equal(retryDelay('Wed, 31 Dec 2025 00:00:00 GMT', now), 0);
	assert.equal(retryDelay(null, now), 2000);
	assert.equal(retryDelay('later', now), 2000);
});

group('checkToken');
await check('missing, API key, and token', () => {
	assert.equal(checkToken(null).kind, 'missing');
	assert.equal(checkToken('  ').kind, 'missing');
	assert.equal(checkToken('0123456789abcdef'.repeat(2)).kind, 'api-key');
	assert.deepEqual(checkToken(' Bearer made.up.value '), { kind: 'ok', token: 'made.up.value' });
});

group('pickSize');
await check('the wanted size, else the next larger', () => {
	assert.equal(pickSize(['w92', 'w154', 'original'], 'w154'), 'w154');
	assert.equal(pickSize(['w92', 'w500', 'w185', 'original'], 'w154'), 'w185');
	assert.equal(pickSize([], 'w154'), 'w154');
});
