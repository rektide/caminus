/** Reserved metadata entry names (collision-free because user `@` encodes to `%40`). */
export const META_TYPE = "@type";
export const META_SCHEMA = "@schema";
export const META_SCHEMAS = "@schemas";

/**
 * Sentinel encoded segment for the empty string property key `""`.
 * Safe because `encodeURIComponent("=")` is `"%3D"`, so bare `"="` can never
 * collide with any non-empty encoded user key.
 */
const EMPTY_KEY_ENCODED = "=";

/**
 * Bijectively encodes a JS property key into a single filesystem/9P/KV-safe
 * path segment.
 *
 * Properties:
 * - Normal identifiers (`foo`, `bar_baz`, `0`, `1`) are untouched.
 * - `/` and `%` and spaces are URI-encoded (`app.kubernetes.io%2Fname`).
 * - `@` encodes to `%40`, leaving raw `@*` segments 100% reserved for metadata.
 * - Leading `.` (including `.` and `..`) encodes to `%2E`, avoiding dotfiles
 *   and traversal segments.
 * - Empty string `""` encodes to `"="`.
 */
export function encodeSegment(key: string): string {
	if (key === "") {
		return EMPTY_KEY_ENCODED;
	}
	let encoded = encodeURIComponent(key);
	if (encoded === ".") {
		return "%2E";
	}
	if (encoded === "..") {
		return "%2E%2E";
	}
	if (encoded.startsWith(".")) {
		encoded = `%2E${encoded.slice(1)}`;
	}
	return encoded;
}

/**
 * Decodes a user path segment produced by {@link encodeSegment}.
 * Throws if passed a reserved `@*` metadata segment or malformed percent-encoding.
 */
export function decodeSegment(segment: string): string {
	if (isMetaSegment(segment)) {
		throw new Error(`Cannot decode reserved metadata segment: ${segment}`);
	}
	if (segment === EMPTY_KEY_ENCODED) {
		return "";
	}
	if (segment === "" || segment === "." || segment === ".." || segment.includes("/")) {
		throw new Error(`Invalid encoded path segment: ${JSON.stringify(segment)}`);
	}
	return decodeURIComponent(segment);
}

/** Returns true if an encoded segment is in the reserved `@*` metadata namespace. */
export function isMetaSegment(segment: string): boolean {
	return segment.startsWith("@");
}

/** Validates an already-encoded single segment (user or metadata). */
export function assertValidSegment(segment: string): void {
	if (
		segment === "" ||
		segment === "." ||
		segment === ".." ||
		segment.includes("/") ||
		segment.includes("\0")
	) {
		throw new Error(`Invalid path segment: ${JSON.stringify(segment)}`);
	}
}

/**
 * Normalizes an encoded store path into canonical relative form:
 * - Root is `""`.
 * - No leading or trailing `/`, no empty segments, no `.` or `..`.
 */
export function normalizePath(path: string): string {
	if (path === "" || path === "/") {
		return "";
	}
	const raw = path.startsWith("/") ? path.slice(1) : path;
	const trimmed = raw.endsWith("/") ? raw.slice(0, -1) : raw;
	if (trimmed === "") {
		return "";
	}
	const parts = trimmed.split("/");
	for (const part of parts) {
		assertValidSegment(part);
	}
	return parts.join("/");
}

/** Splits a canonical or raw encoded path into validated segments (`""` -> `[]`). */
export function splitPath(path: string): string[] {
	const norm = normalizePath(path);
	return norm === "" ? [] : norm.split("/");
}

/** Joins encoded path segments or subpaths into a canonical relative path. */
export function joinPath(...parts: readonly string[]): string {
	const out: string[] = [];
	for (const part of parts) {
		if (!part || part === "/") {
			continue;
		}
		for (const seg of splitPath(part)) {
			out.push(seg);
		}
	}
	return out.join("/");
}

/** Encodes a logical JS key path into a canonical store path. */
export function encodePath(keys: readonly string[]): string {
	return keys.map(encodeSegment).join("/");
}

/** Decodes a canonical store path (containing only user segments) into JS keys. */
export function decodePath(path: string): string[] {
	return splitPath(path).map(decodeSegment);
}

/** Returns the parent directory path of `path` (`""` for root or top-level entries). */
export function parentPath(path: string): string {
	const parts = splitPath(path);
	if (parts.length <= 1) {
		return "";
	}
	return parts.slice(0, -1).join("/");
}

/** Returns the final segment of `path`, or `""` for root. */
export function baseName(path: string): string {
	const parts = splitPath(path);
	return parts.length === 0 ? "" : parts[parts.length - 1]!;
}

/** Returns all ancestor directory paths of `path` from shallowest to deepest (excluding root `""`). */
export function ancestorPaths(path: string): string[] {
	const parts = splitPath(path);
	const out: string[] = [];
	for (let i = 1; i < parts.length; i++) {
		out.push(parts.slice(0, i).join("/"));
	}
	return out;
}

/**
 * Resolves a symlink `target` relative to `linkPath`'s parent directory
 * (or relative to store root if `target` starts with `/`).
 * Throws if `..` escapes above the store root.
 */
export function resolveSymlinkTarget(linkPath: string, target: string): string {
	if (target === "") {
		throw new Error("Symlink target cannot be empty");
	}
	const isAbs = target.startsWith("/");
	const base = isAbs ? [] : splitPath(parentPath(linkPath));
	const rawParts = (isAbs ? target.slice(1) : target).split("/");
	const stack = [...base];

	for (const part of rawParts) {
		if (part === "" || part === ".") {
			continue;
		}
		if (part === "..") {
			if (stack.length === 0) {
				throw new Error(`Symlink target escapes store root: ${target}`);
			}
			stack.pop();
			continue;
		}
		assertValidSegment(part);
		stack.push(part);
	}
	return stack.join("/");
}

/**
 * Computes a relative symlink target from `fromLinkPath`'s parent directory to `toTargetPath`.
 */
export function relativeSymlinkTarget(fromLinkPath: string, toTargetPath: string): string {
	const fromDir = splitPath(parentPath(fromLinkPath));
	const toParts = splitPath(toTargetPath);
	let common = 0;
	while (
		common < fromDir.length &&
		common < toParts.length &&
		fromDir[common] === toParts[common]
	) {
		common++;
	}
	const ups = Array.from({ length: fromDir.length - common }, () => "..");
	const downs = toParts.slice(common);
	const combined = [...ups, ...downs];
	return combined.length === 0 ? "." : combined.join("/");
}
