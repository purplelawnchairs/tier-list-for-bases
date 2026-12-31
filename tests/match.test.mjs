import assert from 'node:assert';
import { check, group } from './harness.mjs';
import { acceptMatch, cleanTitle, clearlyDiffers, normaliseTitle, parseYear } from '../build-test/match.mjs';

const film = (id, title, year, originalTitle = title) => ({ id, title, originalTitle, year, overview: '', posterPath: '/x.jpg' });

group('cleanTitle');
await check("a trailing year goes when it is the note's year", () => {
	for (const title of ['Paper Harbour (1999)', 'Paper Harbour [1999]', 'Paper Harbour 1999', 'Paper Harbour - 1999'])
		assert.equal(cleanTitle(title, 1999), 'Paper Harbour', title);
});
await check('any other trailing number stays', () => {
	assert.equal(cleanTitle('Vantage 2049', 2017), 'Vantage 2049');
	assert.equal(cleanTitle('Paper Harbour (1998)', 1999), 'Paper Harbour (1998)');
	assert.equal(cleanTitle('Paper Harbour 1999', null), 'Paper Harbour 1999');
	assert.equal(cleanTitle('Route 11999', 1999), 'Route 11999');
});
await check('a title that is only a year is kept', () => {
	assert.equal(cleanTitle('1917', 1917), '1917');
	assert.equal(cleanTitle('(1917)', 1917), '(1917)');
});

group('normaliseTitle');
await check('case, accents and punctuation are ignored', () => {
	assert.equal(normaliseTitle("Zoë's Café: Part-Two!"), normaliseTitle('zoes cafe part two'));
});
await check('symbols and all-punctuation titles stay distinct', () => {
	assert.notEqual(normaliseTitle('+1'), normaliseTitle('1'));
	assert.notEqual(normaliseTitle('!!!'), normaliseTitle('???'));
});

group('parseYear');
await check('years, dates and text', () => {
	assert.equal(parseYear('1999'), 1999);
	assert.equal(parseYear('1999-03-31'), 1999);
	assert.equal(parseYear('March 1999'), 1999);
	for (const text of ['', 'soon', '99', '199999']) assert.equal(parseYear(text), null, text);
});

group('acceptMatch');
await check('one match is accepted', () => {
	assert.equal(acceptMatch('Paper Harbour', 1999, [film(1, 'PAPER HARBOUR', 1999), film(2, 'Paper Harbour II', 1999)])?.id, 1);
});
await check('a year either side is accepted, two is not', () => {
	assert.equal(acceptMatch('Paper Harbour', 1999, [film(1, 'Paper Harbour', 2000)])?.id, 1);
	assert.equal(acceptMatch('Paper Harbour', 1999, [film(1, 'Paper Harbour', 1998)])?.id, 1);
	assert.equal(acceptMatch('Paper Harbour', 1999, [film(1, 'Paper Harbour', 2001)]), null);
});
await check('several matches are not', () => {
	assert.equal(acceptMatch('Paper Harbour', 1999, [film(1, 'Paper Harbour', 1999), film(2, 'Paper Harbour', 2000)]), null);
});
await check('a remake outside the years does not get in the way', () => {
	assert.equal(acceptMatch('Paper Harbour', 1999, [film(1, 'Paper Harbour', 1999), film(2, 'Paper Harbour', 2020)])?.id, 1);
});
await check('none, no year on the note, and no year on the film are not', () => {
	assert.equal(acceptMatch('Paper Harbour', 1999, []), null);
	assert.equal(acceptMatch('Paper Harbour', null, [film(1, 'Paper Harbour', 1999)]), null);
	assert.equal(acceptMatch('Paper Harbour', 1999, [film(1, 'Paper Harbour', null)]), null);
});

group('clearlyDiffers');
await check('same film, dropped subtitle and original title are fine', () => {
	assert.ok(!clearlyDiffers('Paper Harbour', 1999, film(1, 'Paper Harbour', 2000)));
	assert.ok(!clearlyDiffers('Paper Harbour', 1999, film(1, 'Paper Harbour: The Return', 1999)));
	assert.ok(!clearlyDiffers('Le Port', null, film(1, 'Paper Harbour', 1999, 'Le Port')));
});
await check('another title or a distant year is not', () => {
	assert.ok(clearlyDiffers('Paper Harbour', 1999, film(1, 'Glass Orchard', 1999)));
	assert.ok(clearlyDiffers('Paper Harbour', 1999, film(1, 'Paper Harbour', 2015)));
	assert.ok(clearlyDiffers('Up', null, film(1, 'Upstream', null)));
});
