import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "../src/memory-store.js";
import { NodeFsStore } from "../src/node-fs-store.js";
import { runStoreSuite } from "./store-suite.js";

runStoreSuite("MemoryStore", async () => ({
	store: new MemoryStore(),
}));

runStoreSuite("NodeFsStore", async () => {
	const dir = await mkdtemp(join(tmpdir(), "caminus-nodefs-"));
	return {
		store: new NodeFsStore(dir),
		cleanup: async () => {
			await rm(dir, { recursive: true, force: true });
		},
	};
});
