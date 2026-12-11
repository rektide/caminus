import { describe, expect, it } from "vite-plus/test";
import {
	META_SCHEMA,
	META_SCHEMAS,
	META_TYPE,
	ancestorPaths,
	baseName,
	decodePath,
	decodeSegment,
	encodePath,
	encodeSegment,
	isMetaSegment,
	joinPath,
	normalizePath,
	parentPath,
	relativeSymlinkTarget,
	resolveSymlinkTarget,
	splitPath,
} from "../src/path.js";

describe("path segment codec", () => {
	it("preserves ordinary JS keys cleanly", () => {
		for (const key of ["foo", "bar_baz", "my-key", "0", "42", "camelCase"]) {
			expect(encodeSegment(key)).toBe(key);
			expect(decodeSegment(key)).toBe(key);
		}
	});

	it("bijectively round-trips hostile and edge-case keys", () => {
		const tricky = [
			"",
			"=",
			".",
			"..",
			".git",
			".hidden/file",
			"@type",
			"@schema",
			"@schemas",
			"%40type",
			"%2E",
			"%3D",
			"app.kubernetes.io/name",
			"a/b/c",
			"space key",
			"null\0byte",
			"unicode-🚀-日本語",
			"~!*()'._-",
		];
		const encodedSet = new Set<string>();
		for (const key of tricky) {
			const enc = encodeSegment(key);
			expect(enc.length).toBeGreaterThan(0);
			expect(enc.startsWith("@")).toBe(false);
			expect(enc.startsWith(".")).toBe(false);
			expect(enc.includes("/")).toBe(false);
			expect(encodedSet.has(enc)).toBe(false);
			encodedSet.add(enc);
			expect(decodeSegment(enc)).toBe(key);
		}
	});

	it("keeps @* metadata namespace isolated", () => {
		expect(isMetaSegment(META_TYPE)).toBe(true);
		expect(isMetaSegment(META_SCHEMA)).toBe(true);
		expect(isMetaSegment(META_SCHEMAS)).toBe(true);
		expect(isMetaSegment(encodeSegment("@type"))).toBe(false);
		expect(() => decodeSegment(META_TYPE)).toThrow();
	});

	it("encodes and decodes multi-segment paths", () => {
		const keys = ["users", "0", "labels", "app.kubernetes.io/name"];
		const encoded = encodePath(keys);
		expect(encoded).toBe("users/0/labels/app.kubernetes.io%2Fname");
		expect(decodePath(encoded)).toEqual(keys);
	});
});

describe("path operations and symlinks", () => {
	it("normalizes, splits, joins, and inspects paths", () => {
		expect(normalizePath("")).toBe("");
		expect(normalizePath("/")).toBe("");
		expect(normalizePath("/a/b/c/")).toBe("a/b/c");
		expect(splitPath("")).toEqual([]);
		expect(splitPath("a/b/c")).toEqual(["a", "b", "c"]);
		expect(joinPath("", "a/", "/b/c")).toBe("a/b/c");
		expect(parentPath("a/b/c")).toBe("a/b");
		expect(parentPath("a")).toBe("");
		expect(parentPath("")).toBe("");
		expect(baseName("a/b/c")).toBe("c");
		expect(baseName("")).toBe("");
		expect(ancestorPaths("a/b/c/d")).toEqual(["a", "a/b", "a/b/c"]);
		expect(() => normalizePath("a/../b")).toThrow();
		expect(() => normalizePath("a/./b")).toThrow();
	});

	it("resolves and computes symlink targets", () => {
		expect(resolveSymlinkTarget("users/@schema", "../@schemas/user.json")).toBe(
			"@schemas/user.json",
		);
		expect(resolveSymlinkTarget("a/b/c/@schema", "/@schemas/abc.json")).toBe("@schemas/abc.json");
		expect(resolveSymlinkTarget("a/link", "./sibling")).toBe("a/sibling");
		expect(() => resolveSymlinkTarget("a/link", "../../escape")).toThrow();

		expect(relativeSymlinkTarget("users/@schema", "@schemas/user.json")).toBe(
			"../@schemas/user.json",
		);
		expect(relativeSymlinkTarget("@schema", "@schemas/root.json")).toBe("@schemas/root.json");
		expect(relativeSymlinkTarget("a/b/c/@schema", "a/b/shared")).toBe("../shared");
	});
});
