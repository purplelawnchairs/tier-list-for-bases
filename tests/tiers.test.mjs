import assert from 'node:assert';
import { check, group } from './harness.mjs';
import {
	DEFAULT_TIERS, firstValue, parseTiers, placeTier, propertyKey, samePlacement, tierValue,
} from '../build-test/tiers.mjs';

const T = ['S', 'A', 'B'];
const tier = (index) => ({ kind: 'tier', index });
const unranked = { kind: 'unranked' };

group('parseTiers');
await check('labels are trimmed, and blank and repeated ones dropped', () => {
	assert.deepEqual(parseTiers([' S ', '', 'a', 'A', null, '  ', 'B']), ['S', 'a', 'B']);
});
await check('nothing usable falls back to the defaults', () => {
	for (const raw of [undefined, null, [], ['', ' '], '']) assert.deepEqual(parseTiers(raw), DEFAULT_TIERS);
});
await check('the defaults are copied, not shared', () => {
	parseTiers([]).push('X');
	assert.equal(parseTiers([]).length, DEFAULT_TIERS.length);
});
await check('numbers become labels', () => assert.deepEqual(parseTiers([1, 2]), ['1', '2']));

group('placeTier');
await check('case and surrounding spaces are ignored', () => {
	assert.deepEqual(placeTier(' a ', T), tier(1));
	assert.deepEqual(placeTier('s', T), tier(0));
});
await check('missing, null, blank and empty lists are unranked', () => {
	for (const raw of [undefined, null, '', '   ', [], [null], ['']]) assert.deepEqual(placeTier(raw, T), unranked);
});
await check('a list uses its first value', () => assert.deepEqual(placeTier(['B', 'S'], T), tier(2)));
await check('an unknown value is kept as written', () => {
	assert.deepEqual(placeTier(' Z+ ', T), { kind: 'other', value: 'Z+' });
	assert.deepEqual(placeTier(0, T), { kind: 'other', value: '0' });
	assert.deepEqual(placeTier(false, T), { kind: 'other', value: 'false' });
});
await check('a number matches a numeric label', () => assert.deepEqual(placeTier(2, ['1', '2']), tier(1)));
await check('nested lists are followed down', () => assert.equal(firstValue([['x', 'y']]), 'x'));

group('tierValue');
await check('text labels are written exactly', () => assert.equal(tierValue('God Tier'), 'God Tier'));
await check('numeric labels are written as numbers', () => {
	assert.strictEqual(tierValue('10'), 10);
	assert.strictEqual(tierValue('-1.5'), -1.5);
});
await check('labels a number would change stay text', () => {
	for (const label of ['1.0', '01', '1e3', 'Infinity', 'NaN', '+1']) assert.strictEqual(tierValue(label), label);
});
await check('whatever is written lands back in the same row', () => {
	const labels = ['1.0', '01', '10', 'S', '1e3'];
	labels.forEach((label, i) => assert.deepEqual(placeTier(tierValue(label), labels), tier(i)));
});

group('placements and property names');
await check('samePlacement compares rows and unknown values', () => {
	assert.ok(samePlacement(tier(1), tier(1)));
	assert.ok(!samePlacement(tier(1), tier(2)));
	assert.ok(!samePlacement(unranked, tier(0)));
	assert.ok(!samePlacement({ kind: 'other', value: 'x' }, { kind: 'other', value: 'y' }));
});
await check('an existing key is reused whatever its case', () => {
	assert.equal(propertyKey({ 'Tier-List': 'A' }, 'tier-list'), 'Tier-List');
	assert.equal(propertyKey({ TIER: 1, tier: 2 }, 'tier'), 'tier');
	assert.equal(propertyKey({}, 'tier'), 'tier');
});
