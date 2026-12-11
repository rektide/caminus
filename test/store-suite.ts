import { describe, expect, it } from "vite-plus/test";
import { encodeSegment } from "../src/path.js";
import {
	StoreError,
	isStoreError,
	listFollow,
	readFileFollow,
	resolvePath,
	type Store,
	type StoreEvent,
} from "../src/store.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

async function expectStoreError(
	fn: () => Promise<unknown>,
	code: StoreError["code"],
): Promise<void> {
	try {
		await fn();
		expect.unreachable(`expected StoreError(${code})`);
	} catch (err) {
		expect(isStoreError(err, code)).toBe(true);
	}
}

/** Reusable Store conformance suite for MemoryStore, NodeFsStore, SlateDbStore, NinepStore, etc. */
export function runStoreSuite(
	name: string,
	factory: () => Promise<{ store: Store; cleanup?: () => Promise<void> }>,
): void {
	describe(`Store conformance: ${name}`, () => {
		it("reads, writes, stats, lists, and deletes files and empty dirs", async () => {
			const { store, cleanup } = await factory();
			try {
				const rootStat = await store.stat("");
				expect(rootStat?.kind).toBe("dir");
				expect(await store.list("")).toEqual([]);

				await store.mkdir("empty");
				expect((await store.stat("empty"))?.kind).toBe("dir");
				expect(await store.list("empty")).toEqual([]);

				await store.putFile("a/b/hello", enc.encode("world"));
				expect((await store.stat("a"))?.kind).toBe("dir");
				expect((await store.stat("a/b"))?.kind).toBe("dir");
				const fileStat = await store.stat("a/b/hello");
				expect(fileStat?.kind).toBe("file");
				expect(fileStat?.size).toBe(5);
				expect(dec.decode(await store.readFile("a/b/hello"))).toBe("world");

				const raw = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
				await store.putFile("a/bin", raw);
				expect(await store.readFile("a/bin")).toEqual(raw);

				await store.putFile("a/b/hello", enc.encode("updated"));
				expect(dec.decode(await store.readFile("a/b/hello"))).toBe("updated");

				expect(await store.list("")).toEqual([
					{ name: "a", kind: "dir" },
					{ name: "empty", kind: "dir" },
				]);
				expect(await store.list("a")).toEqual([
					{ name: "b", kind: "dir" },
					{ name: "bin", kind: "file" },
				]);

				expect(await store.delete("a/b/hello")).toBe(true);
				expect(await store.delete("a/b/hello")).toBe(false);
				await expectStoreError(() => store.delete("a"), "ENOTEMPTY");
				expect(await store.delete("empty")).toBe(true);
				expect(await store.stat("empty")).toBeUndefined();

				await store.deleteTree("a");
				expect(await store.stat("a")).toBeUndefined();
				expect(await store.stat("a/bin")).toBeUndefined();
				expect(await store.list("")).toEqual([]);
			} finally {
				await store.close?.();
				await cleanup?.();
			}
		});

		it("supports first-class symlinks to files and directories", async () => {
			const { store, cleanup } = await factory();
			try {
				await store.putFile("@schemas/user.json", enc.encode('{"type":"object"}'));
				await store.symlink("users/@schema", "../@schemas/user.json");

				expect((await store.stat("users/@schema"))?.kind).toBe("symlink");
				expect(await store.readlink("users/@schema")).toBe("../@schemas/user.json");
				expect(await store.list("users")).toEqual([{ name: "@schema", kind: "symlink" }]);

				const followed = await readFileFollow(store, "users/@schema");
				expect(dec.decode(followed)).toBe('{"type":"object"}');

				await store.putFile("real/nested/val", enc.encode("42"));
				await store.symlink("alias", "real");
				const nested = await readFileFollow(store, "alias/nested/val");
				expect(dec.decode(nested)).toBe("42");
				expect(await listFollow(store, "alias/nested")).toEqual([{ name: "val", kind: "file" }]);

				await store.symlink("loopA", "loopB");
				await store.symlink("loopB", "loopA");
				await expectStoreError(() => resolvePath(store, "loopA"), "ELOOP");
			} finally {
				await store.close?.();
				await cleanup?.();
			}
		});

		it("handles encoded hostile keys and batches", async () => {
			const { store, cleanup } = await factory();
			try {
				const k1 = encodeSegment("app.kubernetes.io/name");
				const k2 = encodeSegment("@type");
				const k3 = encodeSegment("");

				await store.batch([
					{ op: "mkdir", path: "obj" },
					{ op: "putFile", path: `obj/${k1}`, data: enc.encode("web") },
					{ op: "putFile", path: `obj/${k2}`, data: enc.encode("literal-at") },
					{ op: "putFile", path: `obj/${k3}`, data: enc.encode("empty-key") },
					{ op: "putFile", path: "obj/@type", data: enc.encode("object\n") },
				]);

				expect(dec.decode(await store.readFile(`obj/${k1}`))).toBe("web");
				expect(dec.decode(await store.readFile(`obj/${k2}`))).toBe("literal-at");
				expect(dec.decode(await store.readFile(`obj/${k3}`))).toBe("empty-key");
				expect(dec.decode(await store.readFile("obj/@type"))).toBe("object\n");

				await store.batch([
					{ op: "deleteTree", path: "obj" },
					{ op: "putFile", path: "obj", data: enc.encode("scalar-now") },
				]);
				const objStat = await store.stat("obj");
				expect(objStat?.kind).toBe("file");
				expect(objStat?.size).toBe(10);
				expect(dec.decode(await store.readFile("obj"))).toBe("scalar-now");
				expect(await store.stat(`obj/${k1}`)).toBeUndefined();
			} finally {
				await store.close?.();
				await cleanup?.();
			}
		});

		it("throws typed StoreError codes on entry-kind conflicts", async () => {
			const { store, cleanup } = await factory();
			try {
				await store.putFile("f", enc.encode("x"));
				await store.mkdir("d");
				await store.symlink("l", "f");

				await expectStoreError(() => store.mkdir("f"), "EEXIST");
				await expectStoreError(() => store.putFile("d", enc.encode("y")), "EEXIST");
				await expectStoreError(() => store.putFile("f/child", enc.encode("z")), "ENOTDIR");
				await expectStoreError(() => store.symlink("f", "d"), "EEXIST");
				await expectStoreError(() => store.putFile("l", enc.encode("w")), "EEXIST");
				await expectStoreError(() => store.readFile("d"), "EINVAL");
				await expectStoreError(() => store.readlink("f"), "EINVAL");
				await expectStoreError(() => store.list("f"), "ENOTDIR");
				await expectStoreError(() => store.delete(""), "EBUSY");
			} finally {
				await store.close?.();
				await cleanup?.();
			}
		});

		it("emits watch events when supported", async () => {
			const { store, cleanup } = await factory();
			try {
				if (!store.watch) return;
				const controller = new AbortController();
				const seen: StoreEvent[] = [];

				const watchTask = (async () => {
					for await (const ev of store.watch!("watched", controller.signal)) {
						seen.push(ev);
						if (seen.some((e) => e.path === "watched/a" && e.kind === "delete")) {
							controller.abort();
						}
					}
				})();

				// Give fs.watch a brief moment to register on NodeFsStore
				await new Promise((r) => setTimeout(r, 25));
				await store.putFile("other/ignored", enc.encode("no"));
				await store.putFile("watched/a", enc.encode("1"));
				await new Promise((r) => setTimeout(r, 25));
				await store.delete("watched/a");

				await Promise.race([
					watchTask,
					new Promise((_, reject) =>
						setTimeout(() => {
							controller.abort();
							reject(new Error(`Timed out waiting for watch events; saw: ${JSON.stringify(seen)}`));
						}, 2000),
					),
				]);

				expect(seen.every((e) => e.path === "watched" || e.path.startsWith("watched/"))).toBe(true);
				expect(seen.some((e) => e.path === "watched/a" && e.kind === "upsert")).toBe(true);
				expect(seen.some((e) => e.path === "watched/a" && e.kind === "delete")).toBe(true);
			} finally {
				await store.close?.();
				await cleanup?.();
			}
		});
	});
}
