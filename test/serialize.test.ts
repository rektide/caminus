import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { serialize } from "../src/serialize.js";

async function readFiles(dir: string): Promise<Record<string, string>> {
	const files = await readdir(dir);
	const out: Record<string, string> = {};
	await Promise.all(
		files.map(async (file) => {
			out[file] = await readFile(join(dir, file), "utf8");
		}),
	);
	return out;
}

describe("serialize", () => {
	let testRoot: string;

	beforeEach(async () => {
		testRoot = await mkdtemp(join(tmpdir(), "caminus-serialize-"));
	});

	afterEach(async () => {
		await rm(testRoot, { recursive: true, force: true });
	});

	it("serializes a plain object", async () => {
		const testDir = join(testRoot, "serialize-object");
		const data = {
			person: "reg nullify",
			band: "Cataclysmic Combo",
		};
		await serialize(testDir, data);

		const reads = await readFiles(testDir);
		expect(reads).toEqual(data);
	});

	it("serializes a sparse array with @type @collection", async () => {
		const testDir = join(testRoot, "serialize-array");
		// eslint-disable-next-line no-sparse-arrays
		const data = ["old", , "thrashbag"];
		await serialize(testDir, data);

		const reads = await readFiles(testDir);
		expect(reads["@type"]).toBe("@collection");
		delete reads["@type"];
		expect(reads).toEqual({ "0": "old", "2": "thrashbag" });
	});

	it("removes stray files from existing directories", async () => {
		const testDir = join(testRoot, "stray-files");
		await mkdir(testDir);
		await writeFile(join(testDir, "stray"), "rm yoself");

		const data = { person: "randon dent", parent: "arthur dent" };
		await serialize(testDir, data);

		const reads = await readFiles(testDir);
		expect(reads).toEqual(data);
	});

	it("preserves @type when re-serializing an array over an existing array", async () => {
		const testDir = join(testRoot, "reserialize-array");
		await serialize(testDir, ["a", "b", "c"]);
		await serialize(testDir, ["x", "y"]);

		const reads = await readFiles(testDir);
		expect(reads).toEqual({
			"@type": "@collection",
			"0": "x",
			"1": "y",
		});
	});

	it("serializes deep nested structures and numeric/boolean primitives", async () => {
		const testDir = join(testRoot, "serialize-deep");
		const data = {
			foo: 7,
			active: true,
			place: {
				state: "em",
				zip: "07354",
				street: "813 theba dr",
			},
			tags: ["spam", "yoyodyne", "test-data"],
		};
		await serialize(testDir, data);

		expect(await readFile(join(testDir, "foo"), "utf8")).toBe("7");
		expect(await readFile(join(testDir, "active"), "utf8")).toBe("true");
		expect(await readFiles(join(testDir, "place"))).toEqual(data.place);
		expect(await readFiles(join(testDir, "tags"))).toEqual({
			"@type": "@collection",
			"0": "spam",
			"1": "yoyodyne",
			"2": "test-data",
		});
	});

	it("throws on functions unless ignoreFunctions is enabled", async () => {
		const testDir = join(testRoot, "serialize-fn");
		const data = { ok: "yes", fn: () => 123 };

		await expect(serialize(testDir, data)).rejects.toThrow("Unexpected function");

		await serialize(testDir, data, { ignoreFunctions: true });
		const reads = await readFiles(testDir);
		expect(reads).toEqual({ ok: "yes" });
	});
});
