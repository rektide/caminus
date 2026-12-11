import { readFile } from "../fs/readFile.js";

export async function readPrimitive(path: string): Promise<string> {
	return readFile(path, "utf8");
}
export default readPrimitive;
