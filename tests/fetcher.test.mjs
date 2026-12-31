import assert from 'node:assert';
import { check, group } from './harness.mjs';
// The test build splits shared code into chunks, so both files see the same error classes.
import { PosterFetcher } from '../build-test/fetcher.mjs';
import { TmdbClient } from '../build-test/tmdb.mjs';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).buffer;
const CONFIG = { images: { secure_base_url: 'https://images.test/t/p/', poster_sizes: ['w92', 'w154', 'w185', 'w342'] } };
const ok = (json) => ({ status: 200, headers: {}, json, arrayBuffer: new ArrayBuffer(0) });
const status = (code, headers = {}) => ({ status: code, headers, json: {}, arrayBuffer: new ArrayBuffer(0) });
const movie = (id, title, year, poster = `/${id}.jpg`) => ({ id, title, original_title: title, release_date: year ? `${year}-05-01` : '', overview: '', poster_path: poster });

const MOVIES = [
	movie(1, 'Paper Harbour', 1999), movie(2, 'Glass Orchard', 2005), movie(3, 'Twin Lanterns', 2010),
	movie(4, 'Twin Lanterns', 2011), movie(5, 'No Picture', 2012, null),
];

/** A TMDB that never touches a network. `override` may answer or throw for any URL. */
function setup({ override = () => undefined, existing = {}, movies = MOVIES, linkOk = true } = {}) {
	const calls = [];
	const sleeps = [];
	const saved = [];
	const links = [];
	const files = { ...existing };
	let clock = 0;
	let active = 0;
	let peak = 0;

	const request = async (req) => {
		calls.push(req);
		active++;
		peak = Math.max(peak, active);
		await new Promise((resolve) => setTimeout(resolve, 1));
		active--;
		const special = override(req.url, calls.length);
		if (special) return special;
		const url = new URL(req.url);
		if (url.host === 'images.test') return { ...ok(null), arrayBuffer: JPEG };
		if (url.pathname === '/3/configuration') return ok(CONFIG);
		if (url.pathname === '/3/search/movie') {
			const query = url.searchParams.get('query').toLowerCase();
			return ok({ results: movies.filter((m) => m.title.toLowerCase().includes(query)), total_pages: 1 });
		}
		const found = movies.find((m) => url.pathname === `/3/movie/${m.id}`);
		return found ? ok(found) : status(404);
	};
	const client = new TmdbClient(request, () => 'made-up-token', async (ms) => { sleeps.push(ms); clock += ms; }, () => clock);
	const store = {
		find: (id) => files[id] ?? null,
		save: async (id) => { saved.push(id); files[id] = { path: `tmdb-movie-${id}.jpg`, stale: false }; return files[id].path; },
		link: async (job, id, path) => { links.push([job.path, id, path]); return linkOk; },
	};
	return { fetcher: new PosterFetcher(client, store, () => 'w154'), client, calls, sleeps, saved, links, peak: () => peak };
}

const note = (title, year, id) => ({
	path: `${title}.md`, title, year,
	filmId: id === undefined ? { kind: 'empty' } : typeof id === 'number' ? { kind: 'valid', id } : { kind: 'invalid', text: id },
});
const live = () => new AbortController().signal;
const kinds = (result) => result.outcomes.map((o) => o.kind + (o.reason ? `:${o.reason}` : ''));
const count = (calls, part) => calls.filter((c) => c.url.includes(part)).length;

group('a run');
await check('search, film, configuration, image, then link', async () => {
	const t = setup();
	const result = await t.fetcher.run([note('Paper Harbour', 1999)], live());
	assert.deepEqual(kinds(result), ['downloaded']);
	assert.deepEqual(t.links, [['Paper Harbour.md', 1, 'tmdb-movie-1.jpg']]);
	assert.equal(t.calls.length, 4);
	assert.equal(t.calls[3].url, 'https://images.test/t/p/w154/1.jpg');
});
await check('the token is a header on API calls only, and never in a URL', async () => {
	const t = setup();
	await t.fetcher.run([note('Paper Harbour', 1999)], live());
	for (const call of t.calls) {
		assert.ok(!call.url.includes('made-up-token'));
		assert.equal(call.headers.Authorization, call.url.includes('images.test') ? undefined : 'Bearer made-up-token');
		assert.equal(call.throw, false);
	}
});
await check('a second run downloads nothing', async () => {
	const t = setup();
	await t.fetcher.run([note('Paper Harbour', 1999, 1)], live());
	const before = t.calls.length;
	assert.deepEqual(kinds(await t.fetcher.run([note('Paper Harbour', 1999, 1)], live())), ['present']);
	assert.equal(t.calls.length, before);
});
await check('notes sharing an id share one download', async () => {
	const t = setup();
	const result = await t.fetcher.run([note('Paper Harbour', 1999, 1), note('Paper Harbour copy', 1999, 1), note('Paper Harbour again', 1999, 1)], live());
	assert.deepEqual(kinds(result), ['downloaded', 'present', 'present']);
	assert.equal(count(t.calls, 'images.test'), 1);
	assert.deepEqual(t.saved, [1]);
	assert.equal(t.links.length, 3);
});
await check('an old poster is requested again', async () => {
	const t = setup({ existing: { 1: { path: 'tmdb-movie-1.jpg', stale: true } } });
	assert.deepEqual(kinds(await t.fetcher.run([note('Paper Harbour', 1999, 1)], live())), ['downloaded']);
	assert.deepEqual(t.saved, [1]);
});
await check('configuration is asked for once', async () => {
	const t = setup();
	await t.fetcher.run([note('Paper Harbour', 1999, 1)], live());
	await t.fetcher.run([note('Glass Orchard', 2005, 2)], live());
	assert.equal(count(t.calls, '/configuration'), 1);
});
await check('configuration is asked for once by films fetched together', async () => {
	const t = setup();
	await t.fetcher.run([note('Paper Harbour', 1999, 1), note('Glass Orchard', 2005, 2), note('Twin Lanterns', 2010, 3)], live());
	assert.equal(count(t.calls, '/configuration'), 1);
});
await check('never more than 3 requests at once', async () => {
	const movies = Array.from({ length: 20 }, (_, i) => movie(i + 1, `Film ${i + 1}`, 2000));
	const t = setup({ movies });
	const searches = movies.map((m) => t.client.search(m.title, null, live()));
	await Promise.all([t.fetcher.run(movies.map((m) => note(m.title, 2000, m.id)), live()), ...searches]);
	assert.equal(t.peak(), 3);
	assert.equal(t.saved.length, 20);
});

group('matching');
await check('several matches, none, and no year go to the picker', async () => {
	const t = setup();
	const result = await t.fetcher.run([note('Twin Lanterns', 2010), note('Unknown Film', 2010), note('Paper Harbour', null)], live());
	assert.deepEqual(kinds(result), ['needs-match', 'needs-match', 'needs-match']);
	assert.equal(result.outcomes[0].candidates.length, 2);
	assert.equal(count(t.calls, 'query='), 2, 'a note without a year is not searched for');
	assert.equal(t.links.length, 0);
});
await check('a namesake beyond the first page prevents a match', async () => {
	const t = setup({
		override: (url) => {
			if (!url.includes('/search/')) return undefined;
			if (url.includes('primary_release_year=2000')) return ok({ results: [movie(9, 'Paper Harbour', 2000)], total_pages: 1 });
			return ok({ results: [movie(1, 'Paper Harbour', 1999)], total_pages: 40 });
		},
	});
	assert.deepEqual(kinds(await t.fetcher.run([note('Paper Harbour', 1999)], live())), ['needs-match']);
});
await check('a typed id for another film is used, and reported', async () => {
	const t = setup();
	const result = await t.fetcher.run([note('Paper Harbour', 1999, 2), note('Glass Orchard', 2005, 2)], live());
	assert.deepEqual(kinds(result), ['downloaded', 'present']);
	assert.deepEqual(result.outcomes.map((o) => o.differs), [true, false]);
});

group('failures');
await check('an invalid id is reported without a request, and the rest go on', async () => {
	const t = setup();
	const result = await t.fetcher.run([note('Bad', 2000, 'abc'), note('Paper Harbour', 1999, 1)], live());
	assert.deepEqual(kinds(result), ['failed:invalid-id', 'downloaded']);
	assert.equal(result.stopped, null);
});
await check('a 404 fails one note only', async () => {
	const t = setup();
	assert.deepEqual(kinds(await t.fetcher.run([note('Gone', 2000, 777), note('Paper Harbour', 1999, 1)], live())), ['failed:not-found', 'downloaded']);
});
await check('no poster fails one note and writes nothing', async () => {
	const t = setup();
	assert.deepEqual(kinds(await t.fetcher.run([note('No Picture', 2012, 5)], live())), ['failed:no-poster']);
	assert.equal(t.links.length + t.saved.length, 0);
});
await check('a body that is not an image is not saved', async () => {
	const t = setup({ override: (url) => (url.includes('images.test') ? ok(null) : undefined) });
	assert.deepEqual(kinds(await t.fetcher.run([note('Paper Harbour', 1999, 1)], live())), ['failed:bad-image']);
	assert.equal(t.saved.length, 0);
});
await check('a 401 stops the run', async () => {
	const t = setup({ override: () => status(401) });
	const jobs = Array.from({ length: 10 }, (_, i) => note(`Film ${i}`, 2000, i + 1));
	const result = await t.fetcher.run(jobs, live());
	assert.equal(result.stopped, 'token');
	assert.ok(t.calls.length <= 3, `${t.calls.length} requests`);
});
await check('a 401 from the image host does not blame the token', async () => {
	const t = setup({ override: (url) => (url.includes('images.test') ? status(401) : undefined) });
	const result = await t.fetcher.run([note('Paper Harbour', 1999, 1)], live());
	assert.equal(result.stopped, null);
	assert.deepEqual(kinds(result), ['failed:server']);
});
await check('no connection stops the run and hides the original error', async () => {
	const t = setup({ override: () => { throw new Error('net::ERR made-up-token'); } });
	const result = await t.fetcher.run([note('Paper Harbour', 1999, 1), note('Glass Orchard', 2005, 2)], live());
	assert.equal(result.stopped, 'offline');
	assert.ok(!JSON.stringify(result).includes('made-up-token'));
});
await check('a 429 waits for Retry-After, then succeeds', async () => {
	const t = setup({ override: (url, n) => (n === 1 ? status(429, { 'Retry-After': '7' }) : undefined) });
	assert.deepEqual(kinds(await t.fetcher.run([note('Paper Harbour', 1999, 1)], live())), ['downloaded']);
	assert.deepEqual(t.sleeps, [7000]);
});
await check('endless 429s stop the run after a few tries', async () => {
	const t = setup({ override: () => status(429, { 'retry-after': '1' }) });
	const result = await t.fetcher.run([note('Paper Harbour', 1999, 1)], live());
	assert.equal(result.stopped, 'busy');
	assert.equal(t.calls.length, 4);
});
await check('a note changed meanwhile is reported', async () => {
	const t = setup({ linkOk: false });
	assert.deepEqual(kinds(await t.fetcher.run([note('Paper Harbour', 1999, 1)], live())), ['failed:changed']);
});

group('cancelling');
await check('nothing is saved or linked after a cancel', async () => {
	const abort = new AbortController();
	const t = setup({ override: (url) => { if (url.includes('images.test')) abort.abort(); return undefined; } });
	const result = await t.fetcher.run([note('Paper Harbour', 1999, 1), note('Glass Orchard', 2005, 2)], abort.signal);
	assert.equal(result.stopped, 'cancelled');
	assert.equal(t.links.length + t.saved.length, 0);
});
await check('a cancel does not wait for a request that never answers', async () => {
	const abort = new AbortController();
	const t = setup({ override: () => new Promise(() => undefined) });
	setTimeout(() => abort.abort(), 10);
	assert.equal((await t.fetcher.run([note('Paper Harbour', 1999, 1)], abort.signal)).stopped, 'cancelled');
});
await check('a run cancelled before it starts sends nothing', async () => {
	const abort = new AbortController();
	abort.abort();
	const t = setup();
	assert.equal((await t.fetcher.run([note('Paper Harbour', 1999, 1)], abort.signal)).stopped, 'cancelled');
	assert.equal(t.calls.length, 0);
});
await check('progress counts every note', async () => {
	const t = setup();
	const seen = [];
	await t.fetcher.run([note('Paper Harbour', 1999, 1), note('Bad', 2000, 'x')], live(), (done, total) => seen.push(`${done}/${total}`));
	assert.deepEqual(seen, ['1/2', '2/2']);
});
