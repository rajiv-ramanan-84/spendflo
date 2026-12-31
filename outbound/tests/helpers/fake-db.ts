/**
 * Just enough of the Supabase query builder to run the real service code over plain arrays.
 * Filters: eq neq in is not gt gte lt lte or. Terminals: await, single, maybeSingle. Writes: insert, update.
 */
export type Row = Record<string, unknown>;
/** Column defaults the real database applies on insert. */
export const DEFAULTS: Record<string, Row> = { agent_actions: { status: "proposed" }, slack_posts: { user_id: null, dedupe_key: "" } };
/** Unique keys the real database enforces. A second insert with the same key fails with 23505, as Postgres does. */
export const UNIQUES: Record<string, string[]> = { slack_posts: ["post_type", "for_date", "user_id", "dedupe_key"] };
type Result = { data: Row[] | Row | null; error: { message: string; code?: string } | null; count?: number };

export function fakeDb(t: Record<string, Row[]>, defaults: Record<string, Row> = DEFAULTS) {
  let seq = 0;
  class Q implements PromiseLike<Result> {
    private op: "select" | "update" | "insert" | "delete" = "select";
    private patch: Row = {};
    private tests: Array<(r: Row) => boolean> = [];
    private returning = false;
    private max = Infinity;
    private sort: string | null = null;
    private one: "single" | "maybe" | null = null;
    private from = 0;
    private to = Infinity;
    constructor(private name: string) {}
    select() { if (this.op !== "select") this.returning = true; return this; }
    private extra: Row[] = [];
    insert(p: Row | Row[]) { this.op = "insert"; const list = Array.isArray(p) ? p : [p]; this.patch = list[0]; this.extra = list.slice(1); return this; }
    delete() { this.op = "delete"; return this; }
    update(p: Row) { this.op = "update"; this.patch = p; return this; }
    eq(c: string, v: unknown) { this.tests.push((r) => r[c] === v); return this; }
    neq(c: string, v: unknown) { this.tests.push((r) => r[c] !== v); return this; }
    in(c: string, a: unknown[]) { this.tests.push((r) => a.includes(r[c])); return this; }
    is(c: string, v: null) { this.tests.push((r) => (r[c] ?? null) === v); return this; }
    not(c: string, op: string, v: unknown) {
      if (op === "in") { const set = String(v).replace(/[()]/g, "").split(","); this.tests.push((r) => !set.includes(String(r[c]))); }
      else if (op === "is") this.tests.push((r) => (r[c] ?? null) !== v);
      else if (op === "eq") this.tests.push((r) => r[c] !== v);
      return this;
    }
    ilike(c: string, pat: string) { const needle = pat.replace(/%/g, "").toLowerCase(); this.tests.push((r) => String(r[c] ?? "").toLowerCase().includes(needle)); return this; }
    gt(c: string, v: string) { this.tests.push((r) => r[c] != null && String(r[c]) > v); return this; }
    gte(c: string, v: string) { this.tests.push((r) => r[c] != null && String(r[c]) >= v); return this; }
    lt(c: string, v: string) { this.tests.push((r) => r[c] != null && String(r[c]) < v); return this; }
    lte(c: string, v: string) { this.tests.push((r) => r[c] != null && String(r[c]) <= v); return this; }
    or(expr: string) {
      const parts = expr.split(",").map((p) => p.split("."));
      this.tests.push((r) => parts.some(([c, op, v]) => (op === "is" ? (r[c] ?? null) === null : String(r[c]) === v)));
      return this;
    }
    private desc = false;
    order(c: string, o?: { ascending?: boolean }) { this.sort = c; this.desc = o?.ascending === false; return this; }
    limit(n: number) { this.max = n; return this; }
    range(a: number, b: number) { this.from = a; this.to = b; return this; }
    single() { this.one = "single"; return this; }
    maybeSingle() { this.one = "maybe"; return this; }
    private run(): Result {
      const table = (t[this.name] ??= []);
      if (this.op === "insert") {
        const row: Row = { id: `${this.name}-${++seq}`, ...(defaults[this.name] ?? {}), ...this.patch };
        const keys = UNIQUES[this.name];
        if (keys && table.some((r) => keys.every((k) => (r[k] ?? null) === (row[k] ?? null)))) return { data: null, error: { message: "duplicate key value", code: "23505" } };
        table.push(row);
        for (const e of this.extra) table.push({ id: `${this.name}-${++seq}`, ...(defaults[this.name] ?? {}), ...e });
        return { data: this.returning ? (this.one ? { ...row } : [{ ...row }]) : null, error: null };
      }
      let hit = table.filter((r) => this.tests.every((f) => f(r)));
      if (this.sort) {
        const key = this.sort;
        const cmp = (a: Row, b: Row) => (typeof a[key] === "number" && typeof b[key] === "number" ? (a[key] as number) - (b[key] as number) : String(a[key]).localeCompare(String(b[key])));
        hit = [...hit].sort((a, b) => (this.desc ? -cmp(a, b) : cmp(a, b)));
      }
      hit = hit.slice(this.from, Math.min(this.to + 1, this.from + this.max));
      if (this.op === "delete") { for (const r of hit) table.splice(table.indexOf(r), 1); return { data: null, error: null }; }
      if (this.op === "update") for (const r of hit) Object.assign(r, this.patch);
      const out = this.op === "update" && !this.returning ? null : hit.map((r) => ({ ...r }));
      if (this.one === "single" && !out?.length) return { data: null, error: { message: "no rows" } };
      return { data: this.one ? (out?.[0] ?? null) : out, error: null, count: out?.length ?? 0 };
    }
    then<A, B>(f?: ((v: Result) => A | PromiseLike<A>) | null, r?: ((e: unknown) => B | PromiseLike<B>) | null) {
      return Promise.resolve(this.run()).then(f, r);
    }
  }
  return { from: (n: string) => new Q(n) } as never;
}
