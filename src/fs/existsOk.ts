export function existsOk(err: unknown): void {
	if ((err as NodeJS.ErrnoException | null)?.code === "EEXIST") {
		return;
	}
	throw err;
}
export default existsOk;
