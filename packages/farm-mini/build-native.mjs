import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const writer = process.argv[2];
const host = process.platform + "-" + process.arch;
const run = (program, args, cwd = ".") => execFileSync(program, args, { cwd, stdio: "inherit" });

if (writer === "rust") {
  run("cargo", ["build", "--release", "--locked", "--target-dir", "target"], "native/rust");
  const library =
    {
      darwin: "libfarm_mini.dylib",
      win32: "farm_mini.dll",
    }[process.platform] ?? "libfarm_mini.so";
  copyFileSync(join("native/rust/target/release", library), "dist/rust-" + host + ".node");
} else if (writer === "blood") {
  const root = process.env.BLOOD_JS;
  if (!root) throw new Error("Set BLOOD_JS to a built blood-js checkout and put blood on PATH.");
  run(process.execPath, [
    join(root, "dist/cli.js"),
    "build",
    "native/writer.blood",
    "--release",
    "-o",
    "build/blood",
  ]);
  const { bloodJs } = JSON.parse(readFileSync("build/blood/package.json", "utf8"));
  copyFileSync(join("build/blood", bloodJs.binary), "dist/blood-" + host + ".node");
} else {
  throw new Error("Choose a writer with pnpm build:rust or pnpm build:blood.");
}
