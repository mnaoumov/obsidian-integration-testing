import {
  describe,
  expect,
  it
} from 'vitest';

import { checkIsPopoutTargetUrl } from './popout-target.ts';

describe('checkIsPopoutTargetUrl', () => {
  it.each([
    ['about:blank', true],
    ['about:blank#some-id', true],
    ['app://obsidian.md/index.html', false],
    ['app://obsidian.md/starter.html', false],
    ['app://obsidian.md/help.html', false],
    ['about:blank2', false],
    ['', false]
  ])('should answer for %j with %j', (url, isPopout) => {
    expect(checkIsPopoutTargetUrl(url)).toBe(isPopout);
  });
});
