#!/usr/bin/env node

// Match Vite's startup path by reusing Node's on-disk compilation cache when
// the runtime supports it. Older Node releases keep the existing behavior.
try {
  const nodeModule = require("node:module");
  nodeModule.enableCompileCache?.();
  const flushCompileCache = () => {
    try {
      nodeModule.flushCompileCache?.();
    } catch {}
  };
  setTimeout(flushCompileCache, 10_000).unref();
  // Node writes the cache when the process exits, but not when a signal ends it, and Ctrl+C
  // ends `farm dev`: a server stopped within 10s left the next start with an empty cache.
  // Write it, then let the signal end the process as before when nothing else handles it.
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      flushCompileCache();
      if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
    });
  }
} catch {}

const { Command, CommanderError, program } = require("commander");
const { version } = require("../package.json");

const banner = `
░██████████   ░███    ░█████████  ░███     ░███         ░█████   ░██████
░██          ░██░██   ░██     ░██ ░████   ░████           ░██   ░██   ░██
░██         ░██  ░██  ░██     ░██ ░██░██ ░██░██           ░██  ░██
░█████████ ░█████████ ░█████████  ░██ ░████ ░██           ░██   ░████████
░██        ░██    ░██ ░██   ░██   ░██  ░██  ░██     ░██   ░██          ░██
░██        ░██    ░██ ░██    ░██  ░██       ░██     ░██   ░██   ░██   ░██
░██        ░██    ░██ ░██     ░██ ░██       ░██ ░██  ░██████     ░██████
`;

program
  .name("farm")
  .description("Farm.js CLI - the framework for the web and agents")
  .version(version);
program.addHelpText("beforeAll", `${banner}\n`);

function collectOption(value, previous) {
  return [...(previous || []), value];
}

function parsePortOption(value) {
  if (!/^\d+$/.test(value)) {
    throw new Error("--port must be an integer between 1 and 65535.");
  }
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("--port must be an integer between 1 and 65535.");
  }
  return port;
}

// Expected platform failures (missing config or shell package) carry their own fix; skip the stack.
function formatCommandError(error) {
  // An MCP error can quote the server's own text, so show its control characters as escapes.
  if (error?.name === "FarmMcpError") {
    return require("../dist/mcp.js").toTerminalText(error.message);
  }
  return error?.name === "FarmDesktopError" || error?.name === "FarmMobileError"
    ? error.message
    : error;
}

function resolvePlatformOption(options) {
  const chosen = ["web", "desktop", "mobile"].filter((platform) => options[platform]);
  if (chosen.length > 1) {
    throw new Error(
      `Choose one platform: ${chosen.map((platform) => `--${platform}`).join(" or ")}.`,
    );
  }
  if (options.profile !== undefined && !options.desktop && !options.mobile) {
    throw new Error(
      "--profile selects a desktop or mobile build profile; use it with --desktop or --mobile.",
    );
  }
  return chosen[0] ?? "web";
}

function telemetryCommandPath(command) {
  const segments = [];
  let current = command;
  while (current && current !== program) {
    segments.unshift(current.name());
    current = current.parent;
  }
  return segments.join(":");
}

function telemetryDeployTarget(commandPath, options) {
  if (commandPath !== "deploy") return undefined;
  if (options.vercel) return "vercel";
  if (options.cloudflare) return "cloudflare";
  if (options.netlify) return "netlify";
  if (options.custom) return "custom";
  return undefined;
}

// Prints a command's result. Keeps writing to stdout after the hook below moves the console.
const print = console.log.bind(console);

function printsData(commandPath, options) {
  if (commandPath === "auth:migrate") return options.dryRun === true && !options.write;
  if (commandPath === "config:inspect") return options.report !== true;
  return options.json === true;
}

// Another program reads the output of these commands, so stdout carries only the result. What the
// farm.config file, a plugin, or Farm.js logs while the app loads goes to stderr instead.
program.hook("preAction", (_command, actionCommand) => {
  if (printsData(telemetryCommandPath(actionCommand), actionCommand.opts())) {
    globalThis.console = new console.Console(process.stderr);
  }
});

program.hook("preAction", (_command, actionCommand) => {
  if (process.env.FARM_TELEMETRY_DISABLED === "1") return;
  const commandPath = telemetryCommandPath(actionCommand);
  if (commandPath.startsWith("telemetry") || commandPath === "agent:commands") return;
  const options = actionCommand.opts();
  queueMicrotask(() => {
    const { resolveFarmTelemetryCommand, trackFarmCommand } = require("../dist/telemetry.js");
    const command = resolveFarmTelemetryCommand(commandPath);
    if (!command) return;
    void trackFarmCommand({
      command,
      packageVersion: version,
      deployTarget: telemetryDeployTarget(commandPath, options),
    });
  });
});

program
  .command("dev")
  .description("Start development server")
  .option("-p, --port <port>", "Override the port to run the server on")
  .option("-H, --host [host]", "Listen on every interface, or on the given address")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("--cron", "Run configured cron routes in-process during development")
  .option("--desktop", "Open the app in its desktop shell, guarded like the packaged app")
  .option(
    "--mobile",
    "Open the app in its mobile shell on an emulator, device, or simulator (preview)",
  )
  .option("--os <os>", "With --mobile: android (default) or ios")
  .option("--web", "Develop the web app (the default)")
  .option(
    "--profile <name>",
    "Profile passed to a function-valued desktop or mobile block",
    undefined,
  )
  .action(async (options) => {
    try {
      const platform = resolvePlatformOption(options);
      if (options.os !== undefined && platform !== "mobile") {
        throw new Error("--os needs --mobile.");
      }
      if (platform === "mobile") {
        if (options.cron) throw new Error("--cron is not available with --mobile.");
        const { devFarmMobile } = require("../dist/mobile.js");
        await devFarmMobile({
          root: options.root,
          port: options.port === undefined ? undefined : parsePortOption(options.port),
          host: options.host,
          profile: options.profile,
          os: options.os,
        });
        return;
      }
      if (platform === "desktop") {
        if (options.cron) throw new Error("--cron is not available with --desktop.");
        if (options.host !== undefined) {
          throw new Error("--host is not available with --desktop; the desktop app is local only.");
        }
        const { devFarmDesktop } = require("../dist/desktop.js");
        await devFarmDesktop({
          root: options.root,
          port: options.port === undefined ? undefined : parsePortOption(options.port),
          profile: options.profile,
        });
        process.exit(0);
      }
      // The flag alone picks the platform; a stale FARM_PLATFORM never turns a web build desktop.
      delete process.env.FARM_PLATFORM;
      const { keepRunningAfterUncaughtErrors, startDevServer } = require("../dist/dev.js");
      let cron;
      // The server the last config edit started, if one did.
      let restarted;
      const devServerStarted = keepRunningAfterUncaughtErrors();
      const server = await startDevServer(
        {
          root: options.root,
        },
        options.port === undefined ? undefined : parsePortOption(options.port),
        options.host,
        {
          // A config edit starts a new server: the schedule moves to it with the edited jobs.
          onRestart(next) {
            restarted = next;
            if (cron) void cron.follow(next);
          },
        },
      );
      devServerStarted();
      if (options.cron) {
        const { startFarmDevCronScheduler } = require("../dist/index.js");
        cron = await startFarmDevCronScheduler(server, { root: options.root });
        // An edit saved while the schedule started replaced the server it was given.
        if (restarted) void cron.follow(restarted);
      }
    } catch (error) {
      console.error("Failed to start development server:", formatCommandError(error));
      process.exit(1);
    }
  });

program
  .command("build")
  .description("Build for production")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("-p, --preset <preset>", "Nitro preset (node-server, vercel, cloudflare, etc.)")
  .option("--desktop", "Build a native desktop app with its own local server")
  .option("--mobile", "Build the mobile client and generate the native project (preview)")
  .option(
    "--os <os>",
    "With --mobile: android (default) or ios (also builds the simulator app with Xcode and an iOS simulator runtime)",
  )
  .option("--apk", "With --mobile, also build the debug APK with Gradle")
  .option("--web", "Build for a web deployment (the default)")
  .option(
    "--profile <name>",
    "Profile passed to a function-valued desktop or mobile block",
    undefined,
  )
  .action(async (options) => {
    try {
      const platform = resolvePlatformOption(options);
      if (options.apk && platform !== "mobile") throw new Error("--apk needs --mobile.");
      if (options.os !== undefined && platform !== "mobile") {
        throw new Error("--os needs --mobile.");
      }
      if (platform === "mobile") {
        if (options.preset) {
          throw new Error(
            "--preset is not available with --mobile; the app loads pages from mobile.server.",
          );
        }
        const { buildFarmMobile } = require("../dist/mobile.js");
        await buildFarmMobile({
          root: options.root,
          profile: options.profile,
          os: options.os,
          apk: options.apk,
        });
        return;
      }
      if (platform === "desktop") {
        if (options.preset) {
          throw new Error("--preset is not available with --desktop; the desktop shell picks it.");
        }
        const { buildFarmDesktop } = require("../dist/desktop.js");
        await buildFarmDesktop({ root: options.root, profile: options.profile });
        return;
      }
      // The flag alone picks the platform; a stale FARM_PLATFORM never turns a web build desktop.
      delete process.env.FARM_PLATFORM;
      const { buildFarm } = require("../dist/build.js");
      await buildFarm({
        root: options.root,
        preset: options.preset,
      });
    } catch (error) {
      console.error("Failed to build:", formatCommandError(error));
      process.exit(1);
    }
  });

const configCommand = program.command("config").description("Inspect resolved configuration");

configCommand
  .command("inspect")
  .description("Print a resolved platform block, such as farm config inspect --desktop")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("--desktop", "Print the desktop block")
  .option("--mobile", "Print the mobile block and its farm-routes.json (preview)")
  .option("--os <os>", "Target OS: macos, windows, linux (--desktop) or android, ios (--mobile)")
  .option("--profile <name>", "Profile passed to a function-valued block")
  .option("--command <command>", "Resolve as for dev or build (default: build)")
  .option(
    "--report",
    "With --mobile: run the native screen analyzer and write .farm/output/mobile/native-report.json",
  )
  .action(async (options) => {
    try {
      if (options.report && !options.mobile) {
        throw new Error("--report needs --mobile.");
      }
      if (options.desktop && options.mobile) {
        throw new Error("Choose one block: --desktop or --mobile.");
      }
      if (!options.desktop && !options.mobile) {
        throw new Error("Choose a block to inspect: farm config inspect --desktop or --mobile.");
      }
      if (
        options.command !== undefined &&
        options.command !== "dev" &&
        options.command !== "build"
      ) {
        throw new Error("--command must be dev or build.");
      }
      if (options.mobile && options.report) {
        const { reportFarmMobileNative } = require("../dist/mobile.js");
        const { table, warnings } = await reportFarmMobileNative({
          root: options.root,
          os: options.os,
          profile: options.profile,
          command: options.command,
        });
        console.log(table);
        for (const warning of warnings) console.warn(`warning: ${warning}`);
        return;
      }
      if (options.mobile) {
        const { inspectFarmMobileConfig } = require("../dist/mobile.js");
        const result = await inspectFarmMobileConfig({
          root: options.root,
          os: options.os,
          profile: options.profile,
          command: options.command,
        });
        print(JSON.stringify(result, null, 2));
        return;
      }
      const { inspectFarmDesktopConfig } = require("../dist/desktop.js");
      const result = await inspectFarmDesktopConfig({
        root: options.root,
        os: options.os,
        profile: options.profile,
        command: options.command,
      });
      print(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error("Failed to inspect config:", formatCommandError(error));
      process.exitCode = 1;
    }
  });

program
  .command("start")
  .description("Run the Node server produced by farm build")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("-p, --port <port>", "Port for the server to listen on")
  .option("-H, --host <host>", "Host for the server to bind to")
  .action(async (options) => {
    try {
      const { startFarmCli } = require("../dist/start.js");
      await startFarmCli(options);
    } catch (error) {
      const code = error?.name === "FarmStartError" ? ` [${error.code}]` : "";
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Failed to start${code}: ${message}`);
      process.exitCode = 1;
    }
  });

const authCommand = program.command("auth").description("Manage Farm-native authentication");

authCommand
  .command("migrate")
  .description("Create or update the Farm Auth database schema")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("-c, --config <config>", "Path to farm config file")
  .option("-w, --write <file>", "Write the statements to a file instead of running them")
  .option("--dry-run", "Print the statements instead of running them")
  .action(async (options) => {
    try {
      const { migrateFarmAuth } = require("../dist/index.js");
      await migrateFarmAuth({
        root: options.root,
        configPath: options.config,
        write: options.write,
        dryRun: options.dryRun,
      });
    } catch (error) {
      console.error("Failed to migrate Farm Auth:", error);
      process.exit(1);
    }
  });

program
  .command("upgrade")
  .description("Upgrade installed Farm.js packages to a stable or beta release")
  .option("-r, --root <root>", "Project root", process.cwd())
  .option("--latest", "Upgrade to the latest stable release")
  .option("--beta", "Upgrade to the latest beta release")
  .option("--dry-run", "Print the package-manager commands without installing")
  .action(async (options) => {
    try {
      if (options.latest === options.beta) {
        throw new Error("Choose exactly one release channel: --latest (stable) or --beta.");
      }

      const { formatFarmUpgradePlan, upgradeFarm } = require("../dist/index.js");
      const result = await upgradeFarm({
        root: options.root,
        channel: options.beta ? "beta" : "latest",
        dryRun: options.dryRun,
      });
      console.log(formatFarmUpgradePlan(result.plan));
      if (result.vite) {
        console.log(
          `Moved vite from ${result.vite.from} to ${result.vite.to}, the version @farm.js/core pins.`,
        );
      }
      console.log(
        result.executed
          ? `Upgraded ${result.plan.packages.length} Farm package${
              result.plan.packages.length === 1 ? "" : "s"
            } to ${result.plan.channel}.`
          : "Dry run only. No packages were changed.",
      );
    } catch (error) {
      console.error("Failed to upgrade Farm packages:", error);
      process.exit(1);
    }
  });

program
  .command("generate")
  .description("Generate route/API types and integration schema artifacts")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("-c, --config <config>", "Path to farm config file")
  .option(
    "--orm <orm>",
    "Schema target to generate (prisma, drizzle, postgres, mysql, sqlite, mongodb)",
  )
  .option("--dialect <dialect>", "SQL dialect for Drizzle generation (postgres, mysql, sqlite)")
  .option("-o, --output <output>", "Custom output path")
  .option("--check", "Fail when committed generated framework types are stale")
  .action(async (options) => {
    try {
      const { generateFarmArtifacts } = require("../dist/index.js");
      await generateFarmArtifacts({
        root: options.root,
        configPath: options.config,
        orm: options.orm,
        dialect: options.dialect,
        output: options.output,
        check: options.check,
      });
    } catch (error) {
      console.error("Failed to generate Farm artifacts:", error);
      process.exit(1);
    }
  });

const schemaCommand = program
  .command("schema")
  .description("Inspect and create the database tables integrations and plugins declare");

schemaCommand
  .command("migrate")
  .description("Create every plugin's tables, dependencies first")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("-c, --config <config>", "Path to farm config file")
  .option("-w, --write <file>", "Write the statements to one file instead of printing them")
  .option("--apply", "Execute the statements against the database")
  .option("--allow-destructive", "Also run migration steps that delete data")
  .action(async (options) => {
    try {
      const { askToConfirm, migrateAllSchemas } = require("../dist/index.js");
      await migrateAllSchemas({
        root: options.root,
        configPath: options.config,
        write: options.write,
        apply: options.apply,
        allowDestructive: options.allowDestructive,
        // Only a person at a terminal is asked; scripts and CI print and stop.
        confirm: process.stdin.isTTY && process.stdout.isTTY ? askToConfirm : undefined,
      });
    } catch (error) {
      console.error("Failed to migrate:", error?.message ?? error);
      process.exit(1);
    }
    // Database clients can keep the event loop alive.
    process.exit(0);
  });

schemaCommand
  .command("check")
  .description("Compare declared tables and their references with the live database")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("-c, --config <config>", "Path to farm config file")
  .option("--timeout <ms>", "How long connecting, and each query, may take", "10000")
  .option("--json", "Print machine-readable JSON")
  .action(async (options) => {
    let report;
    try {
      const timeoutMs = Number(options.timeout);
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error("--timeout must be a positive number of milliseconds.");
      }
      const { runSchemaCheck } = require("../dist/index.js");
      report = await runSchemaCheck({ root: options.root, configPath: options.config, timeoutMs });
    } catch (error) {
      console.error("Failed to check the schema:", error?.message ?? error);
      process.exit(1);
    }
    const { formatSchemaCheck } = require("../dist/index.js");
    const output = options.json ? JSON.stringify(report, null, 2) : formatSchemaCheck(report);
    // Database clients can keep the event loop alive, so exit once the
    // report is flushed instead of waiting for them to close.
    process.stdout.write(`${output}\n`, () => process.exit(report.ok ? 0 : 1));
  });

class DoctorCommand extends Command {
  error(message, options) {
    if (this.opts().json) {
      throw new CommanderError(2, "DOCTOR_INVALID_ARGUMENTS", message);
    }
    super.error(message, options);
  }
}

function parseDoctorProbeOptions(options) {
  for (const key of ["root", "config"]) {
    if (options[key] === "") throw new Error(`Pass a path to \`--${key}\`.`);
  }
  const timeoutMs = Number(options.timeout);
  if (!/^\d+$/.test(options.timeout) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new Error("Pass an integer from 1 to 2147483647 milliseconds to `--timeout`.");
  }
  const port = options.port === undefined ? undefined : parsePortOption(options.port);
  if (
    options.url !== undefined &&
    (!/^https?:\/\//i.test(options.url) || !URL.canParse(options.url))
  ) {
    throw new Error("Pass an absolute HTTP or HTTPS URL to `--url`.");
  }
  if (options.host !== undefined) {
    const host = require("node:net").isIPv6(options.host) ? `[${options.host}]` : options.host;
    if (/[\s/\\@?#]/.test(host) || !URL.canParse(`http://${host}:80`)) {
      throw new Error("Pass a hostname or IP address to `--host`. Set the port with `--port`.");
    }
  }
  return { timeoutMs, port };
}

const doctorCommand = new DoctorCommand("doctor").copyInheritedSettings(program);
program.addCommand(doctorCommand);
doctorCommand
  .allowExcessArguments(false)
  .description("Inspect project configuration and the running Farm runtime")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("-c, --config <config>", "Path to farm config file")
  .option("-p, --port <port>", "Port of a running local app")
  .option("--host <host>", "Host of a running local app")
  .option("--url <url>", "Base URL of a running Farm app")
  .option("--offline", "Inspect project files without probing a running app")
  .option("--registry", "Verify Farm beta dist-tags against the npm registry")
  .option("--fix", "Apply safe additive corrections without overwriting application files")
  .option("--timeout <ms>", "Live runtime probe timeout in milliseconds", "1200")
  .option("--json", "Print machine-readable JSON")
  .action(async (options) => {
    let probe;
    try {
      probe = parseDoctorProbeOptions(options);
    } catch (error) {
      doctorCommand.error(error.message);
    }
    try {
      const { formatFarmDoctorReport, runFarmDoctor } = require("../dist/index.js");
      const report = await runFarmDoctor({
        root: options.root,
        configPath: options.config,
        ...probe,
        host: options.host,
        url: options.url,
        offline: options.offline,
        registry: options.registry,
        fix: options.fix,
      });
      print(options.json ? JSON.stringify(report, null, 2) : formatFarmDoctorReport(report));
      if (report.health === "error") process.exitCode = 1;
    } catch (error) {
      console.error("Failed to inspect Farm app:", error);
      process.exit(1);
    }
  });

const agentCommand = program
  .command("agent")
  .description("Discover Farm CLI commands and check how agents can use an app");

function listCommands(parent, path = []) {
  return parent.commands.flatMap((command) => {
    const commandPath = [...path, command.name()];
    const entry = {
      path: commandPath,
      description: command.description(),
      aliases: command.aliases(),
      arguments: command.registeredArguments.map((argument) => ({
        name: argument.name(),
        required: argument.required,
        variadic: argument.variadic,
      })),
      options: command
        .createHelp()
        .visibleOptions(command)
        .map((option) => ({
          flags: option.flags,
          long: option.long,
          short: option.short,
          value: option.required ? "required" : option.optional ? "optional" : "none",
          description: option.description,
        })),
    };
    return [entry, ...listCommands(command, commandPath)];
  });
}

agentCommand
  .command("commands")
  .description("List the built-in commands and flags in this Farm CLI")
  .option("--json", "Print the versioned command catalog as JSON")
  .allowExcessArguments(false)
  .action((options) => {
    const commands = listCommands(program);
    if (options.json) {
      print(JSON.stringify({ schemaVersion: 1, cliVersion: version, commands }));
    } else {
      for (const command of commands) {
        console.log(`farm ${command.path.join(" ")}  ${command.description}`);
      }
    }
  });

agentCommand
  .command("check [url]")
  .description("Probe a running app's agent surfaces: Markdown mirrors, llms.txt, APIs, and MCP")
  .option("--path <path>", "Page to check, relative to the URL", "/")
  .option("--mcp <path>", "Path of the MCP endpoint (default: from the API catalog, or /api/mcp)")
  .option("--timeout <ms>", "Per-request timeout in milliseconds", "5000")
  .option("--json", "Print machine-readable JSON")
  .action(async (url, options) => {
    try {
      const { formatFarmAgentCheckReport, runFarmAgentCheck } = require("../dist/index.js");
      const timeoutMs = Number.parseInt(options.timeout, 10);
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error("--timeout must be a positive number of milliseconds.");
      }
      const report = await runFarmAgentCheck({
        url,
        path: options.path,
        mcpPath: options.mcp,
        timeoutMs,
      });
      print(options.json ? JSON.stringify(report, null, 2) : formatFarmAgentCheckReport(report));
      if (report.health === "error") process.exitCode = 1;
    } catch (error) {
      console.error("Failed to check the app:", error?.message ?? error);
      process.exit(1);
    }
  });

program
  .command("explain <path>")
  .description("Explain how a URL maps to a Farm route and deployment runtime")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("-c, --config <config>", "Path to farm config file")
  .option("--json", "Print machine-readable JSON")
  .action(async (pathname, options) => {
    try {
      const { explainFarmRoute, formatFarmRouteExplanation } = require("../dist/index.js");
      const explanation = await explainFarmRoute(pathname, {
        root: options.root,
        configPath: options.config,
      });
      print(
        options.json
          ? JSON.stringify(explanation, null, 2)
          : formatFarmRouteExplanation(explanation),
      );
    } catch (error) {
      console.error("Failed to explain Farm route:", error);
      process.exit(1);
    }
  });

// The hosted gateway is the only one sent an API key unless the developer vouches for theirs.
const trustGatewayOption = [
  "--trust-gateway",
  "Send your Farm.js Infrastructure API key to a --gateway you run",
];

program
  .command("preview")
  .description("Create a public URL for a running local Farm app")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("-c, --config <config>", "Path to farm config file")
  .option("-p, --port <port>", "Port of the running local app")
  // No default: an omitted --host falls back to FARM_PREVIEW_HOST, then localhost.
  .option("--host <host>", "Host of the running local app (default: localhost)")
  .option("--url <url>", "Full local URL to expose")
  .option(
    "--gateway <url>",
    "Advanced: override the hosted Farm Preview gateway URL",
    process.env.FARM_PREVIEW_GATEWAY_URL,
  )
  .option(...trustGatewayOption)
  .option(
    "--provider <provider>",
    "Advanced: preview provider to use (farm, local)",
    process.env.FARM_PREVIEW_PROVIDER,
  )
  .option("--name <name>", "Readable preview URL name")
  .option("--project <slug>", "Dashboard project (defaults to the app package name)")
  .option("--expires <duration>", "Preview lifetime, for example 30m, 2h, or 1d")
  .option("--login", "Sign in again instead of reusing the saved Farm Preview account")
  .option("--dry-run", "Validate target detection and print the preview plan without opening it")
  .option("--no-probe", "Skip local reachability check when --port is provided")
  .option("--mcp", "Serve Instant Preview to a coding agent as an MCP server over stdio")
  .action(async (options) => {
    if (options.mcp) {
      try {
        const { runPreviewMcpServer } = require("../dist/index.js");
        await runPreviewMcpServer(
          {
            root: options.root,
            configPath: options.config,
            host: options.host,
            gatewayUrl: options.gateway,
            provider: options.provider,
            project: options.project,
            trustGateway: options.trustGateway,
          },
          version,
        );
        process.exit(0);
      } catch (error) {
        console.error("Failed to serve Instant Preview over MCP:", error);
        process.exit(1);
      }
    }
    try {
      const { previewFarm } = require("../dist/index.js");
      await previewFarm({
        root: options.root,
        configPath: options.config,
        port: options.port,
        host: options.host,
        url: options.url,
        gatewayUrl: options.gateway,
        name: options.name,
        project: options.project,
        expires: options.expires,
        login: options.login,
        trustGateway: options.trustGateway,
        dryRun: options.dryRun,
        // Commander stores --no-probe as `probe: false`.
        noProbe: options.probe === false,
        provider: options.provider,
      });
    } catch (error) {
      console.error("Failed to create preview:", error);
      process.exit(1);
    }
  });

const gatewayOption = [
  "--gateway <url>",
  "Advanced: override the hosted Farm Preview gateway URL",
  process.env.FARM_PREVIEW_GATEWAY_URL,
];

program
  .command("login")
  .description("Sign in to Farm Preview without starting a preview")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option(...gatewayOption)
  .option(...trustGatewayOption)
  .action(async (options) => {
    try {
      const { loginToFarmPreview } = require("../dist/index.js");
      await loginToFarmPreview({
        root: options.root,
        gatewayUrl: options.gateway,
        trustGateway: options.trustGateway,
      });
    } catch (error) {
      console.error("Failed to sign in:", error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

program
  .command("logout")
  .description("Sign out of Farm Preview on this machine")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option(...gatewayOption)
  .action(async (options) => {
    try {
      const { logoutOfFarmPreview } = require("../dist/index.js");
      await logoutOfFarmPreview({ root: options.root, gatewayUrl: options.gateway });
    } catch (error) {
      console.error("Failed to sign out:", error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

program
  .command("whoami")
  .description("Show which credential farm preview uses")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option(...gatewayOption)
  .option(...trustGatewayOption)
  .action(async (options) => {
    try {
      const { whoamiFarmPreview } = require("../dist/index.js");
      // Exits 1 when farm preview would need a browser sign-in, for scripts.
      const signedIn = await whoamiFarmPreview({
        root: options.root,
        gatewayUrl: options.gateway,
        trustGateway: options.trustGateway,
      });
      if (!signedIn) {
        process.exit(1);
      }
    } catch (error) {
      console.error("Failed to check sign-in:", error instanceof Error ? error.message : error);
      process.exit(1);
    }
  });

program
  .command("migrate [source]")
  .description("Run one-shot migration commands or migrate from another framework")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("-c, --config <config>", "Path to farm config file")
  .option("--command <command>", "Migration command to run; can be repeated", collectOption, [])
  .option("--dry-run", "Print migration commands without running them")
  .option(
    "--write",
    "Apply framework migration changes; framework migrations are dry-run by default",
  )
  .option("--force", "Overwrite existing files during framework migrations")
  .action(async (source, options) => {
    try {
      const { migrateFarm } = require("../dist/index.js");
      await migrateFarm({
        root: options.root,
        configPath: options.config,
        commands: options.command,
        dryRun: options.dryRun,
        source,
        write: options.write,
        force: options.force,
      });
    } catch (error) {
      console.error("Failed to run migrations:", error);
      process.exit(1);
    }
  });

const storageCommand = program.command("storage").description("Manage Farm application databases");
for (const operation of ["plan", "apply"]) {
  storageCommand
    .command(operation)
    .description(
      operation === "plan"
        ? "List configured managed databases locally"
        : "Provision or reuse configured managed databases",
    )
    .option("-r, --root <root>", "App directory", process.cwd())
    .action(async ({ root }) => {
      try {
        const { reconcileFarmStorage } = require("../dist/index.js");
        const names = await reconcileFarmStorage(root, operation === "apply");
        for (const name of names)
          console.log(operation === "apply" ? "Ready:" : "Ensure SQLite:", name);
        if (!names.length) console.log("No managed databases configured.");
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });
}

const cronCommand = program
  .command("cron")
  .description("Inspect, invoke, and synchronize framework-native cron routes");

cronCommand
  .command("sync")
  .description("Plan or apply the deployed manifest's Farm.js Infra schedules")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("--manifest <path>", "Built cron manifest", ".farm/cron-manifest.json")
  .requiredOption("--url <url>", "Deployed app's public HTTPS origin")
  .option("--apply", "Replace the endpoint's Infra schedules")
  .option("--allow-delete", "Allow an applied sync to clear all endpoint schedules")
  .option("--json", "Print the versioned plan or result as JSON")
  .addHelpText(
    "after",
    '\nWith cron: { provider: "farmjs" }, run after each deployment:\n  farm cron sync --url https://app.example.com          # plan, no network\n  farm cron sync --url https://app.example.com --apply  # replace the endpoint\'s jobs\nNeeds FARMJS_ENVIRONMENT; --apply also needs FARMJS_API_KEY with cron:jobs.\nOptional: FARMJS_PROJECT_ID, FARMJS_API_URL.',
  )
  .action(async (options) => {
    try {
      const { syncFarmCronJobs } = require("../dist/index.js");
      const result = await syncFarmCronJobs(options);
      print(
        options.json
          ? JSON.stringify(result, null, 2)
          : [
              `${result.applied ? "Applied" : "Plan"}: ${result.jobs.length} Infra cron job(s) for ${result.endpoint}`,
              `Environment: ${result.environment}; project: ${result.projectId || "key scope"}; service: ${result.apiUrl}`,
              ...result.jobs.map(
                (job) => `  ${job.name}: ${job.schedule.join(", ")} -> ${job.path}`,
              ),
              ...(result.applied
                ? []
                : [
                    result.jobs.length
                      ? "Run again with --apply after deploying this artifact."
                      : "This clears the endpoint's Infra schedules. Apply with --apply --allow-delete.",
                  ]),
            ].join("\n"),
      );
    } catch (error) {
      const code = error?.name === "FarmCronSyncError" ? ` [${error.code}]` : "";
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Failed to sync cron routes${code}: ${message}`);
      if (error?.cause instanceof Error) console.error(`Cause: ${error.cause.message}`);
      process.exitCode = 1;
    }
  });

cronCommand
  .command("list")
  .description("List cron routes configured in farm.config")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("-c, --config <config>", "Path to farm config file")
  .option("--json", "Print machine-readable JSON")
  .action(async (options) => {
    try {
      const { formatFarmCronJobs, listFarmCronJobs } = require("../dist/index.js");
      const jobs = await listFarmCronJobs({
        root: options.root,
        configPath: options.config,
      });
      print(options.json ? JSON.stringify(jobs, null, 2) : formatFarmCronJobs(jobs));
    } catch (error) {
      console.error("Failed to list cron routes:", error);
      process.exit(1);
    }
  });

cronCommand
  .command("run <name>")
  .description("Invoke one configured cron route on a running Farm app")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("-c, --config <config>", "Path to farm config file")
  .option("-p, --port <port>", "Port of the running local app", "3000")
  .option("--host <host>", "Host of the running local app", "localhost")
  .option("--url <url>", "Base URL of a running Farm app")
  .option("--secret <secret>", "Bearer secret (defaults to CRON_SECRET)")
  .option("--json", "Print the complete invocation result as JSON")
  .action(async (name, options) => {
    try {
      const { runFarmCronJob } = require("../dist/index.js");
      const result = await runFarmCronJob(name, {
        root: options.root,
        configPath: options.config,
        port: options.port,
        host: options.host,
        url: options.url,
        secret: options.secret,
      });
      if (options.json) {
        print(JSON.stringify(result, null, 2));
      } else {
        console.log(
          `Cron ${result.job.name} completed with ${result.status} in ${result.durationMs}ms.`,
        );
        if (result.body !== null && result.body !== undefined && result.body !== "") {
          console.log(
            typeof result.body === "string" ? result.body : JSON.stringify(result.body, null, 2),
          );
        }
      }
    } catch (error) {
      console.error("Failed to run cron route:", error);
      process.exit(1);
    }
  });

const addCommand = program.command("add").description("Add Farm.js components to the current app");

addCommand
  .command("integration [provider]")
  .alias("integrations")
  .description("Add an official Farm.js integration to the app registry")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("-k, --key <key>", "Registry key to use in appIntegrations")
  .option("-f, --file <file>", "Path to the app integrations registry", "src/lib/integrations.ts")
  .option("--force", "Overwrite an existing generated integration component")
  .option("--dry-run", "Show what would be added without writing files")
  .option("--route-file <file>", "Route file path for route-based integrations")
  .option("--ui", "Also install the provider's shadcn-based Farm UI feature pack")
  .option("--skip-package-json", "Do not add @farm.js/integrations to package.json")
  .option("--skip-config", "Do not create or update farm.config")
  .option("-l, --list", "List supported integration providers")
  .action(async (provider, options) => {
    try {
      const {
        addFarmIntegration,
        listFarmIntegrationProviders,
      } = require("../dist/add-integration.js");

      if (options.list) {
        for (const entry of listFarmIntegrationProviders()) {
          console.log(`${entry.name.padEnd(13)} ${entry.description}`);
        }
        return;
      }

      if (!provider) {
        console.error("Please pass an integration provider, or use --list.");
        process.exit(1);
      }

      const result = await addFarmIntegration({
        root: options.root,
        provider,
        key: options.key,
        integrationsFile: options.file,
        routeFile: options.routeFile,
        ui: options.ui,
        dryRun: options.dryRun,
        force: options.force,
        skipPackageJson: options.skipPackageJson,
        skipConfig: options.skipConfig,
      });

      const verb = options.dryRun ? "Prepared" : "Added";
      if (result.mode === "route") {
        console.log(`${verb} ${result.provider} route at ${result.routePath || result.routeFile}`);
      } else {
        console.log(`${verb} ${result.provider} integration as appIntegrations.${result.key}`);
      }

      if (result.ui) {
        console.log(`UI feature: ${result.ui.feature}`);
        if (result.ui.components.length) {
          console.log(`Shadcn components: ${result.ui.components.join(", ")}`);
        }
      }

      if (result.created.length) {
        console.log("Created:");
        for (const file of result.created) {
          console.log(`  ${file}`);
        }
      }

      if (result.updated.length) {
        console.log("Updated:");
        for (const file of result.updated) {
          console.log(`  ${file}`);
        }
      }

      if (result.env.length) {
        console.log("Environment:");
        for (const key of result.env) {
          console.log(`  ${key}`);
        }
      }

      if (result.notes.length) {
        console.log("Notes:");
        for (const note of result.notes) {
          console.log(`  ${note}`);
        }
      }
    } catch (error) {
      console.error("Failed to add integration:", error);
      process.exit(1);
    }
  });

program
  .command("deploy")
  .description("Deploy to a platform from deploy.target or a platform flag")
  .option("-r, --root <root>", "Root directory", process.cwd())
  .option("--vercel", "Deploy to Vercel")
  .option("--cloudflare", "Deploy to Cloudflare")
  .option("--netlify", "Deploy to Netlify")
  .option("--prod", "Deploy to production (Vercel: uses prebuilt output)")
  .option("--plan", "Print the resolved deployment plan without building or deploying")
  .option("--custom", "Use your own credentials (not Farm.js managed)")
  .action(async (options) => {
    try {
      const { deployFarm } = require("../dist/index.js");
      await deployFarm(options);
    } catch (error) {
      const code = error?.name === "FarmDeployError" ? ` [${error.code}]` : "";
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Failed to deploy${code}: ${message}`);
      process.exitCode = 1;
    }
  });

async function readMcpCallStdin({ explicit }) {
  if (process.stdin.isTTY && !explicit) return undefined;
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text.trim().length > 0 ? text : undefined;
}

const mcpCommand = program
  .command("mcp")
  .description("Connect, search, call, read, and mount Farm.js & standard MCP servers");

mcpCommand
  .command("connect [target]")
  .description("Discover an MCP server, cache its catalog locally, and set it as active")
  .option("--profile <name>", "Save connection under a custom profile name")
  .option("--server <name>", "Select a specific server from /.well-known/ai-catalog.json")
  .option(
    "--bearer-token-env <envVar>",
    "Environment variable holding the Bearer token (never persisted to disk)",
  )
  .option("--json", "Print connection details as JSON")
  .action(async (target, options) => {
    try {
      const { connectFarmMcp } = require("../dist/mcp.js");
      const result = await connectFarmMcp(target, {
        profile: options.profile,
        server: options.server,
        bearerTokenEnv: options.bearerTokenEnv,
      });
      if (options.json) {
        print(
          JSON.stringify(
            {
              profile: result.profile,
              discoveredVia: result.discoveredVia,
              counts: {
                tools: result.catalog.tools.length,
                resources: result.catalog.resources.length,
                resourceTemplates: result.catalog.resourceTemplates.length,
                prompts: result.catalog.prompts.length,
                skills: result.catalog.skills.length,
              },
            },
            null,
            2,
          ),
        );
        return;
      }
      console.log(
        `Connected "${result.profile.name}" -> ${result.profile.endpoint} (${result.discoveredVia})`,
      );
      console.log(
        `Catalog cached: ${result.catalog.tools.length} tools, ${result.catalog.resources.length} resources, ${result.catalog.resourceTemplates.length} templates, ${result.catalog.prompts.length} prompts, ${result.catalog.skills.length} skills`,
      );
      if (result.profile.catalogEtag) {
        console.log(`Catalog ETag: ${result.profile.catalogEtag}`);
      }
      console.log(`Resource cache TTL: ${result.profile.cacheTtlMs}ms`);
    } catch (error) {
      console.error("Failed to connect to MCP server:", formatCommandError(error));
      process.exitCode = 1;
    }
  });

mcpCommand
  .command("status")
  .description("Show active MCP profile, cached catalog counts, and ETag status")
  .option("--profile <name>", "Inspect a specific saved profile")
  .option("--check-stale", "Contact the server to check whether the cached catalog ETag changed")
  .option("--bearer-token-env <envVar>", "Environment variable holding the Bearer token")
  .option("--json", "Print status as JSON")
  .action(async (options) => {
    try {
      const { getFarmMcpStatus, toTerminalText } = require("../dist/mcp.js");
      const status = await getFarmMcpStatus({
        profile: options.profile,
        checkStale: Boolean(options.checkStale),
        bearerTokenEnv: options.bearerTokenEnv,
      });
      if (options.json) {
        print(JSON.stringify(status, null, 2));
        return;
      }
      if (!status.current) {
        console.log("No active MCP connection. Run `farm mcp connect [url]` to connect.");
        return;
      }
      const { profile } = status.current;
      console.log(`Active profile: ${profile.name}`);
      console.log(`Endpoint: ${profile.endpoint}`);
      console.log(toTerminalText(`Server: ${profile.serverName} v${profile.serverVersion}`));
      console.log(
        `Cached: ${status.current.toolsCount} tools, ${status.current.resourcesCount} resources, ${status.current.resourceTemplatesCount} templates, ${status.current.promptsCount} prompts, ${status.current.skillsCount} skills`,
      );
      if (profile.catalogEtag) {
        console.log(`Catalog ETag: ${profile.catalogEtag}`);
      }
      if (status.current.stale !== undefined) {
        console.log(`Catalog status: ${status.current.stale ? "stale (re-run connect)" : "fresh"}`);
      }
      console.log(`Resource cache TTL: ${profile.cacheTtlMs}ms`);
      console.log(`Fetched at: ${status.current.fetchedAt}`);
    } catch (error) {
      console.error("Failed to read MCP status:", formatCommandError(error));
      process.exitCode = 1;
    }
  });

mcpCommand
  .command("search [query...]")
  .description("Search tools, resources, prompts, and skills locally (0-RTT) or live (--deep)")
  .option("--profile <name>", "Use a specific saved profile")
  .option("--kind <kind>", "Filter by kind: all, tools, resources, prompts, skills", "all")
  .option("--read-only", "Only return read-only tools")
  .option("--limit <n>", "Maximum number of matches to return")
  .option("--deep", "Also run the server's live search tool against the query")
  .option("--bearer-token-env <envVar>", "Environment variable holding the Bearer token")
  .option("--json", "Print search results as JSON")
  .action(async (queryParts, options) => {
    try {
      const { formatSearchMatches, searchFarmMcp } = require("../dist/mcp.js");
      const query = Array.isArray(queryParts) ? queryParts.join(" ") : "";
      const limit = options.limit !== undefined ? Number.parseInt(options.limit, 10) : undefined;
      const result = await searchFarmMcp(query, {
        profile: options.profile,
        kind: options.kind,
        readOnly: Boolean(options.readOnly),
        limit: Number.isFinite(limit) ? limit : undefined,
        deep: Boolean(options.deep),
        bearerTokenEnv: options.bearerTokenEnv,
      });
      print(formatSearchMatches(result, Boolean(options.json)));
    } catch (error) {
      console.error("Failed to search MCP catalog:", formatCommandError(error));
      process.exitCode = 1;
    }
  });

mcpCommand
  .command("help <tool>")
  .description("Show 0-RTT local usage and parameter flags for an MCP tool")
  .option("--profile <name>", "Use a specific saved profile")
  .option("--json", "Print tool schema and generated flags as JSON")
  .action(async (tool, options) => {
    try {
      const { helpFarmMcpTool } = require("../dist/mcp.js");
      const result = await helpFarmMcpTool(tool, {
        profile: options.profile,
        json: Boolean(options.json),
      });
      print(result.text);
    } catch (error) {
      console.error("Failed to show MCP tool help:", formatCommandError(error));
      process.exitCode = 1;
    }
  });

mcpCommand
  .command("call <tool> [args...]")
  .description("Invoke an MCP tool with --flags, --input JSON, or piped stdin")
  .option("--profile <name>", "Use a specific saved profile")
  .option("--input <json>", "Pass full JSON arguments object")
  .option("--read-only", "Refuse to call tools not marked readOnlyHint")
  .option("-y, --yes", "Confirm calling tools marked destructiveHint")
  .option("--bearer-token-env <envVar>", "Environment variable holding the Bearer token")
  .option("--json", "Print raw MCP tool response as JSON")
  .allowUnknownOption(true)
  .helpOption(false)
  .action(async (tool, extraArgs, options) => {
    try {
      const { callFarmMcpTool } = require("../dist/mcp.js");
      const forwarded = Array.isArray(extraArgs) ? [...extraArgs] : [];
      if (options.input !== undefined) {
        forwarded.unshift("--input", options.input);
      }
      const result = await callFarmMcpTool(tool, forwarded, {
        profile: options.profile,
        readOnly: Boolean(options.readOnly),
        yes: Boolean(options.yes),
        json: Boolean(options.json),
        bearerTokenEnv: options.bearerTokenEnv,
        readStdin: readMcpCallStdin,
      });
      if (result.mode === "help") {
        print(result.helpText);
        return;
      }
      if (result.outputText) {
        print(result.outputText);
      }
      if (result.response?.isError) {
        process.exitCode = 1;
      }
    } catch (error) {
      console.error("Failed to call MCP tool:", formatCommandError(error));
      process.exitCode = 1;
    }
  });

mcpCommand
  .command("read <uri>")
  .description("Lazily read an MCP resource or skill:// URI with local TTL caching")
  .option("--profile <name>", "Use a specific saved profile")
  .option("--no-cache", "Bypass the local TTL cache and fetch live")
  .option("--bearer-token-env <envVar>", "Environment variable holding the Bearer token")
  .option("--json", "Print raw MCP resource contents as JSON")
  .action(async (uri, options) => {
    try {
      const { readFarmMcpResource } = require("../dist/mcp.js");
      const result = await readFarmMcpResource(uri, {
        profile: options.profile,
        noCache: options.cache === false,
        bearerTokenEnv: options.bearerTokenEnv,
        json: Boolean(options.json),
      });
      print(result.outputText);
    } catch (error) {
      console.error("Failed to read MCP resource:", formatCommandError(error));
      process.exitCode = 1;
    }
  });

mcpCommand
  .command("mount <targetOrDir> [dir]")
  .description("Project an MCP server into a Unix-native directory (or hand off to mcpfs on Linux)")
  .option("--profile <name>", "Save or select a specific profile name")
  .option("--server <name>", "Select a specific server from /.well-known/ai-catalog.json")
  .option("--bearer-token-env <envVar>", "Environment variable holding the Bearer token")
  .option("--fuse", "Hand off to Linux mcpfs-fusefs instead of cross-platform projection")
  .option("--virtiofs", "Hand off to Linux mcpfs-virtiofs instead of cross-platform projection")
  .option("--dry-run", "With --fuse or --virtiofs, print the command without executing it")
  .option("--windows-wrappers", "Also emit .cmd wrapper scripts on non-Windows platforms")
  .option("--json", "Print mount metadata as JSON")
  .action(async (targetOrDir, dir, options) => {
    try {
      const { mountFarmMcp } = require("../dist/mcp.js");
      const result = await mountFarmMcp(targetOrDir, dir, {
        profile: options.profile,
        server: options.server,
        bearerTokenEnv: options.bearerTokenEnv,
        fuse: Boolean(options.fuse),
        virtiofs: Boolean(options.virtiofs),
        dryRun: Boolean(options.dryRun),
        windowsWrappers: options.windowsWrappers ? true : undefined,
        farmBin: __filename,
      });
      if (options.json) {
        print(JSON.stringify(result, null, 2));
        return;
      }
      if (result.mode === "fuse" || result.mode === "virtiofs") {
        if (result.dryRun) {
          console.log(result.plan.commandLine);
        } else {
          console.log(`Mounted "${result.profile.name}" via ${result.plan.binary}`);
        }
        return;
      }
      console.log(`Mounted "${result.profile.name}" at ${result.mountDir}`);
      console.log(
        `Projected ${result.tools.length} tools, ${result.resourcesCount} resources (${result.resourceTemplatesCount} templates), ${result.skills.length} skills, ${result.prompts.length} prompts`,
      );
    } catch (error) {
      console.error("Failed to mount MCP server:", formatCommandError(error));
      process.exitCode = 1;
    }
  });

mcpCommand
  .command("unmount <dir>")
  .description("Safely remove a directory previously created by `farm mcp mount`")
  .action(async (dir) => {
    try {
      const { unmountFarmMcp } = require("../dist/mcp.js");
      const result = await unmountFarmMcp(dir);
      console.log(`Unmounted "${result.profile}" from ${result.mountDir}`);
    } catch (error) {
      console.error("Failed to unmount MCP directory:", formatCommandError(error));
      process.exitCode = 1;
    }
  });

const telemetryCommand = program
  .command("telemetry")
  .description("Control anonymous Farm.js product telemetry");

telemetryCommand
  .command("status")
  .description("Show the current telemetry setting")
  .action(async () => {
    const { getFarmTelemetryStatus } = require("../dist/telemetry.js");
    const status = await getFarmTelemetryStatus();
    console.log(`Anonymous telemetry: ${status.enabled ? "enabled" : "disabled"}`);
    console.log(`Active for this command: ${status.active ? "yes" : "no"}`);
    console.log(`Setting source: ${status.source}`);
    if (status.reason) console.log(`Reason: ${status.reason}`);
    console.log(`Local anonymous ID: ${status.anonymousId ? "created" : "not created"}`);
    console.log(`Configuration: ${status.configFile}`);
    console.log("Privacy details: https://farmjs.dev/docs/telemetry");
  });

telemetryCommand
  .command("enable")
  .description("Enable anonymous Farm.js product telemetry")
  .action(async () => {
    const { setFarmTelemetryEnabled } = require("../dist/telemetry.js");
    const status = await setFarmTelemetryEnabled(true);
    console.log("Anonymous Farm.js telemetry is enabled.");
    if (!status.active && status.reason)
      console.log(`It is inactive here because ${status.reason}.`);
  });

telemetryCommand
  .command("disable")
  .description("Opt out and delete the local anonymous installation ID")
  .action(async () => {
    const { setFarmTelemetryEnabled } = require("../dist/telemetry.js");
    const status = await setFarmTelemetryEnabled(false);
    console.log("Anonymous Farm.js telemetry is disabled and its local ID was deleted.");
    if (status.enabled) {
      console.log("An environment variable currently overrides the saved setting.");
    }
  });

// `farm <plugin> migrate` — any plugin that declares tables gets this command,
// so the name is only knowable once the app's config is loaded. Dispatch before
// commander parses, which lets every statically registered command win first.
async function dispatchSchemaMigrate() {
  const [name, operation, ...rest] = process.argv.slice(2);
  if (!name || operation !== "migrate" || name.startsWith("-")) return false;

  const registered = new Set(
    program.commands.flatMap((command) => [command.name(), ...command.aliases()]),
  );
  if (registered.has(name)) return false;

  const dynamic = new Command()
    .name(`farm ${name} migrate`)
    .description(`Create the database tables the ${name} schema needs`)
    .option("-r, --root <root>", "Root directory", process.cwd())
    .option("-c, --config <config>", "Path to farm config file")
    .option("-w, --write <file>", "Write the statements to a file instead of printing them")
    .option("--apply", "Execute the statements against the database")
    .option("--allow-destructive", "Also run migration steps that delete data")
    .action(async (options) => {
      const { askToConfirm, migrateSchema } = require("../dist/index.js");
      await migrateSchema(name, {
        root: options.root,
        configPath: options.config,
        write: options.write,
        apply: options.apply,
        allowDestructive: options.allowDestructive,
        confirm: process.stdin.isTTY && process.stdout.isTTY ? askToConfirm : undefined,
      });
    });

  try {
    await dynamic.parseAsync(rest, { from: "user" });
  } catch (error) {
    console.error(`Failed to migrate the ${name} schema:`, error?.message ?? error);
    process.exit(1);
  }
  return true;
}

dispatchSchemaMigrate()
  .then((handled) => (handled ? undefined : program.parseAsync()))
  .catch((error) => {
    if (error instanceof CommanderError && error.code === "DOCTOR_INVALID_ARGUMENTS") {
      print(
        JSON.stringify({ schemaVersion: 1, error: { code: error.code, message: error.message } }),
      );
      process.exitCode = error.exitCode;
      return;
    }
    console.error("Farm CLI failed:", error);
    process.exitCode = 1;
  });
