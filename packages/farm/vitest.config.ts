import path from "path";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { farmTestDefaults } from "../../vitest.shared";
import { selectShard, weight } from "../../vitest.shard";

class DurationBalancedSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    return selectShard(files, index, count);
  }

  override async sort(files: TestSpecification[]) {
    const sorted = await super.sort(files);
    // Start long builds first so one does not keep a whole shard waiting at the end.
    return this.ctx.config.shard ? sorted.sort((a, b) => weight(b) - weight(a)) : sorted;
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
    ...farmTestDefaults,
    environment: "jsdom",
    globals: true,
    ...(process.env.GITHUB_ACTIONS === "true" ? { maxWorkers: "100%" } : {}),
    sequence: { sequencer: DurationBalancedSequencer },
    include: ["src/**/*.test.{ts,tsx}", "src/**/*.spec.{ts,tsx}"],
    coverage: {
      include: ["src/**/*.{ts,tsx}"],
      reporter: ["text", "json", "html"],
      exclude: ["node_modules/", "dist/", "**/*.test.*", "**/*.spec.*"],
    },
  },
});
