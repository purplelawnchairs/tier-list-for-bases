import assert from 'node:assert';
import { check, group } from './harness.mjs';
import {
	isImageData, parseFilmId, parseImageRef, posterAge, posterFilename, posterIdFromPath, posterNeed,
} from '../build-test/images.mjs';

const file = (linkpath) => ({ kind: 'file', linkpath });
const DAY = 86400000;
const NOW = 1000 * DAY;

group('parseImageRef');
await check('links, embeds, aliases and plain paths', () => {
	assert.deepEqual(parseImageRef('[[a.jpg]]'), file('a.jpg'));
	assert.deepEqual(parseImageRef('![[a.jpg]]'), file('a.jpg'));
	assert.deepEqual(parseImageRef('[[dir/a b.jpg|Cover]]'), file('dir/a b.jpg'));
	assert.deepEqual(parseImageRef('![[a.jpg|200]]'), file('a.jpg'));
	assert.deepEqual(parseImageRef(' dir/a.jpg '), file('dir/a.jpg'));
});
await check('a list uses its first value, and an unquoted link still works', () => {
	assert.deepEqual(parseImageRef(['[[a.jpg]]', '[[b.jpg]]']), file('a.jpg'));
	assert.deepEqual(parseImageRef([['a.jpg']]), file('a.jpg'));
});
await check('blank values are no image', () => {
	for (const raw of [undefined, null, '', ' ', [], '[[]]', '[[|x]]']) assert.equal(parseImageRef(raw).kind, 'none');
});
await check('anything with a URL scheme is remote', () => {
	for (const raw of ['http://x.test/a.jpg', 'HTTPS://x.test/a.jpg', '[[https://x.test/a.jpg]]', 'data:image/png;base64,AA', 'file:///a.jpg'])
		assert.equal(parseImageRef(raw).kind, 'remote', raw);
});

group('poster filenames');
await check('name and id round-trip', () => {
	assert.equal(posterFilename(42), 'tmdb-movie-42.jpg');
	assert.equal(posterIdFromPath('Files/tmdb-movie-42.jpg'), 42);
});
await check('similar names are not ours', () => {
	for (const path of ['tmdb-movie-42 1.jpg', 'my-tmdb-movie-42.jpg', 'tmdb-movie-42.png', 'tmdb-movie-0.jpg', 'tmdb-movie-x.jpg', 'tmdb-movie-42.jpg/a.jpg'])
		assert.equal(posterIdFromPath(path), null, path);
});

group('parseFilmId');
await check('whole positive numbers, as number or text', () => {
	assert.deepEqual(parseFilmId(12), { kind: 'valid', id: 12 });
	assert.deepEqual(parseFilmId(' 12 '), { kind: 'valid', id: 12 });
});
await check('blank is empty', () => {
	for (const raw of [undefined, null, '', ' ']) assert.equal(parseFilmId(raw).kind, 'empty');
});
await check('everything else is invalid and kept', () => {
	for (const raw of [0, -3, 1.5, 'abc', 'tt0123456', '1e3', 99999999999]) assert.equal(parseFilmId(raw).kind, 'invalid', String(raw));
	assert.equal(parseFilmId('abc').text, 'abc');
});

group('posterAge');
await check('149 days is fresh, 150 due, 179 due, 180 expired', () => {
	const at = (days) => posterAge(NOW - days * DAY, NOW);
	assert.deepEqual([0, 149, 150, 179, 180, 400].map(at), ['fresh', 'fresh', 'due', 'due', 'expired', 'expired']);
});

group('posterNeed');
const poster = (id, days = 0) => ({ ref: file('tmdb-movie-1.jpg'), found: true, poster: { id, downloaded: NOW - days * DAY } });
const valid = (id) => ({ kind: 'valid', id });
await check('no image needs one', () => {
	assert.equal(posterNeed({ ref: { kind: 'none' }, found: false, poster: null }, { kind: 'empty' }, NOW), 'missing');
});
await check("the user's own image is left alone, even remote or broken", () => {
	for (const image of [
		{ ref: { kind: 'remote' }, found: false, poster: null },
		{ ref: file('mine.jpg'), found: true, poster: null },
		{ ref: file('gone.jpg'), found: false, poster: null },
	]) assert.equal(posterNeed(image, valid(1), NOW), 'none');
});
await check('a deleted poster of ours is missing', () => {
	assert.equal(posterNeed({ ref: file('tmdb-movie-1.jpg'), found: false, poster: null }, valid(1), NOW), 'missing');
});
await check('a poster for a different id is missing', () => {
	assert.equal(posterNeed(poster(1), valid(2), NOW), 'missing');
	assert.equal(posterNeed(poster(1), { kind: 'empty' }, NOW), 'missing');
});
await check('age decides between nothing and a refresh', () => {
	assert.equal(posterNeed(poster(1, 10), valid(1), NOW), 'none');
	assert.equal(posterNeed(poster(1, 150), valid(1), NOW), 'refresh');
	assert.equal(posterNeed(poster(1, 200), valid(1), NOW), 'refresh');
});

group('isImageData');
await check('recognises images by content', () => {
	assert.ok(isImageData(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer));
	assert.ok(isImageData(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer));
	assert.ok(!isImageData(new TextEncoder().encode('<html>').buffer));
	assert.ok(!isImageData(new ArrayBuffer(0)));
});
