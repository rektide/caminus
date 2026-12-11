import type { Stats } from "node:fs";
import { deserialize } from "../deserialize.js";
import { readdir } from "../fs/readdir.js";
import { stat } from "../fs/stat.js";
import { clean } from "./clean.js";
import { isPrimitive } from "./isPrimitive.js";
import { readPrimitive } from "./readPrimitive.js";
import { resolveName } from "./resolveName.js";

export interface ResolvedDeserializeOptions {
	cleanup: boolean;
	stat: (path: string) => Promise<Stats>;
	isPrimitive: (stat: Stats) => boolean;
	readPrimitive: (path: string) => Promise<unknown>;
	readdir: (path: string) => Promise<string[]>;
	arrayCheck: (o: unknown) => boolean;
	resolveName: (filename: string) => string | number;
	clean: (o: Record<PropertyKey, unknown>, key: PropertyKey) => unknown;
	pre?: (keys: (string | number)[], values: unknown[]) => void;
	deserialize: (path: string, val?: unknown, opts?: DeserializeOptions) => Promise<unknown>;
}

export type DeserializeOptions = Partial<ResolvedDeserializeOptions>;

export type DefaultsSource = ResolvedDeserializeOptions | (() => ResolvedDeserializeOptions);

export type ChangeDefaultsHandler = (
	newDefaults: DefaultsSource,
	oldDefaults: DefaultsSource,
) => void;

function defaultArrayCheck(o: unknown): boolean {
	return typeof o === "object" && o !== null && (o as { length?: unknown }).length !== undefined;
}

/**
 * Sealed copy of the default flyweight object
 */
export const defaults: Readonly<ResolvedDeserializeOptions> = Object.freeze({
	cleanup: true,
	stat,
	isPrimitive,
	readPrimitive,
	readdir,
	arrayCheck: defaultArrayCheck,
	resolveName,
	clean,
	deserialize,
});

export function defaultsFactory(props?: DeserializeOptions): ResolvedDeserializeOptions {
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

export function currentFactory(): ResolvedDeserializeOptions {
	if (typeof currentDefaults === "function") {
		return currentDefaults();
	}
	return { ...currentDefaults };
}

export default currentFactory;
