import { describe, expect, it } from 'vitest';
import { evaluateCalculator } from '../src/server/calculator.js';

// Fichier séparé : n'importe pas DotAgent (module natif re2 inutile ici).
describe('calculator — précision et erreurs localisées', () => {
  it('garde les centimes au-delà de 10 milliards et efface le bruit flottant', () => {
    expect(evaluateCalculator('12345678901.23 + 0').results[0].value).toBe(
      12345678901.23,
    );
    expect(evaluateCalculator('0.1 + 0.2').results[0].value).toBe(0.3);
    expect(evaluateCalculator('1.1 * 3').results[0].value).toBe(3.3);
  });

  it('indique la ligne fautive dans le message d’erreur', () => {
    expect(() => evaluateCalculator('a = 2\nb = a +\nc = 3')).toThrow(
      /^Ligne 2 : /,
    );
    expect(() => evaluateCalculator('x = 1; y = z * 2')).toThrow(
      /Ligne 2 : Variable inconnue « z »/,
    );
  });

  it('refuse les exposants qui débordent et reste sans eval', () => {
    expect(() => evaluateCalculator('10 ^ 400')).toThrow(/non fini/);
    expect(() => evaluateCalculator('constructor')).toThrow(
      /Variable inconnue/,
    );
    expect(() => evaluateCalculator('process.exit(1)')).toThrow();
  });
});
