#!/usr/bin/env node
// Pack this checkout's built @farm.js packages into evals/.packages, which the eval sandboxes
// install. Run `pnpm build` at the repository root first, and pack again after rebuilding.
import { PACKED_DIR, packWorkspacePackages } from "../lib/packages.mjs";

const { packages } = packWorkspacePackages();
console.log(`Packed ${Object.values(packages).join(", ")} into ${PACKED_DIR}.`);
