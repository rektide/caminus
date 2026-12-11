import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { MemoryStore } from "../src/memory-store.js";
import { NodeFsStore } from "../src/node-fs-store.js";
import { META_SCHEMA, META_SCHEMAS, META_TYPE, encodeSegment } from "../src/path.js";
import {
	SchemaRegistry,
	SymlinkRef,
	parseTypeList,
	symlinkRef,
	type JsonSchema,
} from "../src/schema.js";
import { $leaf, type Store } from "../src/store.js";
import { decodeLeafAt, deleteField, readTree, writeField, writeTree } from "../src/tree.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

function runTreeSuite(
	name: string,
	factory: () => Promise<{ store: Store; cleanup?: () => Promise<void> }>,
): void {
	describe(`schema-backed tree operations (${name})`, () => {
		it("round-trips rich JS objects, packed binary/typed arrays, empty containers, and hostile keys", async () => {
			const { store, cleanup } = await factory();
			try {
				const registry = new SchemaRegistry();
				const input = {
					name: "caminus",
					count: 42,
					ratio: 3.14,
					active: true,
					nothing: null,
					emptyObj: {},
					emptyArr: [],
					raw: new Uint8Array([0, 1, 2, 255]),
					floats: new Float32Array([1.5, -2.25, 3.75]),
					ints: new Int32Array([-10, 0, 100000]),
					labels: {
						"app.kubernetes.io/name": "worker",
						"@type": "literal-property-not-metadata",
						".git": "not-a-dotfile",
						"": "empty-key",
					},
					nested: {
						deep: [10, 20, 30],
					},
				};

				const { schemaPath } = await writeTree(store, "state", input, {
					registry,
					typeTags: ["AppState", "application/vnd.caminus.state+json"],
				});

				expect(schemaPath?.startsWith(`${META_SCHEMAS}/`)).toBe(true);
				expect(await store.readlink(`state/${META_SCHEMA}`)).toBe(`../${schemaPath}`);

				const typeBytes = await store.readFile(`state/${META_TYPE}`);
				expect(typeBytes).toBeDefined();
				expect(parseTypeList(typeBytes!)).toEqual({
					hard: "object",
					extra: ["AppState", "application/vnd.caminus.state+json"],
					all: ["object", "AppState", "application/vnd.caminus.state+json"],
				});

				expect(dec.decode(await store.readFile("state/count"))).toBe("42");
				expect((await store.stat("state/raw"))?.size).toBe(4);
				expect((await store.stat("state/floats"))?.size).toBe(12);
				expect(
					dec.decode(
						await store.readFile(`state/labels/${encodeSegment("app.kubernetes.io/name")}`),
					),
				).toBe("worker");

				const restored = await readTree<typeof input>(store, "state", {
					registry: new SchemaRegistry(),
				});
				expect(restored).toEqual(input);
			} finally {
				await store.close?.();
				await cleanup?.();
			}
		});

		it("deduplicates schemas across homogeneous arrays and separate objects via symlinks", async () => {
			const { store, cleanup } = await factory();
			try {
				const registry = new SchemaRegistry();
				const users = Array.from({ length: 20 }, (_, i) => ({
					id: i,
					name: `user-${i}`,
					admin: i === 0,
				}));

				await writeTree(store, "users", users, { registry });

				expect((await store.list(META_SCHEMAS)).length).toBe(1);
				expect(await store.stat(`users/0/${META_SCHEMA}`)).toBeUndefined();
				expect(await store.stat(`users/0/${META_TYPE}`)).toBeUndefined();

				const a = await writeTree(store, "pointA", { x: 1, y: 2 }, { registry });
				const b = await writeTree(store, "pointB", { x: 9, y: 8 }, { registry });
				expect(a.schemaPath).toBe(b.schemaPath);
				expect((await store.list(META_SCHEMAS)).length).toBe(2);

				expect(await readTree(store, "users", { registry: new SchemaRegistry() })).toEqual(users);
			} finally {
				await store.close?.();
				await cleanup?.();
			}
		});

		it("supports named shared schemas with cross-file $ref and first-class SymlinkRef", async () => {
			const { store, cleanup } = await factory();
			try {
				const registry = new SchemaRegistry();
				const userSchema: JsonSchema = {
					type: "object",
					properties: {
						name: { type: "string" },
						age: { type: "integer" },
					},
				};
				await registry.ensureStored(store, userSchema, "user");

				const teamSchema: JsonSchema = {
					type: "object",
					properties: {
						title: { type: "string" },
						members: { type: "array", items: { $ref: "./user.json" } },
					},
				};
				const team = {
					title: "core",
					members: [
						{ name: "alice", age: 30 },
						{ name: "bob", age: 28 },
					],
				};
				await writeTree(store, "team", team, {
					registry,
					schema: teamSchema,
					schemaName: "team",
				});
				expect(await readTree(store, "team", { registry: new SchemaRegistry() })).toEqual(team);

				const ref = symlinkRef("../team");
				expect(ref[$leaf]).toBe(true);
				await writeTree(store, "service", { name: "api", team: ref }, { registry });

				const asRef = await readTree<{ name: string; team: SymlinkRef }>(store, "service");
				expect(asRef?.team).toBeInstanceOf(SymlinkRef);
				expect(asRef?.team.target).toBe("../team");

				const followed = await readTree(store, "service", { symlinks: "follow" });
				expect(followed).toEqual({ name: "api", team });
			} finally {
				await store.close?.();
				await cleanup?.();
			}
		});

		it("hydrates existing objects and arrays in place while pruning stale keys", async () => {
			const { store, cleanup } = await factory();
			try {
				const registry = new SchemaRegistry();
				await writeTree(
					store,
					"doc",
					{
						count: 42,
						nested: { a: "fresh", b: true },
						list: [10, 20],
					},
					{ registry },
				);

				const existingNested: Record<string, unknown> = { a: "old", stale: "drop-me" };
				const existingList: unknown[] = [1, 2, 3, 4];
				const existingRoot: Record<string, unknown> = {
					count: 0,
					nested: existingNested,
					list: existingList,
					removedTop: "gone",
				};

				const result = await readTree(store, "doc", {
					registry,
					target: existingRoot,
				});

				// Object and nested container identities preserved!
				expect(result).toBe(existingRoot);
				expect(existingRoot.nested).toBe(existingNested);
				expect(existingRoot.list).toBe(existingList);

				expect(existingRoot).toEqual({
					count: 42,
					nested: { a: "fresh", b: true },
					list: [10, 20],
				});
				expect("stale" in existingNested).toBe(false);
				expect("removedTop" in existingRoot).toBe(false);
			} finally {
				await store.close?.();
				await cleanup?.();
			}
		});

		it("supports fast-path writeField, type-drift refresh, decodeLeafAt, and deleteField", async () => {
			const { store, cleanup } = await factory();
			try {
				const registry = new SchemaRegistry();
				await writeTree(store, "doc", { count: 1, title: "v1" }, { registry });
				const origSchemaLink = await store.readlink(`doc/${META_SCHEMA}`);

				const r1 = await writeField(store, "doc", ["count"], 99, { registry });
				expect(r1.fastPath).toBe(true);
				expect(await store.readlink(`doc/${META_SCHEMA}`)).toBe(origSchemaLink);

				// decodeLeafAt uses compiled codec (tolerating editor trailing newline!)
				expect(await decodeLeafAt(store, "doc", ["count"], enc.encode("123\n"), { registry })).toBe(
					123,
				);

				const r2 = await writeField(store, "doc", ["count"], "ninety-nine", { registry });
				expect(r2.fastPath).toBe(false);
				expect(await store.readlink(`doc/${META_SCHEMA}`)).not.toBe(origSchemaLink);

				await deleteField(store, "doc", ["title"]);
				expect(await readTree(store, "doc", { registry: new SchemaRegistry() })).toEqual({
					count: "ninety-nine",
				});
			} finally {
				await store.close?.();
				await cleanup?.();
			}
		});
	});
}

runTreeSuite("MemoryStore", async () => ({ store: new MemoryStore() }));

runTreeSuite("NodeFsStore", async () => {
	const dir = await mkdtemp(join(tmpdir(), "caminus-tree-"));
	return {
		store: new NodeFsStore(dir),
		cleanup: async () => {
			await rm(dir, { recursive: true, force: true });
		},
	};
});
