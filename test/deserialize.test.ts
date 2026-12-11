import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { deserialize } from "../src/deserialize.js";
import { resolveName } from "../src/deserialize/resolveName.js";
import { serialize } from "../src/serialize.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const carDir = join(__dirname, "fixtures", "deserialize", "car");

interface Wheel {
	wear: string;
	position?: string;
}

type WheelCollection = Wheel[] & { "@type"?: string };

interface Car {
	engine: string;
	headlights?: string;
	wheel: WheelCollection;
}

describe("deserialize", () => {
	let testRoot: string;

	beforeEach(async () => {
		testRoot = await mkdtemp(join(tmpdir(), "caminus-deserialize-"));
	});

	afterEach(async () => {
		await rm(testRoot, { recursive: true, force: true });
	});

	it("deserializes car fixture", async () => {
		const car = await deserialize<Car>(carDir);
		expect(car.wheel).toHaveLength(4);
		expect(car.wheel["@type"]).toBe("@collection");
		expect(car.engine).toBe("600V 2000A special");
		expect(car.wheel[0]).toEqual({ wear: "15" });
		expect(car.wheel[3]).toEqual({ wear: "15" });
	});

	it("deserializes into existing state and cleans removed keys", async () => {
		const wheels: WheelCollection = [
			{ wear: "old0" },
			{ wear: "old1" },
			{ wear: "old2" },
			{ wear: "old3" },
			{ wear: "old4", position: "bed" },
		];
		const state: Car = {
			engine: "old",
			headlights: "led",
			wheel: wheels,
		};

		const car = await deserialize<Car>(carDir, state);
		expect(car).toBe(state);
		expect(car.headlights).toBeUndefined();
		expect(car.wheel[4]).toBeUndefined();

		// existing indices present on disk must be updated, not wiped by cleanup
		expect(car.wheel[0]).toEqual({ wear: "15" });
		expect(car.wheel[1]).toEqual({ wear: "12" });
		expect(car.wheel[2]).toEqual({ wear: "13" });
		expect(car.wheel[3]).toEqual({ wear: "15" });
		expect(car.wheel["@type"]).toBe("@collection");
		expect(car.engine).toBe("600V 2000A special");
	});

	it("throws when target container type mismatches @collection", async () => {
		await expect(deserialize(carDir, [] as unknown)).rejects.toThrow("Expected `val` object");
		await expect(deserialize(join(carDir, "wheel"), {})).rejects.toThrow("Expected `val` array");
	});

	it("roundtrips serialize and deserialize", async () => {
		const outDir = join(testRoot, "roundtrip");
		const original = {
			title: "caminus",
			count: 42,
			nested: { a: "alpha", b: "beta" },
			items: ["first", "second"],
		};
		await serialize(outDir, original);

		const restored = await deserialize<{
			title: string;
			count: string;
			nested: { a: string; b: string };
			items: string[] & { "@type"?: string };
		}>(outDir);

		expect(restored.title).toBe("caminus");
		expect(restored.count).toBe("42");
		expect(restored.nested).toEqual({ a: "alpha", b: "beta" });
		expect(Array.isArray(restored.items)).toBe(true);
		expect(restored.items[0]).toBe("first");
		expect(restored.items[1]).toBe("second");
		expect(restored.items["@type"]).toBe("@collection");
	});
});

describe("resolveName", () => {
	it("converts canonical non-negative integers to numbers and preserves other strings", () => {
		expect(resolveName("0")).toBe(0);
		expect(resolveName("1")).toBe(1);
		expect(resolveName("42")).toBe(42);
		expect(resolveName("01")).toBe("01");
		expect(resolveName("12px")).toBe("12px");
		expect(resolveName("@type")).toBe("@type");
		expect(resolveName("engine")).toBe("engine");
		expect(resolveName("")).toBe("");
	});
});
