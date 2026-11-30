// 测试专用类型声明：真实 better-sqlite3 adapter（D-014，dev 测试用途）。
// 构造结果同时满足 State 的 SqliteDatabase，可直接注入 A9PersistenceManager；口径与 src/state/tests 的同名声明一致。
declare module 'better-sqlite3' {
  interface DatabaseConstructor {
    new (databasePath: string, options?: { readonly?: boolean; [key: string]: unknown }): import('../../../state/dist').SqliteDatabase & {
      close(): void;
      exec(sql: string): unknown;
      prepare(sql: string): {
        run(...params: unknown[]): { changes: number | bigint };
        get(...params: unknown[]): unknown;
        all(...params: unknown[]): unknown[];
      };
    };
  }
  const Database: DatabaseConstructor;
  export default Database;
}
