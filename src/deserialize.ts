import { join } from "node:path";
import {
	currentFactory,
	type DeserializeOptions,
	type ResolvedDeserializeOptions,
} from "./deserialize/defaults.js";

export type { DeserializeOptions, ResolvedDeserializeOptions } from "./deserialize/defaults.js";

export async function deserialize<T = unknown>(
	path: string,
	val?: T,
	opts?: DeserializeOptions,
): Promise<T> {
	const resolved: ResolvedDeserializeOptions = opts
		? { ...currentFactory(), ...opts }
		: currentFactory();

	const fileStat = await resolved.stat(path);
	// handle primitives
	if (resolved.isPrimitive(fileStat)) {
		return (await resolved.readPrimitive(path)) as T;
	}

	// find contents of directory
	const files = await resolved.readdir(path);
	// map each filename to the key it'll have
	const keys = files.map((filename) => resolved.resolveName(filename));

	const hadVal = val !== undefined && val !== null;
	const targetObj = hadVal ? (val as Record<PropertyKey, unknown>) : undefined;
	const hadKeys = targetObj && resolved.cleanup ? Object.keys(targetObj) : undefined;
	// as we iterate we remove keys we see, leaving only dangling keys to clean up
	const dirtyKeys = hadKeys && hadKeys.length > 0 ? new Set<string>(hadKeys) : undefined;

	let typeIndex: number | undefined;
	const valuePromises = files.map((filename, i) => {
		const key = keys[i]!;
		if (filename === "@type") {
			typeIndex = i;
		}
		if (dirtyKeys) {
			dirtyKeys.delete(String(key));
		}
		const current = targetObj ? targetObj[key] : undefined;
		return resolved.deserialize(join(path, filename), current, resolved);
	});

	const values = await Promise.all(valuePromises);

	// marshal target into the right container now that we know @type
	const type = typeIndex !== undefined ? values[typeIndex] : undefined;
	const isArray = typeof type === "string" && type.trim() === "@collection";

	let target: Record<PropertyKey, unknown>;
	if (!targetObj) {
		target = isArray ? ([] as unknown as Record<PropertyKey, unknown>) : {};
	} else {
		const haveArray = resolved.arrayCheck(targetObj);
		if (isArray) {
			if (!haveArray) {
				throw new Error("Expected `val` array");
			}
		} else if (haveArray) {
			throw new Error("Expected `val` object");
		}
		target = targetObj;
	}

	if (resolved.pre) {
		resolved.pre(keys, values);
	}

	// assign key/values
	for (let i = 0; i < keys.length; ++i) {
		const key = keys[i]!;
		target[key] = values[i];
	}

	// remove left-over properties
	if (dirtyKeys) {
		for (const key of dirtyKeys) {
			resolved.clean(target, key);
		}
	}

	return target as T;
}
export default deserialize;
