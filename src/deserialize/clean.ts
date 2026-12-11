export function clean<T extends Record<PropertyKey, unknown>>(o: T, key: PropertyKey): T {
	(o as Record<PropertyKey, unknown>)[key] = undefined;
	return o;
}
export default clean;
