let failures = 0;
let passes = 0;

export function group(name) {
	console.log(`\n-- ${name} --`);
}

/** `fn` may be async, in which case the call has to be awaited. */
export async function check(name, fn) {
	try {
		await fn();
		passes++;
		console.log(`  ok  ${name}`);
	} catch (e) {
		failures++;
		console.log(`FAIL  ${name}\n      ${e.message}`);
	}
}

export function summary() {
	console.log(failures ? `\n${failures} failed, ${passes} passed\n` : `\n${passes} passed\n`);
	return failures;
}
