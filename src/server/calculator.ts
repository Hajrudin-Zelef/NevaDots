import { defineTool } from '@copilotkit/runtime/v2';
import { z } from 'zod';

export const CALCULATOR_MAX_LINES = 20;
export const CALCULATOR_MAX_LINE_CHARS = 500;
export const CALCULATOR_MAX_INPUT_CHARS = 4000;

export class CalculatorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CalculatorError';
  }
}

export interface CalculatorResultLine {
  name?: string;
  expression: string;
  value: number;
  display: string;
}

export interface CalculatorResult {
  results: CalculatorResultLine[];
}

function ensureFinite(value: number): number {
  if (!Number.isFinite(value)) {
    throw new CalculatorError('Résultat non fini.');
  }
  return value;
}

function cleanNumber(value: number): number {
  ensureFinite(value);
  if (Object.is(value, -0)) return 0;
  // 15 chiffres significatifs : efface le bruit flottant (0.1 + 0.2) sans
  // tronquer un montant au centime au-delà de 10 milliards (12 chiffres le
  // faisait : 12345678901.23 → 12345678901.2).
  const rounded = Number(value.toPrecision(15));
  return Object.is(rounded, -0) ? 0 : rounded;
}

interface FunctionDef {
  minArgs: number;
  maxArgs: number;
  apply: (...args: number[]) => number;
}

const FUNCTIONS: Readonly<Record<string, FunctionDef>> = {
  round: {
    minArgs: 1,
    maxArgs: 2,
    apply: (value, digits = 0) => {
      if (!Number.isInteger(digits) || digits < 0 || digits > 12) {
        throw new CalculatorError('round: chiffres attendus entre 0 et 12.');
      }
      const factor = 10 ** digits;
      return Math.round((value + Number.EPSILON) * factor) / factor;
    },
  },
  ceil: { minArgs: 1, maxArgs: 1, apply: (value) => Math.ceil(value) },
  floor: { minArgs: 1, maxArgs: 1, apply: (value) => Math.floor(value) },
  abs: { minArgs: 1, maxArgs: 1, apply: (value) => Math.abs(value) },
  min: {
    minArgs: 1,
    maxArgs: Number.POSITIVE_INFINITY,
    apply: (...values) => Math.min(...values),
  },
  max: {
    minArgs: 1,
    maxArgs: Number.POSITIVE_INFINITY,
    apply: (...values) => Math.max(...values),
  },
  sqrt: {
    minArgs: 1,
    maxArgs: 1,
    apply: (value) => {
      if (value < 0) throw new CalculatorError('sqrt: nombre négatif.');
      return Math.sqrt(value);
    },
  },
};

class Parser {
  private index = 0;

  constructor(
    private readonly input: string,
    private readonly variables: Map<string, number>,
  ) {}

  parse(): number {
    const value = this.parseAdditive();
    this.skipSpaces();
    if (this.index < this.input.length) {
      throw new CalculatorError(
        `Caractère inattendu « ${this.input[this.index]} ».`,
      );
    }
    return ensureFinite(value);
  }

  private skipSpaces(): void {
    while (this.index < this.input.length) {
      const char = this.input[this.index];
      if (!/\s/.test(char)) break;
      this.index += 1;
    }
  }

  private peek(): string | undefined {
    this.skipSpaces();
    return this.input[this.index];
  }

  private consume(): string {
    this.skipSpaces();
    const char = this.input[this.index];
    if (char === undefined) throw new CalculatorError('Expression incomplète.');
    this.index += 1;
    return char;
  }

  private expect(char: string): void {
    this.skipSpaces();
    if (this.input[this.index] !== char) {
      throw new CalculatorError(`Attendu « ${char} ».`);
    }
    this.index += 1;
  }

  private parseAdditive(): number {
    let value = this.parseMultiplicative();
    for (;;) {
      const op = this.peek();
      if (op !== '+' && op !== '-') return value;
      this.index += 1;
      const right = this.parseMultiplicative();
      value = ensureFinite(op === '+' ? value + right : value - right);
    }
  }

  private parseMultiplicative(): number {
    let value = this.parseUnary();
    for (;;) {
      const op = this.peek();
      if (op !== '*' && op !== '/') return value;
      this.index += 1;
      const right = this.parseUnary();
      if (op === '/') {
        if (right === 0) throw new CalculatorError('Division par zéro.');
        value = ensureFinite(value / right);
      } else {
        value = ensureFinite(value * right);
      }
    }
  }

  private parseUnary(): number {
    const op = this.peek();
    if (op === '+' || op === '-') {
      this.index += 1;
      const value = this.parseUnary();
      return ensureFinite(op === '-' ? -value : value);
    }
    return this.parsePower();
  }

  private parsePower(): number {
    const base = this.parsePostfix();
    if (this.peek() !== '^') return base;
    this.index += 1;
    const exponent = this.parseUnary();
    return ensureFinite(base ** exponent);
  }

  private parsePostfix(): number {
    let value = this.parsePrimary();
    while (this.peek() === '%') {
      this.index += 1;
      value = ensureFinite(value / 100);
    }
    return value;
  }

  private parsePrimary(): number {
    const char = this.peek();
    if (char === undefined) throw new CalculatorError('Expression incomplète.');
    if (char === '(') {
      this.index += 1;
      const value = this.parseAdditive();
      this.expect(')');
      return value;
    }
    if (char === ')' || char === ',' || char === ';') {
      throw new CalculatorError(`Caractère inattendu « ${char} ».`);
    }
    if (/[0-9.]/.test(char)) return this.parseNumber();
    if (/[A-Za-z_]/.test(char)) return this.parseIdentifier();
    throw new CalculatorError(`Caractère inattendu « ${char} ».`);
  }

  private parseNumber(): number {
    const match = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(
      this.input.slice(this.index),
    );
    if (!match) throw new CalculatorError('Nombre invalide.');
    this.index += match[0].length;
    return ensureFinite(Number(match[0]));
  }

  private parseIdentifier(): number {
    const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(this.input.slice(this.index));
    if (!match) throw new CalculatorError('Identifiant invalide.');
    const name = match[0];
    this.index += name.length;
    if (this.peek() === '(') {
      this.index += 1;
      const args: number[] = [];
      if (this.peek() !== ')') {
        for (;;) {
          args.push(this.parseAdditive());
          if (this.peek() === ',') {
            this.index += 1;
            continue;
          }
          break;
        }
      }
      this.expect(')');
      const def = Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name] : undefined;
      if (!def) throw new CalculatorError(`Fonction inconnue « ${name} ».`);
      if (args.length < def.minArgs || args.length > def.maxArgs) {
        throw new CalculatorError(`Arguments invalides pour « ${name} ».`);
      }
      return ensureFinite(def.apply(...args));
    }
    const value = this.variables.get(name);
    if (value === undefined) {
      throw new CalculatorError(`Variable inconnue « ${name} ».`);
    }
    return value;
  }
}

interface ParsedLine {
  raw: string;
  name?: string;
  expression: string;
}

function parseLines(input: string): ParsedLine[] {
  if (typeof input !== 'string' || !input.trim()) {
    throw new CalculatorError('Expression vide.');
  }
  if (input.length > CALCULATOR_MAX_INPUT_CHARS) {
    throw new CalculatorError(
      `Expression trop longue (max ${CALCULATOR_MAX_INPUT_CHARS} caractères).`,
    );
  }
  const rawLines = input
    .split(/[\n;]+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!rawLines.length) throw new CalculatorError('Expression vide.');
  if (rawLines.length > CALCULATOR_MAX_LINES) {
    throw new CalculatorError(
      `Trop de lignes (max ${CALCULATOR_MAX_LINES} lignes).`,
    );
  }
  return rawLines.map((raw) => {
    if (raw.length > CALCULATOR_MAX_LINE_CHARS) {
      throw new CalculatorError(
        `Ligne trop longue (max ${CALCULATOR_MAX_LINE_CHARS} caractères).`,
      );
    }
    const assignment = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)([\s\S]+)$/.exec(raw);
    if (assignment) {
      return {
        raw,
        name: assignment[1],
        expression: assignment[2].trim(),
      };
    }
    return { raw, expression: raw };
  });
}

/** Évalue une ou plusieurs lignes arithmétiques sans `eval` ni code. */
export function evaluateCalculator(input: string): CalculatorResult {
  const variables = new Map<string, number>();
  const results: CalculatorResultLine[] = [];
  for (const [index, line] of parseLines(input).entries()) {
    let value: number;
    try {
      value = new Parser(line.expression, variables).parse();
    } catch (error) {
      // Le modèle corrige mieux quand il sait quelle ligne a échoué.
      if (error instanceof CalculatorError)
        throw new CalculatorError(`Ligne ${index + 1} : ${error.message}`);
      throw error;
    }
    if (line.name) variables.set(line.name, value);
    const cleaned = cleanNumber(value);
    results.push({
      ...(line.name ? { name: line.name } : {}),
      expression: line.raw,
      value: cleaned,
      display: String(cleaned),
    });
  }
  return { results };
}

/** Outil de calcul exact pour l'agent (noyau, sans groupe paresseux). */
export function calculateTool() {
  return defineTool({
    name: 'calculate',
    description:
      'Exact arithmetic calculator. Use it for every derived number (sums, differences, products, percentages, thresholds, per-day/month/year conversions, table cells and totals); never compute mentally and never write a script or shell/Python snippet for arithmetic. Supports one or more lines separated by newlines or semicolons, variable assignments (e.g. code_in = 50 * 30), + - * / ^, parentheses, postfix % (35% = 0.35), and functions round(x[,digits]), ceil, floor, abs, min, max, sqrt. Use decimal points. Returns each line name, expression, exact value and display string.',
    parameters: z.object({
      expression: z
        .string()
        .trim()
        .min(1)
        .max(CALCULATOR_MAX_INPUT_CHARS)
        .describe(
          'Arithmetic to compute, max 20 lines separated by newlines or semicolons. Name each term (e.g. code_in = 50 * 30). Never put code.',
        ),
    }),
    execute: async ({ expression }) => evaluateCalculator(expression),
  });
}
