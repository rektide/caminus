import { join } from "node:path";
import {
	currentFactory,
	type ResolvedSerializeOptions,
	type SerializeOptions,
} from "./serialize/defaults.js";

export type {
	ResolvedSerializeOptions,
	SerializeOptions,
	WritePrimitiveOptions,
} from "./serialize/defaults.js";

/**
 * Export JS objects and primitives to the filesystem.
 */
export async function serialize(
	dir: string,
	val: unknown,
	opts?: SerializeOptions,
): Promise<unknown> {
	const resolved: ResolvedSerializeOptions = opts
		? { ...currentFactory(), ...opts }
		: currentFactory();

	if (typeof val === "function") {
		if (resolved.ignoreFunctions) {
			return undefined;
		}
		throw new Error("Unexpected function");
	}

	if (val === null || typeof val !== "object") {
		const content = typeof val === "string" ? val : String(val);
		return resolved.writePrimitive(dir, content, resolved.writeOptions);
	}

	// grab state snapshot before going async
	const entries = Object.entries(val);
	// wait for dir to be created or get existing contents
	const existingFiles = await resolved.getDir(dir, resolved.dirMode);

	// iterate through entries & serialize them all
	const allDone: Promise<unknown>[] = entries.map(([prop, childVal]) =>
		resolved.serialize(join(dir, prop), childVal, resolved),
	);

	// record any special-ness of this object (e.g. @type for arrays)
	allDone.push(resolved.recordType(dir, val, resolved));

	// delete any stray files we had about
	if (existingFiles) {
		const keepKeys = new Set(entries.map(([key]) => key));
		if (Array.isArray(val)) {
			keepKeys.add("@type");
		}
		for (const file of existingFiles) {
			if (!keepKeys.has(file)) {
				allDone.push(resolved.rmdir(join(dir, file)));
			}
		}
	}

	return Promise.all(allDone);
}
export default serialize;
