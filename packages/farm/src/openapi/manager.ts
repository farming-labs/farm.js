import {
  OpenAPIGenerator,
  type OpenAPIGeneratorContext,
  type OpenAPIRouteInput,
  type OpenAPISpec,
} from "./generator";
import { APITypeGenerator } from "../type-generator";
import type { OpenAPIConfig } from "../config";
import { SCALAR_API_REFERENCE_SCRIPT } from "./scalar-assets";

function escapeHTML(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderOpenAPIReferenceHTML(spec: OpenAPISpec, config: OpenAPIConfig): string {
  const { prefix, encodedSpec, suffix } = renderOpenAPIReferenceParts(spec, config);
  return prefix + encodedSpec + suffix;
}

export function renderOpenAPIReferenceParts(spec: OpenAPISpec, config: OpenAPIConfig) {
  return {
    prefix: `
<!DOCTYPE html>
<html>
  <head>
    <title>${escapeHTML(config.title || "API Documentation")}</title>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="icon" href="data:," />
  </head>
  <body>
    <script
      id="api-reference"
      data-url="data:application/json;base64,`,
    encodedSpec: Buffer.from(JSON.stringify(spec)).toString("base64"),
    suffix: `"
    ></script>
    <script
      src="${SCALAR_API_REFERENCE_SCRIPT.url}"
      integrity="${SCALAR_API_REFERENCE_SCRIPT.integrity}"
      crossorigin="anonymous"
    ></script>
  </body>
</html>
    `,
  };
}

export interface OpenAPIManagerContext extends OpenAPIGeneratorContext {
  /**
   * The mounted API routes, with their loaded endpoints. Farm passes its route
   * table so the document describes what is served, plugin routes included,
   * without importing route files a second time. Without it, route files are
   * scanned and imported.
   */
  routes?: () => Iterable<OpenAPIRouteInput>;
}

export class OpenAPIManager {
  private generator: OpenAPIGenerator;
  private apiTypeGenerator: APITypeGenerator;
  private config: OpenAPIConfig;
  private appDir: string;
  private mountedRoutes?: () => Iterable<OpenAPIRouteInput>;
  private specCache: any = null;

  constructor(
    appDir: string | readonly string[],
    config: OpenAPIConfig,
    context: OpenAPIManagerContext = {},
  ) {
    const appDirs = Array.isArray(appDir) ? [...appDir] : [appDir as string];
    this.appDir = appDirs[appDirs.length - 1];
    this.config = config;
    this.mountedRoutes = context.routes;
    this.generator = new OpenAPIGenerator(this.appDir, config, context);
    this.apiTypeGenerator = new APITypeGenerator(appDirs);
  }

  private getRoutes(): OpenAPIRouteInput[] {
    if (!this.mountedRoutes) return this.apiTypeGenerator.scanAPIRoutes();
    return [...this.mountedRoutes()].sort(
      (left, right) =>
        left.path.localeCompare(right.path) ||
        (left.filePath ?? "").localeCompare(right.filePath ?? ""),
    );
  }

  /**
   * Generate OpenAPI spec from API routes
   */
  async generateSpec(): Promise<any> {
    try {
      const routes = this.getRoutes();

      // Generate OpenAPI spec (now async)
      const spec = await this.generator.generateSpec(routes);

      // Cache the spec
      this.specCache = spec;

      return spec;
    } catch (error) {
      console.error("Failed to generate OpenAPI spec:", error);
      return null;
    }
  }

  /**
   * Get cached spec or generate new one
   */
  async getSpec(requestOrigin?: string): Promise<any> {
    const spec = this.specCache ?? (await this.generateSpec());
    if (!requestOrigin || !spec) return spec;

    return {
      ...spec,
      servers: this.generator.resolveServers(requestOrigin),
    };
  }

  /**
   * Generate and save OpenAPI spec file
   */
  async generateSpecFile(): Promise<void> {
    try {
      const routes = this.getRoutes();
      const outputPath = `${this.appDir}/lib/openapi.spec.json`;

      await this.generator.generateSpecFile(routes, outputPath);
      console.log("✅ OpenAPI spec generated at:", outputPath);
    } catch (error) {
      console.error("Failed to generate OpenAPI spec file:", error);
    }
  }

  /**
   * Invalidate cache and regenerate spec
   */
  async invalidateCache(): Promise<void> {
    this.specCache = null;
    await this.generateSpec();
  }

  /**
   * Get the docs route handler
   */
  getDocsRouteHandler(requestOrigin?: string) {
    return async (req: any, res: any) => {
      try {
        const method = String(req.method || "GET").toUpperCase();
        if (method !== "GET" && method !== "HEAD") {
          res.statusCode = 405;
          res.setHeader("Allow", "GET, HEAD");
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end("Method Not Allowed");
          return;
        }

        const spec = await this.getSpec(requestOrigin);

        if (!spec) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "text/html");
          res.end(`
            <html>
              <body>
                <h1>Error</h1>
                <p>Failed to generate OpenAPI specification</p>
              </body>
            </html>
          `);
          return;
        }

        // Set headers for HTML response
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
        res.setHeader("X-Content-Type-Options", "nosniff");

        // Generate HTML with Scalar
        res.end(method === "HEAD" ? undefined : renderOpenAPIReferenceHTML(spec, this.config));
      } catch (error) {
        console.error("Error serving docs route:", error);
        res.statusCode = 500;
        res.setHeader("Content-Type", "text/html");
        res.end(`
          <html>
            <body>
              <h1>Error</h1>
              <p>Failed to load API documentation</p>
            </body>
          </html>
        `);
      }
    };
  }
}
