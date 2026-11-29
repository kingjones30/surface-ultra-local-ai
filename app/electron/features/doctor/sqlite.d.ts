// node:sqlite ships with Node and is not in the TypeScript DOM/Node typings this app uses.
declare module 'node:sqlite' {
  export class DatabaseSync {
    constructor(path: string, options?: { readOnly?: boolean; timeout?: number });
    prepare(source: string): { all(...params: unknown[]): unknown[] };
    close(): void;
  }
}
