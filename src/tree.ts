import {
	META_SCHEMA,
	META_TYPE,
	decodeSegment,
	encodePath,
	encodeSegment,
	isMetaSegment,
	joinPath,
	normalizePath,
	relativeSymlinkTarget,
} from "./path.js";
import {
	SchemaRegistry,
	SymlinkRef,
	codecAtPath,
	compileSchema,
	encodeTypedArray,
	formatTypeList,
	inferSchema,
	isBinaryLeaf,
	isOpaqueLeaf,
	parseTypeList,
	type CompiledCodec,
	type JsonSchema,
} from "./schema.js";
import { resolvePath, type BatchOp, type Store } from "./store.js";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface WriteTreeOptions {
	/** Explicit portable JSON Schema (otherwise inferred and deduplicated in `@schemas/`). */
	readonly schema?: JsonSchema;
	/** Optional named schema under `@schemas/<name>.json` instead of content-hash naming. */
	readonly schemaName?: string;
	/** Extra TS / MIME / schema tags appended after the hard structural type in `@type`. */
	readonly typeTags?: readonly string[];
	/** Shared registry for schema deduplication and compiled codec caching. */
	readonly registry?: SchemaRegistry;
	/** When false, skips writing `@schema` symlink (e.g. raw untyped Caminus mode). Default true. */
	readonly writeSchema?: boolean;
}

export interface ReadTreeOptions {
	/** Explicit schema override (if omitted, reads `@schema` symlink or falls back to `@type`). */
	readonly schema?: JsonSchema;
	/** Shared registry for compiled codec caching. */
	readonly registry?: SchemaRegistry;
	/** How to materialize user-space symlinks: `"ref"` (default, lossless) or `"follow"`. */
	readonly symlinks?: "ref" | "follow";
	/**
	 * Optional existing object/array to hydrate in place (preserving object/proxy identity).
	 * Matching nested containers are hydrated recursively in place as well.
	 */
	readonly target?: Record<PropertyKey, unknown> | unknown[];
	/** When hydrating `target` in place, remove keys not present in the store (default `true`). */
	readonly cleanup?: boolean;
}

function hardTypeOf(value: unknown): string {
	if (value === null) return "null";
	if (value instanceof SymlinkRef) return "symlink";
	if (isBinaryLeaf(value)) return "bytes";
	if (Array.isArray(value)) return "array";
	return typeof value;
}

function encodeLeafUnchecked(value: unknown): Uint8Array {
	if (isBinaryLeaf(value)) return encodeTypedArray(value);
	if (typeof value === "string") return textEncoder.encode(value);
	if (typeof value === "number" || typeof value === "boolean") {
		return textEncoder.encode(String(value));
	}
	if (value === null) return textEncoder.encode("null");
	throw new Error(`Unsupported leaf value: ${typeof value}`);
}

function collectWriteOps(
	path: string,
	value: unknown,
	codec: CompiledCodec | undefined,
	ops: BatchOp[],
): void {
	if (value instanceof SymlinkRef) {
		ops.push({ op: "symlink", path, target: value.target });
		return;
	}

	if (isOpaqueLeaf(value)) {
		const data =
			codec && codec.matchesValue(value) ? codec.encodeLeaf(value) : encodeLeafUnchecked(value);
		ops.push({ op: "putFile", path, data });
		return;
	}

	if (Array.isArray(value)) {
		ops.push({ op: "mkdir", path });
		for (let i = 0; i < value.length; i++) {
			const childPath = joinPath(path, String(i));
			collectWriteOps(childPath, value[i], codec?.itemCodec(i), ops);
		}
		return;
	}

	ops.push({ op: "mkdir", path });
	for (const [key, childVal] of Object.entries(value as Record<string, unknown>)) {
		if (childVal === undefined || typeof childVal === "function") {
			continue;
		}
		const childPath = joinPath(path, encodeSegment(key));
		collectWriteOps(childPath, childVal, codec?.childCodec(key), ops);
	}
}

/**
 * Serializes a JS value tree into `store` at `rootPath` as a single batch.
 *
 * - Container schemas are stored once in `@schemas/` and linked from `rootPath/@schema`
 *   via a relative symlink; nested objects and array items inherit their schema.
 * - Packed `Uint8Array` and `TypedArray` values are written as single binary leaf files.
 * - `SymlinkRef` values become real store symlinks.
 */
export async function writeTree(
	store: Store,
	rootPath: string,
	value: unknown,
	options: WriteTreeOptions = {},
): Promise<{ schemaPath?: string; codec: CompiledCodec }> {
	const normRoot = normalizePath(rootPath);
	const registry = options.registry ?? new SchemaRegistry();
	const schema = options.schema ?? inferSchema(value);
	const writeSchema = options.writeSchema ?? true;

	let schemaPath: string | undefined;
	let codec: CompiledCodec;

	const isContainer = !isOpaqueLeaf(value);

	if (writeSchema && isContainer) {
		const stored = await registry.ensureStored(store, schema, options.schemaName);
		schemaPath = stored.path;
		codec = stored.codec;
	} else {
		codec = compileSchema(schema);
	}

	const ops: BatchOp[] = [];
	if (normRoot !== "") {
		ops.push({ op: "deleteTree", path: normRoot });
	}

	collectWriteOps(normRoot, value, codec, ops);

	if (isContainer) {
		const hard = hardTypeOf(value);
		ops.push({
			op: "putFile",
			path: joinPath(normRoot, META_TYPE),
			data: formatTypeList(hard, options.typeTags),
		});
		if (schemaPath !== undefined) {
			const linkPath = joinPath(normRoot, META_SCHEMA);
			ops.push({
				op: "symlink",
				path: linkPath,
				target: relativeSymlinkTarget(linkPath, schemaPath),
			});
		}
	}

	await store.batch(ops);
	return schemaPath !== undefined ? { schemaPath, codec } : { codec };
}

async function readNode(
	store: Store,
	path: string,
	inheritedCodec: CompiledCodec | undefined,
	registry: SchemaRegistry,
	symlinkMode: "ref" | "follow",
	existingTarget: unknown,
	cleanup: boolean,
): Promise<unknown> {
	const entry = await store.get(path);
	if (!entry) {
		return undefined;
	}

	if (entry.kind === "symlink") {
		if (symlinkMode === "ref") {
			return new SymlinkRef(entry.target);
		}
		const resolved = await resolvePath(store, path);
		if (!resolved.entry) {
			return undefined;
		}
		return readNode(
			store,
			resolved.path,
			inheritedCodec,
			registry,
			symlinkMode,
			existingTarget,
			cleanup,
		);
	}

	if (entry.kind === "file") {
		if (
			inheritedCodec &&
			inheritedCodec.kind !== "any" &&
			inheritedCodec.kind !== "object" &&
			inheritedCodec.kind !== "array"
		) {
			return inheritedCodec.decodeLeaf(entry.data);
		}
		return textDecoder.decode(entry.data);
	}

	const localSchemaPath = joinPath(path, META_SCHEMA);
	const localCodec = await registry.loadCodec(store, localSchemaPath);
	const codec = localCodec ?? inheritedCodec;

	let isArray = codec?.kind === "array";
	if (!codec || codec.kind === "any") {
		const typeBytes = await store.readFile(joinPath(path, META_TYPE));
		if (typeBytes) {
			const typeList = parseTypeList(typeBytes);
			isArray = typeList.hard === "array" || typeList.hard === "@collection";
		}
	}

	const items = await store.list(path);
	if (isArray) {
		const arr: unknown[] = Array.isArray(existingTarget) ? existingTarget : [];
		const seenIndices = new Set<number>();
		let maxIndex = -1;

		for (const item of items) {
			if (isMetaSegment(item.name)) continue;
			const key = decodeSegment(item.name);
			const idx = Number(key);
			if (!Number.isInteger(idx) || idx < 0) continue;
			seenIndices.add(idx);
			if (idx > maxIndex) maxIndex = idx;
			arr[idx] = await readNode(
				store,
				joinPath(path, item.name),
				codec?.itemCodec(idx),
				registry,
				symlinkMode,
				arr[idx],
				cleanup,
			);
		}

		if (cleanup) {
			arr.length = maxIndex + 1;
			for (let i = 0; i < arr.length; i++) {
				if (!seenIndices.has(i)) {
					Reflect.deleteProperty(arr, i);
				}
			}
		}
		return arr;
	}

	const canReuseObj =
		existingTarget !== null &&
		typeof existingTarget === "object" &&
		!Array.isArray(existingTarget) &&
		!isOpaqueLeaf(existingTarget);
	const obj: Record<PropertyKey, unknown> = canReuseObj
		? (existingTarget as Record<PropertyKey, unknown>)
		: {};
	const dirtyKeys = cleanup && canReuseObj ? new Set<string>(Object.keys(obj)) : undefined;

	for (const item of items) {
		if (isMetaSegment(item.name)) continue;
		const key = decodeSegment(item.name);
		dirtyKeys?.delete(key);
		obj[key] = await readNode(
			store,
			joinPath(path, item.name),
			codec?.childCodec(key),
			registry,
			symlinkMode,
			obj[key],
			cleanup,
		);
	}

	if (dirtyKeys) {
		for (const staleKey of dirtyKeys) {
			delete obj[staleKey];
		}
	}

	return obj;
}

/**
 * Deserializes a tree from `store` at `rootPath` using its linked `@schema`
 * (cached and compiled in `registry`), an explicit schema override, or `@type` fallback.
 * When `options.target` is supplied, hydrates it in place (preserving proxy identity).
 */
export async function readTree<T = unknown>(
	store: Store,
	rootPath: string,
	options: ReadTreeOptions = {},
): Promise<T | undefined> {
	const normRoot = normalizePath(rootPath);
	const registry = options.registry ?? new SchemaRegistry();
	const explicitCodec = options.schema ? compileSchema(options.schema) : undefined;
	const symlinkMode = options.symlinks ?? "ref";
	const cleanup = options.cleanup ?? true;
	return (await readNode(
		store,
		normRoot,
		explicitCodec,
		registry,
		symlinkMode,
		options.target,
		cleanup,
	)) as T | undefined;
}

/**
 * Decodes a single leaf file's bytes at `logicalPath` beneath `rootPath` using the
 * cached compiled codec for `rootPath` (falling back to UTF-8 string if untyped).
 */
export async function decodeLeafAt(
	store: Store,
	rootPath: string,
	logicalPath: readonly string[],
	bytes: Uint8Array,
	options: { readonly registry?: SchemaRegistry; readonly schema?: JsonSchema } = {},
): Promise<unknown> {
	const normRoot = normalizePath(rootPath);
	const registry = options.registry ?? new SchemaRegistry();
	const rootCodec = options.schema
		? compileSchema(options.schema)
		: await registry.loadCodec(store, joinPath(normRoot, META_SCHEMA));
	const leafCodec = codecAtPath(rootCodec, logicalPath);
	if (
		leafCodec &&
		leafCodec.kind !== "any" &&
		leafCodec.kind !== "object" &&
		leafCodec.kind !== "array"
	) {
		return leafCodec.decodeLeaf(bytes);
	}
	return textDecoder.decode(bytes);
}

/**
 * Fast incremental property write (designed for `pr0x` `set` trap integration).
 *
 * When the cached root codec already knows `logicalPath` and `value` matches that
 * leaf codec, performs a single direct `store.putFile` with zero schema churn.
 * Otherwise updates the subtree cleanly and refreshes `@schema` when needed.
 */
export async function writeField(
	store: Store,
	rootPath: string,
	logicalPath: readonly string[],
	value: unknown,
	options: { readonly registry?: SchemaRegistry } = {},
): Promise<{ fastPath: boolean }> {
	if (logicalPath.length === 0) {
		throw new Error("writeField requires a non-empty logicalPath");
	}
	const normRoot = normalizePath(rootPath);
	const registry = options.registry ?? new SchemaRegistry();
	const rootCodec = await registry.loadCodec(store, joinPath(normRoot, META_SCHEMA));
	const targetCodec = codecAtPath(rootCodec, logicalPath);
	const fieldPath = joinPath(normRoot, encodePath(logicalPath));

	if (
		targetCodec &&
		targetCodec.kind !== "object" &&
		targetCodec.kind !== "array" &&
		targetCodec.kind !== "any" &&
		targetCodec.matchesValue(value)
	) {
		const existing = await store.stat(fieldPath);
		if (!existing || existing.kind === "file") {
			await store.putFile(fieldPath, targetCodec.encodeLeaf(value));
			return { fastPath: true };
		}
	}

	const ops: BatchOp[] = [{ op: "deleteTree", path: fieldPath }];
	const isContainer = !isOpaqueLeaf(value);

	if (isContainer) {
		const subSchema = inferSchema(value);
		const stored = await registry.ensureStored(store, subSchema);
		collectWriteOps(fieldPath, value, stored.codec, ops);
		ops.push({
			op: "putFile",
			path: joinPath(fieldPath, META_TYPE),
			data: formatTypeList(hardTypeOf(value)),
		});
		const linkPath = joinPath(fieldPath, META_SCHEMA);
		ops.push({
			op: "symlink",
			path: linkPath,
			target: relativeSymlinkTarget(linkPath, stored.path),
		});
	} else {
		collectWriteOps(fieldPath, value, undefined, ops);
		const parentLogical = logicalPath.slice(0, -1);
		const parentDir =
			parentLogical.length === 0 ? normRoot : joinPath(normRoot, encodePath(parentLogical));
		const leafKey = logicalPath[logicalPath.length - 1]!;
		const parentSchemaPath = joinPath(parentDir, META_SCHEMA);
		const parentCodec = await registry.loadCodec(store, parentSchemaPath);
		if (parentCodec && parentCodec.kind === "object") {
			const nextProps: Record<string, JsonSchema> = {
				...parentCodec.schema.properties,
				[leafKey]: inferSchema(value),
			};
			const nextSchema: JsonSchema = { ...parentCodec.schema, properties: nextProps };
			const stored = await registry.ensureStored(store, nextSchema);
			ops.push({
				op: "symlink",
				path: parentSchemaPath,
				target: relativeSymlinkTarget(parentSchemaPath, stored.path),
			});
		}
	}

	await store.batch(ops);
	return { fastPath: false };
}

/** Deletes a logical field or subtree from `rootPath` (matches `pr0x` `deleteProperty`). */
export async function deleteField(
	store: Store,
	rootPath: string,
	logicalPath: readonly string[],
): Promise<void> {
	if (logicalPath.length === 0) {
		throw new Error("deleteField requires a non-empty logicalPath");
	}
	const fieldPath = joinPath(normalizePath(rootPath), encodePath(logicalPath));
	await store.deleteTree(fieldPath);
}
