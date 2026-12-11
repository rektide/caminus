import type { Stats } from "node:fs";
import {
	lstat,
	mkdir as fsMkdir,
	readdir as fsReaddir,
	readFile as fsReadFile,
	readlink as fsReadlink,
	rm as fsRm,
	rmdir as fsRmdir,
	symlink as fsSymlink,
	unlink as fsUnlink,
	watch as fsWatch,
	writeFile as fsWriteFile,
} from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { ancestorPaths, normalizePath, splitPath } from "./path.js";
import {
	StoreError,
	type BatchOp,
	type EntryKind,
	type ListItem,
	type StatResult,
	type Store,
	type StoreEntry,
	type StoreErrorCode,
	type StoreEvent,
} from "./store.js";

function mapNodeError(err: unknown, path?: string): StoreError {
	if (err instanceof StoreError) return err;
	const nodeErr = err as NodeJS.ErrnoException;
	const codeMap: Record<string, StoreErrorCode> = {
		ENOENT: "ENOENT",
		EEXIST: "EEXIST",
		ENOTDIR: "ENOTDIR",
		EISDIR: "EISDIR",
		ENOTEMPTY: "ENOTEMPTY",
		EBUSY: "EBUSY",
		EINVAL: "EINVAL",
		ELOOP: "ELOOP",
		ENOTSUP: "ENOTSUP",
	};
	const mapped = (nodeErr.code && codeMap[nodeErr.code]) || "EIO";
	return new StoreError(mapped, nodeErr.message || String(err), path);
}

function kindFromStats(st: Stats): EntryKind {
	if (st.isSymbolicLink()) return "symlink";
	if (st.isDirectory()) return "dir";
	return "file";
}

function isEnoent(err: unknown): boolean {
	return (err as NodeJS.ErrnoException)?.code === "ENOENT";
}

/**
 * Local POSIX filesystem implementation of {@link Store} rooted at `rootDir`.
 * Uses `lstat` semantics for direct operations, preserves native symlinks and
 * empty directories, and exposes recursive `watch()`.
 */
export class NodeFsStore implements Store {
	readonly #root: string;

	constructor(rootDir: string) {
		this.#root = resolve(rootDir);
	}

	get root(): string {
		return this.#root;
	}

	#toFsPath(normPath: string): string {
		if (normPath === "") return this.#root;
		return join(this.#root, ...splitPath(normPath));
	}

	async #lstatOrUndefined(fsPath: string): Promise<Stats | undefined> {
		try {
			return await lstat(fsPath);
		} catch (err) {
			if (isEnoent(err) || (err as NodeJS.ErrnoException)?.code === "ENOTDIR") {
				return undefined;
			}
			throw mapNodeError(err, fsPath);
		}
	}

	async #ensureRootDir(): Promise<void> {
		await fsMkdir(this.#root, { recursive: true });
	}

	async #ensureAncestors(normPath: string): Promise<void> {
		await this.#ensureRootDir();
		for (const anc of ancestorPaths(normPath)) {
			const ancFs = this.#toFsPath(anc);
			const st = await this.#lstatOrUndefined(ancFs);
			if (!st) {
				await fsMkdir(ancFs);
			} else if (!st.isDirectory()) {
				throw new StoreError(
					"ENOTDIR",
					`ancestor ${anc} is a ${kindFromStats(st)}, not a dir`,
					anc,
				);
			}
		}
	}

	async stat(path: string): Promise<StatResult | undefined> {
		const norm = normalizePath(path);
		if (norm === "") {
			const st = await this.#lstatOrUndefined(this.#root);
			return st ? { kind: "dir", mtimeMs: st.mtimeMs } : { kind: "dir" };
		}
		const st = await this.#lstatOrUndefined(this.#toFsPath(norm));
		if (!st) return undefined;
		const kind = kindFromStats(st);
		return kind === "file"
			? { kind: "file", size: st.size, mtimeMs: st.mtimeMs }
			: { kind, mtimeMs: st.mtimeMs };
	}

	async get(path: string): Promise<StoreEntry | undefined> {
		const norm = normalizePath(path);
		if (norm === "") {
			return { kind: "dir" };
		}
		const fsPath = this.#toFsPath(norm);
		const st = await this.#lstatOrUndefined(fsPath);
		if (!st) return undefined;

		if (st.isSymbolicLink()) {
			const target = await fsReadlink(fsPath);
			return { kind: "symlink", target };
		}
		if (st.isDirectory()) {
			return { kind: "dir" };
		}
		const buf = await fsReadFile(fsPath);
		return { kind: "file", data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
	}

	async readFile(path: string): Promise<Uint8Array | undefined> {
		const norm = normalizePath(path);
		const st = await this.stat(norm);
		if (!st) return undefined;
		if (st.kind !== "file") {
			throw new StoreError("EINVAL", `${path} is a ${st.kind}, not a file`, norm);
		}
		try {
			const buf = await fsReadFile(this.#toFsPath(norm));
			return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
		} catch (err) {
			if (isEnoent(err)) return undefined;
			throw mapNodeError(err, norm);
		}
	}

	async readlink(path: string): Promise<string | undefined> {
		const norm = normalizePath(path);
		const st = await this.stat(norm);
		if (!st) return undefined;
		if (st.kind !== "symlink") {
			throw new StoreError("EINVAL", `${path} is a ${st.kind}, not a symlink`, norm);
		}
		try {
			return await fsReadlink(this.#toFsPath(norm));
		} catch (err) {
			if (isEnoent(err)) return undefined;
			throw mapNodeError(err, norm);
		}
	}

	async list(dirPath: string): Promise<ListItem[]> {
		const norm = normalizePath(dirPath);
		const fsPath = this.#toFsPath(norm);
		const st = await this.#lstatOrUndefined(fsPath);
		if (!st) return [];
		if (!st.isDirectory()) {
			throw new StoreError("ENOTDIR", `${norm} is a ${kindFromStats(st)}, not a dir`, norm);
		}

		const entries = await fsReaddir(fsPath, { withFileTypes: true });
		const items: ListItem[] = [];
		for (const d of entries) {
			let kind: EntryKind;
			if (d.isSymbolicLink()) kind = "symlink";
			else if (d.isDirectory()) kind = "dir";
			else kind = "file";
			items.push({ name: d.name, kind });
		}
		items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		return items;
	}

	async putFile(path: string, data: Uint8Array): Promise<void> {
		const norm = normalizePath(path);
		if (norm === "") {
			throw new StoreError("EISDIR", "cannot putFile at store root", "");
		}
		await this.#ensureAncestors(norm);
		const fsPath = this.#toFsPath(norm);
		const existing = await this.#lstatOrUndefined(fsPath);
		if (existing && !existing.isFile()) {
			throw new StoreError(
				"EEXIST",
				`cannot putFile over ${kindFromStats(existing)} at ${norm}`,
				norm,
			);
		}
		try {
			await fsWriteFile(fsPath, data);
		} catch (err) {
			throw mapNodeError(err, norm);
		}
	}

	async mkdir(path: string): Promise<void> {
		const norm = normalizePath(path);
		if (norm === "") {
			await this.#ensureRootDir();
			return;
		}
		await this.#ensureAncestors(norm);
		const fsPath = this.#toFsPath(norm);
		const existing = await this.#lstatOrUndefined(fsPath);
		if (existing) {
			if (!existing.isDirectory()) {
				throw new StoreError(
					"EEXIST",
					`cannot mkdir over ${kindFromStats(existing)} at ${norm}`,
					norm,
				);
			}
			return;
		}
		try {
			await fsMkdir(fsPath);
		} catch (err) {
			throw mapNodeError(err, norm);
		}
	}

	async symlink(path: string, target: string): Promise<void> {
		const norm = normalizePath(path);
		if (norm === "") {
			throw new StoreError("EISDIR", "cannot create symlink at store root", "");
		}
		if (target === "") {
			throw new StoreError("EINVAL", "symlink target cannot be empty", norm);
		}
		await this.#ensureAncestors(norm);
		const fsPath = this.#toFsPath(norm);
		const existing = await this.#lstatOrUndefined(fsPath);
		if (existing) {
			if (!existing.isSymbolicLink()) {
				throw new StoreError(
					"EEXIST",
					`cannot create symlink over ${kindFromStats(existing)} at ${norm}`,
					norm,
				);
			}
			await fsUnlink(fsPath);
		}
		try {
			await fsSymlink(target, fsPath);
		} catch (err) {
			throw mapNodeError(err, norm);
		}
	}

	async delete(path: string): Promise<boolean> {
		const norm = normalizePath(path);
		if (norm === "") {
			throw new StoreError("EBUSY", "cannot delete store root", "");
		}
		const fsPath = this.#toFsPath(norm);
		const existing = await this.#lstatOrUndefined(fsPath);
		if (!existing) return false;

		try {
			if (existing.isDirectory()) {
				await fsRmdir(fsPath);
			} else {
				await fsUnlink(fsPath);
			}
			return true;
		} catch (err) {
			throw mapNodeError(err, norm);
		}
	}

	async deleteTree(path: string): Promise<void> {
		const norm = normalizePath(path);
		if (norm === "") {
			const items = await this.list("");
			for (const item of items) {
				await fsRm(this.#toFsPath(item.name), { recursive: true, force: true });
			}
			return;
		}
		await fsRm(this.#toFsPath(norm), { recursive: true, force: true });
	}

	async batch(ops: readonly BatchOp[]): Promise<void> {
		for (const op of ops) {
			switch (op.op) {
				case "putFile":
					await this.putFile(op.path, op.data);
					break;
				case "mkdir":
					await this.mkdir(op.path);
					break;
				case "symlink":
					await this.symlink(op.path, op.target);
					break;
				case "delete":
					await this.delete(op.path);
					break;
				case "deleteTree":
					await this.deleteTree(op.path);
					break;
			}
		}
	}

	async *watch(prefix = "", signal?: AbortSignal): AsyncGenerator<StoreEvent, void, unknown> {
		const normPrefix = normalizePath(prefix);
		await this.#ensureRootDir();
		try {
			const watcher = fsWatch(this.#root, { recursive: true, signal });
			for await (const { filename } of watcher) {
				if (!filename) continue;
				const storePath = filename.split(sep).filter(Boolean).join("/");
				if (!storePath) continue;
				if (
					normPrefix !== "" &&
					storePath !== normPrefix &&
					!storePath.startsWith(`${normPrefix}/`)
				) {
					continue;
				}
				const st = await this.#lstatOrUndefined(this.#toFsPath(storePath));
				if (st) {
					yield { kind: "upsert", path: storePath, entryKind: kindFromStats(st) };
				} else {
					yield { kind: "delete", path: storePath };
				}
			}
		} catch (err) {
			if ((err as { name?: string })?.name === "AbortError") {
				return;
			}
			throw mapNodeError(err, normPrefix);
		}
	}
}
