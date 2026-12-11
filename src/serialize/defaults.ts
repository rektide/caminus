import { getDir } from "../fs/getDir.js";
import { rimraf } from "../fs/rimraf.js";
import { writeFile } from "../fs/writeFile.js";
import { serialize } from "../serialize.js";
import { recordType } from "./recordType.js";

export interface WritePrimitiveOptions {
	encoding?: BufferEncoding;
	mode?: number;
}

export interface ResolvedSerializeOptions {
	writeOptions: WritePrimitiveOptions;
	dirMode: number;
	ignoreFunctions?: boolean;
	getDir: (dir: string, mode?: number) => Promise<string[] | undefined>;
	writePrimitive: (path: string, val: string, opts?: WritePrimitiveOptions) => Promise<unknown>;
	recordType: (path: string, val: unknown, opts: ResolvedSerializeOptions) => Promise<unknown>;
	rmdir: (dir: string) => Promise<unknown>;
	serialize: (dir: string, val: unknown, opts?: SerializeOptions) => Promise<unknown>;
}

export type SerializeOptions = Partial<ResolvedSerializeOptions>;

export type DefaultsSource = ResolvedSerializeOptions | (() => ResolvedSerializeOptions);

export type ChangeDefaultsHandler = (
	newDefaults: DefaultsSource,
	oldDefaults: DefaultsSource,
) => void;

/**
 * Sealed copy of the default flyweight object
 */
export const defaults: Readonly<ResolvedSerializeOptions> = Object.freeze<ResolvedSerializeOptions>(
	{
		writeOptions: {
			encoding: "utf8",
			mode: 0o640,
		},
		dirMode: 0o750,
		getDir,
		writePrimitive: writeFile,
		recordType,
		rmdir: rimraf,
		serialize,
	},
);

export function defaultsFactory(props?: SerializeOptions): ResolvedSerializeOptions {
	return { ...defaults, ...props };
}

let currentDefaults: DefaultsSource = defaultsFactory();
let changeDefaultsHandler: ChangeDefaultsHandler | undefined;

export function setChangeDefaultsHandler(handler: ChangeDefaultsHandler | undefined): void {
	changeDefaultsHandler = handler;
}

export function getChangeDefaultsHandler(): ChangeDefaultsHandler | undefined {
	return changeDefaultsHandler;
}

export function setCurrentDefaults(newDefaults: DefaultsSource): void {
	const oldDefaults = currentDefaults;
	currentDefaults = newDefaults;
	if (changeDefaultsHandler) {
		changeDefaultsHandler(newDefaults, oldDefaults);
	}
}

export function currentFactory(): ResolvedSerializeOptions {
	if (typeof currentDefaults === "function") {
		return currentDefaults();
	}
	return { ...currentDefaults };
}

export default currentFactory;
