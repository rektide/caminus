import { sep } from "node:path";
import type { ResolvedSerializeOptions } from "./defaults.js";

export async function recordType(
	path: string,
	val: unknown,
	opts: ResolvedSerializeOptions,
): Promise<unknown> {
	if (Array.isArray(val)) {
		const dotArrayPath = path + sep + "@type";
		return opts.writePrimitive(dotArrayPath, "@collection", opts.writeOptions);
	}
	return undefined;
}
export default recordType;
