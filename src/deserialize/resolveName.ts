const notD = /[^\d]/;

export function resolveName(filename: string): string | number {
	const num = Number.parseFloat(filename);
	if (num && notD.test(filename)) {
		return filename;
	}
	return num || filename;
}
export default resolveName;
