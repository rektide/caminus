import { sep } from "node:path";
import {
	currentFactory,
	type DeserializeOptions,
	type ResolvedDeserializeOptions,
} from "./deserialize/defaults.js";

export type {
	DeserializeOptions,
	ResolvedDeserializeOptions,
} from "./deserialize/defaults.js";

function drop(this: Record<PropertyKey, unknown>, key: PropertyKey): void {
	this[key] = undefined;
}

export async function deserialize<T = unknown>(
	path: string,
	val?: T,
	opts?: DeserializeOptions,
): Promise<T> {
	const resolved: ResolvedDeserializeOptions = (opts as ResolvedDeserializeOptions) ?? currentFactory();

	const fileStat = await resolved.stat(path);
	if (resolved.isPrimitive(fileStat)) {
		return (await resolved.readPrimitive(path)) as T;
	}

	const files = await resolved.readdir(path);
	path = path + sep;

	const keys = files.map((filename) => resolved.resolveName(filename));
	const hadVal = val !== undefined;
	const targetObj = hadVal ? (val as Record<PropertyKey, unknown>) : undefined;
	const hadKeys = targetObj && resolved.cleanup ? Object.keys(targetObj) : undefined;
	const dirtyKeys = hadKeys && hadKeys.length > 0 ? new Set<PropertyKey>(hadKeys) : undefined;

	let typeIndex: number | undefined;
	const valuePromises = files.map((filename, i) => {
		const key = keys[i]!;
		if (filename === "@type") {
			typeIndex = i;
		}
		if (dirtyKeys) {
			dirtyKeys.delete(key);
		}
		const current = targetObj ? targetObj[key] : undefined;
		return resolved.deserialize(path + filename, current, resolved);
	});

	const values = await Promise.all(valuePromises);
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

	for (let i = 0; i < keys.length; ++i) {
		const key = keys[i]!;
		target[key] = values[i];
	}

	if (dirtyKeys) {
		dirtyKeys.forEach(drop, target);
	}

	return target as T;
}
export default deserialize;
