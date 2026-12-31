// Runs the unit tests for the modules that do not need Obsidian. The view itself needs a
// live app and is verified there.
import { summary } from './harness.mjs';

// One at a time: files with async checks would otherwise run, and report, interleaved.
for (const name of ['tiers', 'images', 'match', 'layout', 'tmdb', 'fetcher']) {
	await import(`./${name}.test.mjs`);
}

process.exit(summary() ? 1 : 0);
