/** Pure geometry for dragging. */

/**
 * How far to scroll this frame while a card is held near the top or bottom edge: negative
 * scrolls up. Speed rises toward the edge, and stays at full speed beyond it.
 */
export function edgeScroll(
	y: number,
	top: number,
	bottom: number,
	zone: number,
	maxStep: number
): number {
	// In a very short view the two zones would overlap and fight each other.
	const reach = Math.min(zone, (bottom - top) / 3);
	if (reach <= 0) return 0;

	const intoTop = top + reach - y;
	if (intoTop > 0) return -Math.min(intoTop / reach, 1) * maxStep;
	const intoBottom = y - (bottom - reach);
	if (intoBottom > 0) return Math.min(intoBottom / reach, 1) * maxStep;
	return 0;
}

export function movedBeyond(
	from: { x: number; y: number },
	to: { x: number; y: number },
	threshold: number
): boolean {
	return Math.hypot(to.x - from.x, to.y - from.y) >= threshold;
}
