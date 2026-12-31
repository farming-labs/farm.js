import path from "node:path";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

class BuildFirstSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const sorted = await super.sort(files);
    // These small entry files each build and boot several apps. Start them
    // together while the remaining worker runs the shorter tests.
    const buildsApp = (file: TestSpecification) =>
      Number(path.basename(file.moduleId).startsWith("core-external-"));
    return sorted.sort((a, b) => buildsApp(b) - buildsApp(a));
  }
}

export default defineConfig({
  root: path.resolve(__dirname),
  css: {
    postcss: {
      plugins: [],
    },
  },
  test: {
    environment: "node",
    ...(process.env.GITHUB_ACTIONS === "true"
      ? { maxWorkers: "100%", sequence: { sequencer: BuildFirstSequencer } }
      : {}),
    include: ["src/**/*.test.ts"],
  },
});
