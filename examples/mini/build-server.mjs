import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const target = join(root, "server", "target");
execFileSync(
  "cargo",
  ["build", "--release", "--locked", "--lib", "--features", "live", "--target-dir", target],
  {
    cwd: join(root, "server"),
    stdio: "inherit",
  },
);
const library =
  { darwin: "libmini_server.dylib", win32: "mini_server.dll" }[process.platform] ??
  "libmini_server.so";
mkdirSync(join(root, ".farm"), { recursive: true });
const staging = join(root, ".farm", "server-" + process.pid + ".node");
try {
  copyFileSync(join(target, "release", library), staging);
  renameSync(staging, join(root, ".farm", "server.node"));
} finally {
  rmSync(staging, { force: true });
}
