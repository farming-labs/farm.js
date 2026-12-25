import type { NitroOptions } from "nitro/types";
import { expectTypeOf } from "vitest";
import type { NitroPreset } from "../types";

// The names the union lists for editors, without the `string & {}` that accepts any other.
type ListedNames<T> = T extends string ? (string extends T ? never : T) : never;

// `| string` would leave no names to suggest.
expectTypeOf<"node-server">().toExtend<ListedNames<NitroPreset>>();
// Every suggested preset is one that Nitro has.
expectTypeOf<ListedNames<NitroPreset>>().toExtend<NitroOptions["preset"]>();
// Any other name is accepted, such as a preset from a package.
expectTypeOf<string>().toExtend<NitroPreset>();
