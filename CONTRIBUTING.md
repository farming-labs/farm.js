# Contributing to Farm.js

Thank you for your interest in contributing to Farm.js! This guide will help you get started.

Repository architecture, package boundaries, verification expectations, and pull request guidance live in [`AGENTS.md`](./AGENTS.md). Coding agents must read and follow it; human contributors can use it as the current maintainer playbook.

## Development Setup

### Prerequisites

- Node.js 22.13 or newer for core development. Use Node.js 24 or newer for the full workspace test suite (`pnpm test`), which includes `@farm.js/eve`.
- pnpm 8+

### Getting Started

1. **Fork and clone the repository**

```bash
git clone https://github.com/your-username/farm.js.git
cd farm.js
```

2. **Install dependencies**

```bash
pnpm install
```

3. **Build all packages**

```bash
pnpm build
```

4. **Start development**

```bash
# Start playground for testing
cd playground
pnpm dev

# Or run tests
pnpm test
```

## Project Structure

```
farm.js/
├── packages/
│   ├── farm/              # Core framework
│   ├── farm-cli/          # @farm.js/cli tools
│   └── create-farm-app/   # @farm.js/create-app tool
├── examples/              # Example applications
├── docs/                  # Documentation site
├── playground/            # Development testing
└── tests/                 # Integration tests
```

## Development Workflow

### Making Changes

1. **Create a feature branch**

```bash
git checkout -b feature/your-feature-name
```

2. **Make your changes**
   - Write code following our style guidelines
   - Add tests for new functionality
   - Update documentation if needed

3. **Test your changes**

```bash
# Run unit tests
pnpm test

# Test in playground
cd playground
pnpm dev

# Test examples
cd examples/basic
pnpm dev
```

4. **Describe the user-facing impact** in your pull request.

### Code Style

- Use TypeScript for all new code
- Follow existing code patterns and conventions
- Use meaningful variable and function names
- Add JSDoc comments for public APIs
- Keep functions small and focused

### Testing

- Write unit tests for utility functions
- Add integration tests for new features
- Test in multiple environments (playground, examples)
- Ensure all existing tests pass

The workspace pins Vitest and its coverage provider to one version. When upgrading,
update every declaration together and run `node --test scripts/vitest-versions.test.js`.
Vitest 5 uses the workspace's Vite peer, clears mock call history before each test,
and exposes benchmarks through the test-context `bench` fixture. Keep benchmark
controls and assertions when migrating a benchmark; use `await bench.compare(...)`
inside a test in a `.bench.ts` file.

Use `pnpm --filter @farm.js/core exec vitest doctor` or
`pnpm --filter @farm.js/react exec vitest doctor` on a quiet machine to compare test
settings. Filters may scope a diagnosis, but a filtered result does not establish
that disabling isolation or changing pools is safe for the whole package. Validate
any recommendation against the full suite before changing shared defaults.

### Running fresh CI checks

The main CI matrix runs on `main` about every four hours (at minute 17 UTC), or
on demand. It no longer runs on every push or pull request. No GitHub Actions workflow
starts automatically on pull requests. Commit attribution is available on demand;
the Android and iOS simulator workflows run nightly and can be dispatched manually.
A merged change may not have been checked by the full matrix yet. Use a manual full-suite run on a branch or release candidate
when a change needs verification before merging.

CI divides each Linux test run into four shards and Windows into five.
Every leg runs the full set of compatible packages for that environment. The
third shard on every leg installs the entire workspace, builds all packages and
checks their published entries. The shard testing Convex also installs the full
workspace so the SDK and provider use compatible React types. Other installs
include the workspace packages, the apps under test and the fixtures imported
directly from other apps. Outside shard three, each shard builds the packages
it tests, including fixture and transitive dependencies. To prepare
shard 1 of 5 on Windows from a clean checkout, run these commands.

```sh
node scripts/install-test-packages.js --skip-incompatible --shard=1/5
node scripts/build-packages.js --skip-incompatible --shard=1/5
```

Lint uses the root tools. The benchmark harness installs its own dependencies
without the apps it measures. Browser, storage and deployment jobs install
the root and the packages needed by their fixtures. To reproduce a job, copy
its install command from `.github/workflows/ci.yml` into a clean checkout.
Keep `--config.dedupe-peer-dependents=false` so pnpm 8 honors the filters.
When a test loads another app by path, include that app and its dependencies
with `--filter <app-name>...`.

Core and React unit tests share the file scheduler in `vitest.shard.ts`.
To refresh its weights, take the median duration for each file across the
three platform and Node combinations in several fresh runs. Record files that
take at least six seconds. Files without a timing still run. Use the same
weights on every shard so they agree on the split.
The default not-found fixture runs on the full build because it links the
Preact, Svelte and Vue renderers from their package directories.

`pnpm build:examples -- --skip-incompatible --jobs=2` runs two example builds
at a time. The two Prisma examples share a generated client and always build
one at a time. Omitting `--jobs` keeps local builds serial.

### How CI reuses a result

The **CI inputs** job looks at the ten most recent successful CI runs from the last
24 hours. It can reuse a complete scheduled or manual run on `main`, or a previous
full push/PR run from this repository, only when the entire Git tree matches,
including file modes, tests, dependencies and workflows. For an earlier pull
request run it checks the merge commit GitHub tested.

On a hit, the job summary links to the original run. GitHub marks the reused jobs
as skipped. Lint and the Linux benchmark harness still run; pull request
attribution is available on demand in its own workflow.
Reused results cannot extend the 24-hour window. A changed file, incomplete proof
or unavailable GitHub API sends CI through the full suite.

To force fresh checks, choose **Run workflow** in CI and select **Run all checks
even if this checkout already passed**, or use **Re-run all jobs**.

### Documentation

- Update relevant documentation in `/docs`
- Add examples for new features
- Update README files if needed
- Include code comments for complex logic

## Submitting Changes

1. **Push your branch**

```bash
git push origin feature/your-feature-name
```

2. **Create a Pull Request**
   - Use a clear, descriptive title
   - Include a detailed description of changes
   - Reference any related issues
   - Include screenshots if applicable

3. **Address feedback**
   - Respond to code review comments
   - Make requested changes
   - Update tests and documentation as needed

## Release Process

Maintainers use Bumpp to align package versions, verify the workspace, create the release
commit and tag, and publish the packages to npm. See [RELEASING.md](./RELEASING.md) for the
commands and recovery steps.

## Getting Help

- **Documentation**: Check the [docs](./docs) first
- **Issues**: Search existing [GitHub issues](https://github.com/farming-labs/farm.js/issues)
- **Discussions**: Use [GitHub Discussions](https://github.com/farming-labs/farm.js/discussions)
- **Discord**: Join our community Discord (link coming soon)

## Code of Conduct

Please be respectful and inclusive in all interactions. We follow the [Contributor Covenant](https://www.contributor-covenant.org/) code of conduct.

## License

By contributing to Farm.js, you agree that your contributions will be licensed under the MIT License.
