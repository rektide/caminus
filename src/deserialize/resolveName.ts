const digitsOnly = /^\d+$/;

export function resolveName(filename: string): string | number {
	if (digitsOnly.test(filename)) {
		const num = Number.parseInt(filename, 10);
		if (String(num) === filename) {
			return num;
		}
	}
	return filename;
}
export default resolveName;
