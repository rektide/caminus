import { join } from "node:path";
import type { ResolvedSerializeOptions } from "./defaults.js";

export async function recordType(
	path: string,
	val: unknown,
	opts: ResolvedSerializeOptions,
): Promise<unknown> {
	if (Array.isArray(val)) {
		const typePath = join(path, "@type");
		return opts.writePrimitive(typePath, "@collection", opts.writeOptions);
	}
	return undefined;
}
export default recordType;
