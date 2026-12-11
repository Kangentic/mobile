import React from 'react';
import { activityMarks } from '@/brand/activityMarks.generated';
import { renderMarkSvg } from './activityMarkRendering';
import { useTheme } from './theme/ThemeProvider';

const MARK_NAME = 'agent-paused';

export interface PausedMarkProps {
  size?: number;
  testID?: string;
}

/**
 * The branding mark for a paused session (`agent-paused`): the gray ring with
 * two bars the desktop draws in a paused card's footer and beside a project's
 * paused count. Still, and always the faint text color, because a pause waits
 * on nobody. A workflow's Paused chip keeps lucide's pause circle, as the
 * desktop's does.
 */
export function PausedMark({ size = 16, testID }: PausedMarkProps): React.JSX.Element {
  const theme = useTheme();
  return renderMarkSvg({
    mark: activityMarks[MARK_NAME],
    markName: MARK_NAME,
    size,
    color: theme.colors.textMuted,
    testID,
    spinning: false,
    marching: false,
  });
}
