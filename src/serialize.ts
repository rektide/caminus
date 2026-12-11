import { sep } from "node:path";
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
	const resolved: ResolvedSerializeOptions = (opts as ResolvedSerializeOptions) ?? currentFactory();

	const valType = typeof val;
	if (valType === "number" || valType === "string") {
		const content = valType === "number" ? String(val) : (val as string);
		return resolved.writePrimitive(dir, content, resolved.writeOptions);
	} else if (valType === "function") {
		if (resolved.ignoreFunctions) {
			return undefined;
		}
		throw new Error("Unexpected function");
	}

	const entries = Object.entries(val as Record<string, unknown>);
	const existingFiles = await resolved.getDir(dir, resolved.dirMode);
	if (!dir.endsWith(sep)) {
		dir = dir + sep;
	}

	const allDone: Promise<unknown>[] = entries.map(([prop, childVal]) =>
		resolved.serialize(dir + prop, childVal, resolved),
	);

	allDone.push(resolved.recordType(dir, val, resolved));

	if (existingFiles) {
		const entryKeys = new Set(entries.map(([key]) => key));
		for (const file of existingFiles) {
			if (!entryKeys.has(file)) {
				allDone.push(resolved.rmdir(dir + sep + file));
			}
		}
	}

	return Promise.all(allDone);
}
export default serialize;
