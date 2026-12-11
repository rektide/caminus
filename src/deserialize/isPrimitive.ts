import type { Stats } from "node:fs";

export function isPrimitive(stat: Stats): boolean {
	return !stat.isDirectory();
}
export default isPrimitive;
