const { isDate, isUuid, isId } = require('../src/utils/validation');

describe('validadores compartidos', () => {
  test.each([
    ['2024-02-29', true],
    ['2023-02-29', false],
    ['2024-2-09', false],
    [new Date('2024-02-29T00:00:00Z'), false],
  ])('valida fechas %p', (value, expected) => {
    expect(isDate(value)).toBe(expected);
  });

  test.each([
    ['550e8400-e29b-41d4-a716-446655440000', true],
    ['550e8400-e29b-01d4-a716-446655440000', false],
    [null, false],
  ])('valida UUID %p', (value, expected) => {
    expect(isUuid(value)).toBe(expected);
  });

  test.each([
    ['1', true],
    [1, true],
    ['0', false],
    ['-1', false],
    ['1.5', false],
    [null, false],
  ])('valida IDs positivos %p', (value, expected) => {
    expect(isId(value)).toBe(expected);
  });
});
