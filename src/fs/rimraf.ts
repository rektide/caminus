import { rm } from "node:fs/promises";

export async function rimraf(path: string): Promise<void> {
	await rm(path, { recursive: true, force: true });
}
export default rimraf;
