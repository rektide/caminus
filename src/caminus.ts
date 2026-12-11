import {
	deserialize,
	type DeserializeOptions,
	type ResolvedDeserializeOptions,
} from "./deserialize.js";
import {
	serialize,
	type ResolvedSerializeOptions,
	type SerializeOptions,
	type WritePrimitiveOptions,
} from "./serialize.js";

export {
	deserialize,
	serialize,
	type DeserializeOptions,
	type ResolvedDeserializeOptions,
	type ResolvedSerializeOptions,
	type SerializeOptions,
	type WritePrimitiveOptions,
};

export * from "./path.js";
export * from "./store.js";
export * from "./memory-store.js";
export * from "./node-fs-store.js";
export * from "./schema.js";
export * from "./tree.js";

export default {
	serialize,
	deserialize,
};
