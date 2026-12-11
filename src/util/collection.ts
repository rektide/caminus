export function mapInPlace<T, U = T>(
	collection: T[],
	fn: (value: T, index: number, array: T[]) => U,
): U[] {
	const target = collection as unknown as U[];
	for (let i = 0; i < collection.length; ++i) {
		target[i] = fn(collection[i]!, i, collection);
	}
	return target;
}
export default mapInPlace;
