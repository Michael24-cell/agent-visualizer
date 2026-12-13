import { describe, expect, it } from 'vitest';
import { stagePanel } from './stage-panel';

describe('the panel that follows the work', () => {
  it('matches each stage', () => {
    expect(stagePanel('intake')).toBe('brief');
    expect(stagePanel('planning')).toBe('plan');
    expect(stagePanel('working')).toBe('map');
    expect(stagePanel('needs_you')).toBe('map');
    expect(stagePanel('reviewing')).toBe('review');
    expect(stagePanel('complete')).toBe('review');
    expect(stagePanel('partially_stopped')).toBe('review');
    expect(stagePanel('idle')).toBeUndefined();
  });
});
