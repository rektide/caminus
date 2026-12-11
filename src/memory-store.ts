import { ancestorPaths, normalizePath, parentPath, splitPath } from "./path.js";
import {
	StoreError,
	type BatchOp,
	type ListItem,
	type StatResult,
	type Store,
	type StoreEntry,
	type StoreEvent,
} from "./store.js";

type StoredRecord = {
	entry: StoreEntry;
	mtimeMs: number;
};

type Watcher = {
	prefix: string;
	queue: StoreEvent[];
	notify: (() => void) | null;
	closed: boolean;
};

function matchesPrefix(path: string, prefix: string): boolean {
	if (prefix === "") return true;
	return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * In-memory reference implementation of {@link Store} with atomic `batch()` rollback
 * and live `watch()` event delivery.
 */
export class MemoryStore implements Store {
	readonly #entries = new Map<string, StoredRecord>();
	readonly #watchers = new Set<Watcher>();

	#emit(events: readonly StoreEvent[]): void {
		if (events.length === 0 || this.#watchers.size === 0) return;
		for (const watcher of this.#watchers) {
			if (watcher.closed) continue;
			let added = false;
			for (const ev of events) {
				if (matchesPrefix(ev.path, watcher.prefix)) {
					watcher.queue.push(ev);
					added = true;
				}
			}
			if (added && watcher.notify) {
				const fn = watcher.notify;
				watcher.notify = null;
				fn();
			}
		}
	}

	#hasChildren(dirPath: string): boolean {
		const prefix = dirPath === "" ? "" : `${dirPath}/`;
		for (const key of this.#entries.keys()) {
			if (prefix === "" || key.startsWith(prefix)) {
				return true;
			}
		}
		return false;
	}

	#ensureAncestors(normPath: string, events: StoreEvent[]): void {
		const now = Date.now();
		for (const anc of ancestorPaths(normPath)) {
			const existing = this.#entries.get(anc);
			if (!existing) {
				this.#entries.set(anc, { entry: { kind: "dir" }, mtimeMs: now });
				events.push({ kind: "upsert", path: anc, entryKind: "dir" });
			} else if (existing.entry.kind !== "dir") {
				throw new StoreError(
					"ENOTDIR",
					`ancestor ${anc} is a ${existing.entry.kind}, not a dir`,
					anc,
				);
			}
		}
	}

	#putFileSync(path: string, data: Uint8Array, events: StoreEvent[]): void {
		const norm = normalizePath(path);
		if (norm === "") {
			throw new StoreError("EISDIR", "cannot putFile at store root", "");
		}
		this.#ensureAncestors(norm, events);
		const existing = this.#entries.get(norm);
		if (existing && existing.entry.kind !== "file") {
			throw new StoreError(
				"EEXIST",
				`cannot putFile over ${existing.entry.kind} at ${norm}`,
				norm,
			);
		}
		this.#entries.set(norm, {
			entry: { kind: "file", data: new Uint8Array(data) },
			mtimeMs: Date.now(),
		});
		events.push({ kind: "upsert", path: norm, entryKind: "file" });
	}

	#mkdirSync(path: string, events: StoreEvent[]): void {
		const norm = normalizePath(path);
		if (norm === "") {
			return;
		}
		this.#ensureAncestors(norm, events);
		const existing = this.#entries.get(norm);
		if (existing && existing.entry.kind !== "dir") {
			throw new StoreError(
				"EEXIST",
				`cannot mkdir over ${existing.entry.kind} at ${norm}`,
				norm,
			);
		}
		if (!existing) {
			this.#entries.set(norm, { entry: { kind: "dir" }, mtimeMs: Date.now() });
			events.push({ kind: "upsert", path: norm, entryKind: "dir" });
		}
	}

	#symlinkSync(path: string, target: string, events: StoreEvent[]): void {
		const norm = normalizePath(path);
		if (norm === "") {
			throw new StoreError("EISDIR", "cannot create symlink at store root", "");
		}
		if (target === "") {
			throw new StoreError("EINVAL", "symlink target cannot be empty", norm);
		}
		this.#ensureAncestors(norm, events);
		const existing = this.#entries.get(norm);
		if (existing && existing.entry.kind !== "symlink") {
			throw new StoreError(
				"EEXIST",
				`cannot create symlink over ${existing.entry.kind} at ${norm}`,
				norm,
			);
		}
		this.#entries.set(norm, {
			entry: { kind: "symlink", target },
			mtimeMs: Date.now(),
		});
		events.push({ kind: "upsert", path: norm, entryKind: "symlink" });
	}

	#deleteSync(path: string, events: StoreEvent[]): boolean {
		const norm = normalizePath(path);
		if (norm === "") {
			throw new StoreError("EBUSY", "cannot delete store root", "");
		}
		const existing = this.#entries.get(norm);
		if (!existing) {
			return false;
		}
		if (existing.entry.kind === "dir" && this.#hasChildren(norm)) {
			throw new StoreError("ENOTEMPTY", `directory ${norm} is not empty`, norm);
		}
		this.#entries.delete(norm);
		events.push({ kind: "delete", path: norm, entryKind: existing.entry.kind });
		return true;
	}

	#deleteTreeSync(path: string, events: StoreEvent[]): void {
		const norm = normalizePath(path);
		if (norm === "") {
			for (const [k, rec] of this.#entries.entries()) {
				events.push({ kind: "delete", path: k, entryKind: rec.entry.kind });
			}
			this.#entries.clear();
			return;
		}
		const direct = this.#entries.get(norm);
		if (direct) {
			this.#entries.delete(norm);
			events.push({ kind: "delete", path: norm, entryKind: direct.entry.kind });
		}
		const prefix = `${norm}/`;
		for (const [key, rec] of Array.from(this.#entries.entries())) {
			if (key.startsWith(prefix)) {
				this.#entries.delete(key);
				events.push({ kind: "delete", path: key, entryKind: rec.entry.kind });
			}
		}
	}

	async stat(path: string): Promise<StatResult | undefined> {
		const norm = normalizePath(path);
		if (norm === "") {
			return { kind: "dir" };
		}
		const rec = this.#entries.get(norm);
		if (!rec) {
			return undefined;
		}
		if (rec.entry.kind === "file") {
			return { kind: "file", size: rec.entry.data.byteLength, mtimeMs: rec.mtimeMs };
		}
		return { kind: rec.entry.kind, mtimeMs: rec.mtimeMs };
	}

	async get(path: string): Promise<StoreEntry | undefined> {
		const norm = normalizePath(path);
		if (norm === "") {
			return { kind: "dir" };
		}
		const rec = this.#entries.get(norm);
		if (!rec) {
			return undefined;
		}
		if (rec.entry.kind === "file") {
			return { kind: "file", data: new Uint8Array(rec.entry.data) };
		}
		return rec.entry;
	}

	async readFile(path: string): Promise<Uint8Array | undefined> {
		const entry = await this.get(path);
		if (!entry) {
			return undefined;
		}
		if (entry.kind !== "file") {
			throw new StoreError("EINVAL", `${path} is a ${entry.kind}, not a file`, path);
		}
		return entry.data;
	}

	async readlink(path: string): Promise<string | undefined> {
		const entry = await this.get(path);
		if (!entry) {
			return undefined;
		}
		if (entry.kind !== "symlink") {
			throw new StoreError("EINVAL", `${path} is a ${entry.kind}, not a symlink`, path);
		}
		return entry.target;
	}

	async list(dirPath: string): Promise<ListItem[]> {
		const norm = normalizePath(dirPath);
		if (norm !== "") {
			const dir = this.#entries.get(norm);
			if (!dir) {
				return [];
			}
			if (dir.entry.kind !== "dir") {
				throw new StoreError("ENOTDIR", `${norm} is a ${dir.entry.kind}, not a dir`, norm);
			}
		}

		const items: ListItem[] = [];
		for (const [key, rec] of this.#entries.entries()) {
			if (parentPath(key) === norm) {
				const parts = splitPath(key);
				items.push({ name: parts[parts.length - 1]!, kind: rec.entry.kind });
			}
		}
		items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		return items;
	}

	async putFile(path: string, data: Uint8Array): Promise<void> {
		const events: StoreEvent[] = [];
		this.#putFileSync(path, data, events);
		this.#emit(events);
	}

	async mkdir(path: string): Promise<void> {
		const events: StoreEvent[] = [];
		this.#mkdirSync(path, events);
		this.#emit(events);
	}

	async symlink(path: string, target: string): Promise<void> {
		const events: StoreEvent[] = [];
		this.#symlinkSync(path, target, events);
		this.#emit(events);
	}

	async delete(path: string): Promise<boolean> {
		const events: StoreEvent[] = [];
		const deleted = this.#deleteSync(path, events);
		this.#emit(events);
		return deleted;
	}

	async deleteTree(path: string): Promise<void> {
		const events: StoreEvent[] = [];
		this.#deleteTreeSync(path, events);
		this.#emit(events);
	}

	async batch(ops: readonly BatchOp[]): Promise<void> {
		const backup = new Map<string, StoredRecord>();
		for (const [k, rec] of this.#entries.entries()) {
			backup.set(k, {
				mtimeMs: rec.mtimeMs,
				entry:
					rec.entry.kind === "file"
						? { kind: "file", data: new Uint8Array(rec.entry.data) }
						: rec.entry,
			});
		}
		const events: StoreEvent[] = [];
		try {
			for (const op of ops) {
				switch (op.op) {
					case "putFile":
						this.#putFileSync(op.path, op.data, events);
						break;
					case "mkdir":
						this.#mkdirSync(op.path, events);
						break;
					case "symlink":
						this.#symlinkSync(op.path, op.target, events);
						break;
					case "delete":
						this.#deleteSync(op.path, events);
						break;
					case "deleteTree":
						this.#deleteTreeSync(op.path, events);
						break;
				}
			}
			this.#emit(events);
		} catch (err) {
			this.#entries.clear();
			for (const [k, v] of backup.entries()) {
				this.#entries.set(k, v);
			}
			throw err;
		}
	}

	async *watch(prefix = "", signal?: AbortSignal): AsyncGenerator<StoreEvent, void, unknown> {
		const normPrefix = normalizePath(prefix);
		const watcher: Watcher = {
			prefix: normPrefix,
			queue: [],
			notify: null,
			closed: false,
		};

		const onAbort = () => {
			watcher.closed = true;
			if (watcher.notify) {
				const fn = watcher.notify;
				watcher.notify = null;
				fn();
			}
		};

		if (signal?.aborted) {
			return;
		}
		signal?.addEventListener("abort", onAbort, { once: true });
		this.#watchers.add(watcher);

		try {
			while (!watcher.closed) {
				if (watcher.queue.length === 0) {
					await new Promise<void>((resolve) => {
						watcher.notify = resolve;
					});
				}
				while (watcher.queue.length > 0 && !watcher.closed) {
					yield watcher.queue.shift()!;
				}
			}
		} finally {
			watcher.closed = true;
			this.#watchers.delete(watcher);
			signal?.removeEventListener("abort", onAbort);
		}
	}

	async close(): Promise<void> {
		for (const watcher of this.#watchers) {
			watcher.closed = true;
			if (watcher.notify) {
				const fn = watcher.notify;
				watcher.notify = null;
				fn();
			}
		}
		this.#watchers.clear();
	}
}
