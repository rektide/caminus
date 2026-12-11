import { mkdir } from "./mkdir.js";
import { readdir } from "./readdir.js";

/**
 * Return the list of files in a directory, creating the directory if needed.
 * Returns undefined when the directory was newly created.
 */
export async function getDir(dir: string, mode?: number): Promise<string[] | undefined> {
	try {
		await mkdir(dir, mode !== undefined ? { mode } : undefined);
		return undefined;
	} catch (err) {
		if ((err as NodeJS.ErrnoException | null)?.code === "EEXIST") {
			return readdir(dir);
		}
		throw err;
	}
}
export default getDir;
