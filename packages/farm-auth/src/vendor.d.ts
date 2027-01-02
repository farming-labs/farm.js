declare module "pg" {
  export class Pool {
    constructor(options?: { connectionString?: string });
    on(event: "error", listener: (error: Error) => void): this;
  }
}

declare module "node:sqlite" {
  export class DatabaseSync {
    constructor(path: string);
  }
}
