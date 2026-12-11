import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { existsOk } from "../src/fs/existsOk.js";
import { getDir } from "../src/fs/getDir.js";
import { rimraf } from "../src/fs/rimraf.js";

describe("fs helpers", () => {
	let testRoot: string;

	beforeEach(async () => {
		testRoot = await mkdtemp(join(tmpdir(), "caminus-fs-"));
	});

	afterEach(async () => {
		await rm(testRoot, { recursive: true, force: true });
	});

	it("getDir creates a new directory and returns undefined, then lists existing files", async () => {
		const dir = join(testRoot, "sub");
		expect(await getDir(dir)).toBeUndefined();

		await writeFile(join(dir, "hello"), "world");
		expect(await getDir(dir)).toEqual(["hello"]);
	});

	it("existsOk ignores EEXIST and rethrows other errors", () => {
		const eexist = Object.assign(new Error("exists"), { code: "EEXIST" });
		expect(() => existsOk(eexist)).not.toThrow();

		const enoent = Object.assign(new Error("missing"), { code: "ENOENT" });
		expect(() => existsOk(enoent)).toThrow("missing");
	});

	it("rimraf recursively removes directories and ignores missing paths", async () => {
		const dir = join(testRoot, "gone");
		await getDir(dir);
		await writeFile(join(dir, "file"), "data");

		await rimraf(dir);
		await expect(rimraf(dir)).resolves.toBeUndefined();
	});
});
