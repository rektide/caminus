import { joinPath, normalizePath, resolveSymlinkTarget, splitPath } from "./path.js";

/**
 * Well-known symbol marking an object as an opaque leaf value (not a container
 * to recursively expand or wrap in a proxy). Shared across `caminus` and `pr0x`.
 */
export const $leaf = Symbol.for("caminus:leaf");

export type StoreErrorCode =
	| "ENOENT"
	| "EEXIST"
	| "ENOTDIR"
	| "EISDIR"
	| "ENOTEMPTY"
	| "EBUSY"
	| "EINVAL"
	| "ELOOP"
	| "ENOTSUP"
	| "EIO";

/** Typed POSIX-aligned error thrown by all {@link Store} implementations. */
export class StoreError extends Error {
	readonly code: StoreErrorCode;
	readonly path?: string;

	constructor(code: StoreErrorCode, message: string, path?: string) {
		super(`${code}: ${message}`);
		this.name = "StoreError";
		this.code = code;
		if (path !== undefined) {
			this.path = path;
		}
	}
}

/** Type guard for {@link StoreError}, optionally matching a specific error code. */
export function isStoreError(err: unknown, code?: StoreErrorCode): err is StoreError {
	if (!(err instanceof StoreError)) {
		return false;
	}
	return code === undefined || err.code === code;
}

export type EntryKind = "file" | "dir" | "symlink";

export interface FileEntry {
	readonly kind: "file";
	readonly data: Uint8Array;
}

export interface DirEntry {
	readonly kind: "dir";
}

export interface SymlinkEntry {
	readonly kind: "symlink";
	/** Encoded target path (relative to symlink's parent dir, or leading `/` for store root). */
	readonly target: string;
}

export type StoreEntry = FileEntry | DirEntry | SymlinkEntry;

export interface StatResult {
	readonly kind: EntryKind;
	readonly size?: number;
	readonly mtimeMs?: number;
	readonly version?: string;
}

export interface ListItem {
	/** Encoded child segment name (not full path). */
	readonly name: string;
	readonly kind: EntryKind;
}

export interface StoreEvent {
	readonly kind: "upsert" | "delete";
	/** Canonical encoded path relative to the store root. */
	readonly path: string;
	readonly entryKind?: EntryKind;
}

export type BatchOp =
	| { readonly op: "putFile"; readonly path: string; readonly data: Uint8Array }
	| { readonly op: "mkdir"; readonly path: string }
	| { readonly op: "symlink"; readonly path: string; readonly target: string }
	| { readonly op: "delete"; readonly path: string }
	| { readonly op: "deleteTree"; readonly path: string };

/**
 * Runtime-neutral filesystem-semantics store interface shared across
 * `MemoryStore`, `NodeFsStore`, `SlateDbStore`, `NinepStore`, and custom adapters.
 *
 * All paths are canonical encoded store paths (`""` is root, no leading/trailing `/`).
 * Direct inspection methods (`stat`, `get`, `readFile`, `readlink`, `delete`) use
 * `lstat` semantics (they do NOT follow a trailing symlink).
 */
export interface Store {
	stat(path: string): Promise<StatResult | undefined>;
	get(path: string): Promise<StoreEntry | undefined>;
	readFile(path: string): Promise<Uint8Array | undefined>;
	readlink(path: string): Promise<string | undefined>;
	list(dirPath: string): Promise<ListItem[]>;

	putFile(path: string, data: Uint8Array): Promise<void>;
	mkdir(path: string): Promise<void>;
	symlink(path: string, target: string): Promise<void>;
	delete(path: string): Promise<boolean>;
	deleteTree(path: string): Promise<void>;

	batch(ops: readonly BatchOp[]): Promise<void>;
	watch?(prefix: string, signal?: AbortSignal): AsyncIterable<StoreEvent>;
	close?(): Promise<void>;
}

export const DEFAULT_MAX_SYMLINK_DEPTH = 16;

/**
 * Resolves all intermediate and trailing symlinks along `path`, returning the
 * canonical resolved path and its final {@link StoreEntry} (if it exists).
 * Throws {@link StoreError} with code `"ELOOP"` on symlink cycles exceeding `maxDepth`.
 */
export async function resolvePath(
	store: Store,
	path: string,
	maxDepth = DEFAULT_MAX_SYMLINK_DEPTH,
): Promise<{ path: string; entry: StoreEntry | undefined }> {
	let current = normalizePath(path);
	let hops = 0;

	while (true) {
		const segments = splitPath(current);
		if (segments.length === 0) {
			return { path: "", entry: { kind: "dir" } };
		}

		let prefix = "";
		let redirected = false;

		for (let i = 0; i < segments.length; i++) {
			prefix = prefix === "" ? segments[i]! : `${prefix}/${segments[i]!}`;
			const entry = await store.get(prefix);
			if (!entry) {
				return { path: current, entry: undefined };
			}
			if (entry.kind === "symlink") {
				hops++;
				if (hops > maxDepth) {
					throw new StoreError("ELOOP", `symlink loop detected while resolving ${path}`, path);
				}
				const resolvedTarget = resolveSymlinkTarget(prefix, entry.target);
				const rest = segments.slice(i + 1);
				current = rest.length === 0 ? resolvedTarget : joinPath(resolvedTarget, ...rest);
				redirected = true;
				break;
			}
			if (i === segments.length - 1) {
				return { path: prefix, entry };
			}
			if (entry.kind !== "dir") {
				return { path: current, entry: undefined };
			}
		}

		if (!redirected) {
			return { path: current, entry: await store.get(current) };
		}
	}
}

/** Resolves symlinks and returns file bytes, or `undefined` if missing or not a file. */
export async function readFileFollow(
	store: Store,
	path: string,
	maxDepth = DEFAULT_MAX_SYMLINK_DEPTH,
): Promise<Uint8Array | undefined> {
	const { entry } = await resolvePath(store, path, maxDepth);
	return entry?.kind === "file" ? entry.data : undefined;
}

/** Resolves symlinks and lists children of the resolved directory. */
export async function listFollow(
	store: Store,
	dirPath: string,
	maxDepth = DEFAULT_MAX_SYMLINK_DEPTH,
): Promise<ListItem[]> {
	const { path, entry } = await resolvePath(store, dirPath, maxDepth);
	if (entry?.kind !== "dir") {
		return [];
	}
	return store.list(path);
}
