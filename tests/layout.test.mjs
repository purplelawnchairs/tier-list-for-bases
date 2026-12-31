import assert from 'node:assert';
import { check, group } from './harness.mjs';
import { edgeScroll, movedBeyond } from '../build-test/layout.mjs';

group('edgeScroll');
const at = (y) => edgeScroll(y, 100, 700, 60, 14);
await check('still in the middle', () => assert.equal(at(400), 0));
await check('up at the top, down at the bottom', () => {
	assert.ok(at(110) < 0);
	assert.ok(at(690) > 0);
});
await check('faster nearer the edge, and capped beyond it', () => {
	assert.ok(at(690) > at(650));
	assert.equal(at(5000), 14);
	assert.equal(at(-5000), -14);
});
await check('a very short view keeps a still middle', () => assert.equal(edgeScroll(15, 0, 30, 60, 14), 0));
await check('no height, no scroll', () => assert.equal(edgeScroll(5, 0, 0, 60, 14), 0));

group('movedBeyond');
await check('measured as a straight line', () => {
	assert.ok(!movedBeyond({ x: 0, y: 0 }, { x: 3, y: 4 }, 6));
	assert.ok(movedBeyond({ x: 0, y: 0 }, { x: 3, y: 4 }, 5));
});
