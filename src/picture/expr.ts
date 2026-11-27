// Small arithmetic expressions for pictures: "x^2", "(n+1)/(2*n)". Parsed here, never eval'ed.

export type Vars = Record<string, number>;
export type Expr = (vars: Vars) => number;

const FUNCTIONS: Record<string, (x: number) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, exp: Math.exp, log: Math.log,
  sqrt: Math.sqrt, abs: Math.abs, floor: Math.floor,
};
const CONSTANTS: Vars = { pi: Math.PI, e: Math.E };

/** Turn text into a function of the variables. Throws on bad syntax and on names not in `known`. */
export function compile(source: string | number, known: string[] = []): Expr {
  if (typeof source === 'number') return () => source;
  const tokens = source.match(/\d+(\.\d+)?|\.\d+|[A-Za-z_]\w*|\S/g) ?? [];
  let at = 0;
  const fail = (why: string): never => { throw new Error(`"${source}": ${why}`); };
  const take = (wanted: string) => { if (tokens[at++] !== wanted) fail(`expected "${wanted}"`); };

  const sum = (): Expr => {
    let a = product();
    while (tokens[at] === '+' || tokens[at] === '-') {
      const op = tokens[at++], l = a, r = product();
      a = op === '+' ? (v) => l(v) + r(v) : (v) => l(v) - r(v);
    }
    return a;
  };
  const product = (): Expr => {
    let a = signed();
    while (tokens[at] === '*' || tokens[at] === '/') {
      const op = tokens[at++], l = a, r = signed();
      a = op === '*' ? (v) => l(v) * r(v) : (v) => l(v) / r(v);
    }
    return a;
  };
  const signed = (): Expr => {
    if (tokens[at] !== '-') return power();
    at++;
    const a = signed();
    return (v) => -a(v);
  };
  const power = (): Expr => {
    const base = atom();
    if (tokens[at] !== '^') return base;
    at++;
    const exponent = signed();
    return (v) => base(v) ** exponent(v);
  };
  const atom = (): Expr => {
    const token = tokens[at++] ?? fail('it ends too early');
    if (token === '(') { const a = sum(); take(')'); return a; }
    if (/^[\d.]/.test(token)) { const n = Number(token); return () => n; }
    if (!/^[A-Za-z_]/.test(token)) return fail(`unexpected "${token}"`);
    if (Object.hasOwn(FUNCTIONS, token)) {
      take('(');
      const a = sum();
      take(')');
      return (v) => FUNCTIONS[token](a(v));
    }
    if (known.includes(token)) return (v) => v[token];
    if (Object.hasOwn(CONSTANTS, token)) return () => CONSTANTS[token];
    return fail(`unknown name "${token}" (write products with "*")`);
  };

  const whole = sum();
  if (at < tokens.length) fail(`unexpected "${tokens[at]}"`);
  return whole;
}
