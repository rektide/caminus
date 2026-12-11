import { META_SCHEMAS, joinPath, normalizePath, resolveSymlinkTarget } from "./path.js";
import { $leaf, readFileFollow, resolvePath, type Store } from "./store.js";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export type TypedArrayTag =
	| "u8"
	| "i8"
	| "u16"
	| "i16"
	| "u32"
	| "i32"
	| "f32"
	| "f64"
	| "i64"
	| "u64";

export type TypedArrayInstance =
	| Uint8Array
	| Int8Array
	| Uint16Array
	| Int16Array
	| Uint32Array
	| Int32Array
	| Float32Array
	| Float64Array
	| BigInt64Array
	| BigUint64Array;

/**
 * Portable JSON Schema (Draft 2020-12 compatible) with binary/typed-array hints.
 * Stored as standard JSON in `@schemas/*.json` so other languages & tools can read it.
 */
export interface JsonSchema {
	readonly $id?: string;
	readonly $ref?: string;
	readonly $defs?: Readonly<Record<string, JsonSchema>>;
	readonly title?: string;
	readonly description?: string;
	readonly type?: "object" | "array" | "string" | "number" | "integer" | "boolean" | "null";
	readonly properties?: Readonly<Record<string, JsonSchema>>;
	readonly additionalProperties?: boolean | JsonSchema;
	readonly items?: JsonSchema;
	readonly prefixItems?: readonly JsonSchema[];
	readonly contentEncoding?: "binary";
	readonly contentMediaType?: string;
	readonly "x-typed-array"?: TypedArrayTag;
}

/** Parsed `@type` metadata list: line 1 is the hard structural type, lines 2+ are open tags/MIME/TS types. */
export interface TypeList {
	readonly hard: string;
	readonly extra: readonly string[];
	readonly all: readonly string[];
}

export function formatTypeList(hard: string, extra: readonly string[] = []): Uint8Array {
	const lines = [hard.trim(), ...extra.map((t) => t.trim()).filter(Boolean)];
	return textEncoder.encode(`${lines.join("\n")}\n`);
}

export function parseTypeList(bytes: Uint8Array): TypeList {
	const lines = textDecoder
		.decode(bytes)
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l.length > 0);
	const hard = lines[0] ?? "object";
	const extra = lines.slice(1);
	return { hard, extra, all: lines };
}

/**
 * First-class symlink reference in the JS data model.
 * Marked with {@link $leaf} so proxy layers (`pr0x` `aggro`) and serializers treat it as opaque.
 */
export class SymlinkRef {
	readonly [$leaf] = true;
	readonly target: string;

	constructor(target: string) {
		if (!target) {
			throw new Error("SymlinkRef target cannot be empty");
		}
		this.target = target;
	}
}

export function symlinkRef(target: string): SymlinkRef {
	return new SymlinkRef(target);
}

export function getTypedArrayTag(value: unknown): TypedArrayTag | undefined {
	if (value instanceof Uint8Array) return "u8";
	if (value instanceof Int8Array) return "i8";
	if (value instanceof Uint16Array) return "u16";
	if (value instanceof Int16Array) return "i16";
	if (value instanceof Uint32Array) return "u32";
	if (value instanceof Int32Array) return "i32";
	if (value instanceof Float32Array) return "f32";
	if (value instanceof Float64Array) return "f64";
	if (value instanceof BigInt64Array) return "i64";
	if (value instanceof BigUint64Array) return "u64";
	return undefined;
}

export function isBinaryLeaf(value: unknown): value is TypedArrayInstance {
	return getTypedArrayTag(value) !== undefined;
}

export function isOpaqueLeaf(value: unknown): boolean {
	if (value === null || typeof value !== "object") return true;
	if (isBinaryLeaf(value) || value instanceof SymlinkRef) return true;
	return Boolean((value as Record<PropertyKey, unknown>)[$leaf]);
}

export function encodeTypedArray(value: TypedArrayInstance): Uint8Array {
	const tag = getTypedArrayTag(value)!;
	if (tag === "u8" || tag === "i8") {
		return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	}
	const bpe = value.BYTES_PER_ELEMENT;
	const out = new Uint8Array(value.length * bpe);
	const view = new DataView(out.buffer);
	for (let i = 0; i < value.length; i++) {
		const off = i * bpe;
		switch (tag) {
			case "u16":
				view.setUint16(off, (value as Uint16Array)[i]!, true);
				break;
			case "i16":
				view.setInt16(off, (value as Int16Array)[i]!, true);
				break;
			case "u32":
				view.setUint32(off, (value as Uint32Array)[i]!, true);
				break;
			case "i32":
				view.setInt32(off, (value as Int32Array)[i]!, true);
				break;
			case "f32":
				view.setFloat32(off, (value as Float32Array)[i]!, true);
				break;
			case "f64":
				view.setFloat64(off, (value as Float64Array)[i]!, true);
				break;
			case "i64":
				view.setBigInt64(off, (value as BigInt64Array)[i]!, true);
				break;
			case "u64":
				view.setBigUint64(off, (value as BigUint64Array)[i]!, true);
				break;
		}
	}
	return out;
}

export function decodeTypedArray(tag: TypedArrayTag, bytes: Uint8Array): TypedArrayInstance {
	if (tag === "u8") {
		return new Uint8Array(bytes);
	}
	if (tag === "i8") {
		return new Int8Array(new Uint8Array(bytes).buffer);
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const bpe =
		tag === "u16" || tag === "i16" ? 2 : tag === "u32" || tag === "i32" || tag === "f32" ? 4 : 8;
	if (bytes.byteLength % bpe !== 0) {
		throw new Error(`Invalid byte length ${bytes.byteLength} for typed array ${tag}`);
	}
	const len = bytes.byteLength / bpe;
	switch (tag) {
		case "u16": {
			const out = new Uint16Array(len);
			for (let i = 0; i < len; i++) out[i] = view.getUint16(i * 2, true);
			return out;
		}
		case "i16": {
			const out = new Int16Array(len);
			for (let i = 0; i < len; i++) out[i] = view.getInt16(i * 2, true);
			return out;
		}
		case "u32": {
			const out = new Uint32Array(len);
			for (let i = 0; i < len; i++) out[i] = view.getUint32(i * 4, true);
			return out;
		}
		case "i32": {
			const out = new Int32Array(len);
			for (let i = 0; i < len; i++) out[i] = view.getInt32(i * 4, true);
			return out;
		}
		case "f32": {
			const out = new Float32Array(len);
			for (let i = 0; i < len; i++) out[i] = view.getFloat32(i * 4, true);
			return out;
		}
		case "f64": {
			const out = new Float64Array(len);
			for (let i = 0; i < len; i++) out[i] = view.getFloat64(i * 8, true);
			return out;
		}
		case "i64": {
			const out = new BigInt64Array(len);
			for (let i = 0; i < len; i++) out[i] = view.getBigInt64(i * 8, true);
			return out;
		}
		case "u64": {
			const out = new BigUint64Array(len);
			for (let i = 0; i < len; i++) out[i] = view.getBigUint64(i * 8, true);
			return out;
		}
	}
}

/** Deterministic canonical JSON stringification (recursively sorted object keys). */
export function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== "object") {
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) {
		return `[${value.map(canonicalJson).join(",")}]`;
	}
	const keys = Object.keys(value as Record<string, unknown>).sort();
	const parts: string[] = [];
	for (const key of keys) {
		const v = (value as Record<string, unknown>)[key];
		if (v !== undefined) {
			parts.push(`${JSON.stringify(key)}:${canonicalJson(v)}`);
		}
	}
	return `{${parts.join(",")}}`;
}

/** Computes a short content hash (24 hex chars of SHA-256) for deduplicating shared schemas. */
export async function hashSchema(schema: JsonSchema): Promise<string> {
	const bytes = textEncoder.encode(canonicalJson(schema));
	const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
	const arr = new Uint8Array(digest);
	let hex = "";
	for (let i = 0; i < 12; i++) {
		hex += arr[i]!.toString(16).padStart(2, "0");
	}
	return hex;
}

/**
 * Infers a canonical portable JSON Schema from any JS value.
 * Homogeneous arrays automatically hoist their element schema to `items` so
 * elements don't repeat schema definitions.
 */
export function inferSchema(value: unknown): JsonSchema {
	if (value === null) {
		return { type: "null" };
	}
	if (value instanceof SymlinkRef) {
		return {};
	}
	const typedTag = getTypedArrayTag(value);
	if (typedTag !== undefined) {
		if (typedTag === "u8") {
			return {
				type: "string",
				contentEncoding: "binary",
				contentMediaType: "application/octet-stream",
			};
		}
		return {
			type: "string",
			contentEncoding: "binary",
			contentMediaType: "application/octet-stream",
			"x-typed-array": typedTag,
		};
	}
	switch (typeof value) {
		case "string":
			return { type: "string" };
		case "number":
			return { type: "number" };
		case "boolean":
			return { type: "boolean" };
		case "object": {
			if (Array.isArray(value)) {
				if (value.length === 0) {
					return { type: "array" };
				}
				const elemSchemas = value.map(inferSchema);
				const firstCanon = canonicalJson(elemSchemas[0]);
				const allSame = elemSchemas.every((s) => canonicalJson(s) === firstCanon);
				if (allSame) {
					return { type: "array", items: elemSchemas[0]! };
				}
				return { type: "array", prefixItems: elemSchemas };
			}
			const props: Record<string, JsonSchema> = {};
			for (const key of Object.keys(value as Record<string, unknown>).sort()) {
				const v = (value as Record<string, unknown>)[key];
				if (v === undefined || typeof v === "function") {
					continue;
				}
				props[key] = inferSchema(v);
			}
			return { type: "object", properties: props };
		}
		default:
			throw new Error(`Unsupported value type for schema inference: ${typeof value}`);
	}
}

export interface CompiledCodec {
	readonly schema: JsonSchema;
	readonly kind: "object" | "array" | "string" | "number" | "boolean" | "null" | "binary" | "any";
	readonly typedArrayTag?: TypedArrayTag;
	matchesValue(value: unknown): boolean;
	encodeLeaf(value: unknown): Uint8Array;
	decodeLeaf(bytes: Uint8Array): unknown;
	childCodec(key: string): CompiledCodec | undefined;
	itemCodec(index: number): CompiledCodec | undefined;
}

const ANY_CODEC: CompiledCodec = {
	schema: {},
	kind: "any",
	matchesValue: () => false,
	encodeLeaf(value: unknown): Uint8Array {
		if (isBinaryLeaf(value)) return encodeTypedArray(value);
		if (typeof value === "string") return textEncoder.encode(value);
		if (typeof value === "number" || typeof value === "boolean") {
			return textEncoder.encode(String(value));
		}
		if (value === null) return textEncoder.encode("null");
		throw new Error(`Cannot encode non-leaf value: ${typeof value}`);
	},
	decodeLeaf(bytes: Uint8Array): unknown {
		return textDecoder.decode(bytes);
	},
	childCodec: () => undefined,
	itemCodec: () => undefined,
};

function resolveJsonPointer(root: JsonSchema, pointer: string): JsonSchema | undefined {
	if (!pointer.startsWith("#/")) {
		return undefined;
	}
	const parts = pointer
		.slice(2)
		.split("/")
		.map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
	let cur: unknown = root;
	for (const part of parts) {
		if (cur && typeof cur === "object" && part in (cur as Record<string, unknown>)) {
			cur = (cur as Record<string, unknown>)[part];
		} else {
			return undefined;
		}
	}
	return cur as JsonSchema;
}

/** Walks a compiled codec down a logical key/index path. */
export function codecAtPath(
	rootCodec: CompiledCodec | undefined,
	logicalPath: readonly string[],
): CompiledCodec | undefined {
	let current = rootCodec;
	for (const seg of logicalPath) {
		if (!current) return undefined;
		if (current.kind === "object") {
			current = current.childCodec(seg);
		} else if (current.kind === "array") {
			const idx = Number(seg);
			current = Number.isInteger(idx) && idx >= 0 ? current.itemCodec(idx) : undefined;
		} else {
			return undefined;
		}
	}
	return current;
}

/**
 * Compiles a {@link JsonSchema} into a fast in-memory codec tree.
 * External `$ref`s should already be resolved by {@link SchemaRegistry}.
 */
export function compileSchema(schema: JsonSchema, rootSchema: JsonSchema = schema): CompiledCodec {
	if (schema.$ref) {
		const target = resolveJsonPointer(rootSchema, schema.$ref);
		if (!target) {
			throw new Error(`Unresolved local schema $ref: ${schema.$ref}`);
		}
		return compileSchema(target, rootSchema);
	}

	if (schema.contentEncoding === "binary" || schema["x-typed-array"]) {
		const tag: TypedArrayTag = schema["x-typed-array"] ?? "u8";
		return {
			schema,
			kind: "binary",
			typedArrayTag: tag,
			matchesValue: (v) => getTypedArrayTag(v) === tag,
			encodeLeaf(v) {
				if (!isBinaryLeaf(v) || getTypedArrayTag(v) !== tag) {
					throw new Error(`Expected typed array ${tag}`);
				}
				return encodeTypedArray(v);
			},
			decodeLeaf: (bytes) => decodeTypedArray(tag, bytes),
			childCodec: () => undefined,
			itemCodec: () => undefined,
		};
	}

	switch (schema.type) {
		case "string":
			return {
				schema,
				kind: "string",
				matchesValue: (v) => typeof v === "string",
				encodeLeaf(v) {
					if (typeof v !== "string") throw new Error("Expected string");
					return textEncoder.encode(v);
				},
				decodeLeaf: (bytes) => textDecoder.decode(bytes),
				childCodec: () => undefined,
				itemCodec: () => undefined,
			};

		case "number":
		case "integer":
			return {
				schema,
				kind: "number",
				matchesValue: (v) =>
					typeof v === "number" && (schema.type !== "integer" || Number.isInteger(v)),
				encodeLeaf(v) {
					if (typeof v !== "number") throw new Error("Expected number");
					return textEncoder.encode(String(v));
				},
				decodeLeaf(bytes) {
					const raw = textDecoder.decode(bytes).trim();
					const n = Number(raw);
					if (Number.isNaN(n) && raw !== "NaN") {
						throw new Error(`Invalid number leaf: ${JSON.stringify(raw)}`);
					}
					return n;
				},
				childCodec: () => undefined,
				itemCodec: () => undefined,
			};

		case "boolean":
			return {
				schema,
				kind: "boolean",
				matchesValue: (v) => typeof v === "boolean",
				encodeLeaf(v) {
					if (typeof v !== "boolean") throw new Error("Expected boolean");
					return textEncoder.encode(v ? "true" : "false");
				},
				decodeLeaf(bytes) {
					const raw = textDecoder.decode(bytes).trim();
					if (raw === "true") return true;
					if (raw === "false") return false;
					throw new Error(`Invalid boolean leaf: ${JSON.stringify(raw)}`);
				},
				childCodec: () => undefined,
				itemCodec: () => undefined,
			};

		case "null":
			return {
				schema,
				kind: "null",
				matchesValue: (v) => v === null,
				encodeLeaf(v) {
					if (v !== null) throw new Error("Expected null");
					return textEncoder.encode("null");
				},
				decodeLeaf(bytes) {
					const raw = textDecoder.decode(bytes).trim();
					if (raw !== "null" && raw !== "") {
						throw new Error(`Invalid null leaf: ${JSON.stringify(raw)}`);
					}
					return null;
				},
				childCodec: () => undefined,
				itemCodec: () => undefined,
			};

		case "object": {
			const compiledProps = new Map<string, CompiledCodec>();
			if (schema.properties) {
				for (const [k, propSchema] of Object.entries(schema.properties)) {
					compiledProps.set(k, compileSchema(propSchema, rootSchema));
				}
			}
			const additional =
				schema.additionalProperties && typeof schema.additionalProperties === "object"
					? compileSchema(schema.additionalProperties, rootSchema)
					: undefined;
			return {
				schema,
				kind: "object",
				matchesValue: (v) =>
					v !== null && typeof v === "object" && !Array.isArray(v) && !isOpaqueLeaf(v),
				encodeLeaf() {
					throw new Error("Cannot encode object as leaf");
				},
				decodeLeaf() {
					throw new Error("Cannot decode object from leaf");
				},
				childCodec: (key) => compiledProps.get(key) ?? additional,
				itemCodec: () => undefined,
			};
		}

		case "array": {
			const itemsCodec = schema.items ? compileSchema(schema.items, rootSchema) : undefined;
			const prefixCodecs = schema.prefixItems?.map((s) => compileSchema(s, rootSchema));
			return {
				schema,
				kind: "array",
				matchesValue: (v) => Array.isArray(v),
				encodeLeaf() {
					throw new Error("Cannot encode array as leaf");
				},
				decodeLeaf() {
					throw new Error("Cannot decode array from leaf");
				},
				childCodec: () => undefined,
				itemCodec: (index) => prefixCodecs?.[index] ?? itemsCodec,
			};
		}

		default:
			return ANY_CODEC;
	}
}

/**
 * Manages shared schemas in `@schemas/*.json` and caches compiled codecs in memory.
 * Supports content-addressed deduplication, named schemas, external `$ref` resolution,
 * and explicit cache invalidation/refresh.
 */
export class SchemaRegistry {
	readonly #schemasDir: string;
	readonly #schemaCache = new Map<string, JsonSchema>();
	readonly #codecCache = new Map<string, CompiledCodec>();
	readonly #writtenPaths = new Set<string>();

	constructor(schemasDir = META_SCHEMAS) {
		this.#schemasDir = normalizePath(schemasDir);
	}

	get schemasDir(): string {
		return this.#schemasDir;
	}

	async ensureStored(
		store: Store,
		schema: JsonSchema,
		name?: string,
	): Promise<{ path: string; codec: CompiledCodec }> {
		const fileName = name
			? name.endsWith(".json")
				? name
				: `${name}.json`
			: `${await hashSchema(schema)}.json`;
		const schemaPath = joinPath(this.#schemasDir, fileName);

		if (!this.#writtenPaths.has(schemaPath)) {
			const existing = await store.stat(schemaPath);
			if (!existing || name !== undefined) {
				const bytes = textEncoder.encode(`${canonicalJson(schema)}\n`);
				await store.putFile(schemaPath, bytes);
			}
			this.#writtenPaths.add(schemaPath);
		}

		const resolved = await this.#resolveExternalRefs(store, schemaPath, schema);
		const codec = compileSchema(resolved);
		this.#schemaCache.set(schemaPath, resolved);
		this.#codecCache.set(schemaPath, codec);
		return { path: schemaPath, codec };
	}

	async loadCodec(store: Store, schemaOrLinkPath: string): Promise<CompiledCodec | undefined> {
		const { path: resolvedPath, entry } = await resolvePath(store, schemaOrLinkPath);
		if (entry?.kind !== "file") {
			return undefined;
		}
		const cached = this.#codecCache.get(resolvedPath);
		if (cached) {
			return cached;
		}
		const raw = JSON.parse(textDecoder.decode(entry.data)) as JsonSchema;
		const resolved = await this.#resolveExternalRefs(store, resolvedPath, raw);
		const codec = compileSchema(resolved);
		this.#schemaCache.set(resolvedPath, resolved);
		this.#codecCache.set(resolvedPath, codec);
		return codec;
	}

	getCachedSchema(schemaPath: string): JsonSchema | undefined {
		return this.#schemaCache.get(normalizePath(schemaPath));
	}

	invalidate(schemaPath?: string): void {
		if (schemaPath === undefined) {
			this.#schemaCache.clear();
			this.#codecCache.clear();
			this.#writtenPaths.clear();
			return;
		}
		const norm = normalizePath(schemaPath);
		this.#schemaCache.delete(norm);
		this.#codecCache.delete(norm);
		this.#writtenPaths.delete(norm);
	}

	async #resolveExternalRefs(
		store: Store,
		basePath: string,
		schema: JsonSchema,
		seen = new Set<string>(),
	): Promise<JsonSchema> {
		if (schema.$ref && !schema.$ref.startsWith("#/")) {
			const targetPath = resolveSymlinkTarget(basePath, schema.$ref);
			if (seen.has(targetPath)) {
				throw new Error(`Cyclic schema $ref detected: ${targetPath}`);
			}
			const nextSeen = new Set(seen);
			nextSeen.add(targetPath);

			let targetSchema = this.#schemaCache.get(targetPath);
			if (!targetSchema) {
				const bytes = await readFileFollow(store, targetPath);
				if (!bytes) {
					throw new Error(`Missing referenced schema: ${targetPath}`);
				}
				const parsed = JSON.parse(textDecoder.decode(bytes)) as JsonSchema;
				targetSchema = await this.#resolveExternalRefs(store, targetPath, parsed, nextSeen);
				this.#schemaCache.set(targetPath, targetSchema);
			}
			return targetSchema;
		}

		let changed = false;
		let properties = schema.properties;
		if (schema.properties) {
			const nextProps: Record<string, JsonSchema> = {};
			for (const [k, v] of Object.entries(schema.properties)) {
				const r = await this.#resolveExternalRefs(store, basePath, v, seen);
				if (r !== v) changed = true;
				nextProps[k] = r;
			}
			if (changed) properties = nextProps;
		}

		let items = schema.items;
		if (schema.items) {
			const r = await this.#resolveExternalRefs(store, basePath, schema.items, seen);
			if (r !== schema.items) {
				changed = true;
				items = r;
			}
		}

		let prefixItems = schema.prefixItems;
		if (schema.prefixItems) {
			const nextPrefix: JsonSchema[] = [];
			let prefixChanged = false;
			for (const s of schema.prefixItems) {
				const r = await this.#resolveExternalRefs(store, basePath, s, seen);
				if (r !== s) prefixChanged = true;
				nextPrefix.push(r);
			}
			if (prefixChanged) {
				changed = true;
				prefixItems = nextPrefix;
			}
		}

		let additionalProperties = schema.additionalProperties;
		if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
			const r = await this.#resolveExternalRefs(store, basePath, schema.additionalProperties, seen);
			if (r !== schema.additionalProperties) {
				changed = true;
				additionalProperties = r;
			}
		}

		if (!changed) {
			return schema;
		}
		return {
			...schema,
			...(properties !== undefined ? { properties } : {}),
			...(items !== undefined ? { items } : {}),
			...(prefixItems !== undefined ? { prefixItems } : {}),
			...(additionalProperties !== undefined ? { additionalProperties } : {}),
		};
	}
}
