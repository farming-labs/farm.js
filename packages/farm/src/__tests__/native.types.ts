import { expectTypeOf } from "vitest";
import {
  native,
  type FarmDeviceKey,
  type FarmDeviceKeyErrorCode,
  type FarmDeviceKeyStatus,
} from "../native";

// Compiled by the package type-check; nothing here runs.

// native.DeviceKey is typed by Farm.js itself: no app spec, no farm.d.ts.
expectTypeOf(native.DeviceKey.available).returns.toEqualTypeOf<boolean>();
expectTypeOf(native.DeviceKey.status).returns.resolves.toEqualTypeOf<FarmDeviceKeyStatus>();
expectTypeOf<FarmDeviceKeyStatus>().toEqualTypeOf<{
  biometry: "faceID" | "touchID" | "opticID" | "biometric" | "none";
  enrolled: boolean;
}>();
expectTypeOf(native.DeviceKey.create).toEqualTypeOf<(name: string) => Promise<string>>();
expectTypeOf(native.DeviceKey.publicKey).toEqualTypeOf<(name: string) => Promise<string | null>>();
expectTypeOf(native.DeviceKey.sign).toEqualTypeOf<
  (name: string, data: string, reason: string) => Promise<string>
>();
expectTypeOf(native.DeviceKey.remove).toEqualTypeOf<(name: string) => Promise<void>>();
expectTypeOf<FarmDeviceKeyErrorCode>().toEqualTypeOf<
  "canceled" | "unavailable" | "locked_out" | "no_key" | "invalid_args"
>();
expectTypeOf<Omit<typeof native.DeviceKey, "available">>().toEqualTypeOf<FarmDeviceKey>();

// @ts-expect-error sign takes the reason the prompt shows.
void native.DeviceKey.sign("session", "AQID");
