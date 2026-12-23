import { expect, test } from 'vitest';
import { snowOutline } from '../../src/renderer/christmas/snowOutline';

test.each([0, 12, 28, 40, 56, 90])('snow outline is finite at every width, radius %i', (radius) => {
  for (let width = 200; width <= 2600; width++) {
    const { body, crest } = snowOutline(width, radius, 3, 14);
    expect(/NaN|Infinity|undefined/.test(body + crest), `width ${width}`).toBe(false);
  }
});

test('the same seed gives the same snow', () => {
  expect(snowOutline(1124, 56, 3, 14)).toEqual(snowOutline(1124, 56, 3, 14));
  expect(snowOutline(1124, 56, 4, 14)).not.toEqual(snowOutline(1124, 56, 3, 14));
});
