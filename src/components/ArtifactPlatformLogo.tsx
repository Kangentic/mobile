import React from 'react';
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { LinkHorizontal } from 'lucide-react-native';
import { ARTIFACT_PLATFORM_MARKS } from '@/lib/artifactPlatformMarks';

export interface ArtifactPlatformLogoProps {
  /** The platform the link lives on (`TaskArtifactLink.platformId`, `TaskIssueLink.platformId`); null for any other site. */
  platformId: string | null;
  size: number;
  /** One color for the whole mark: the pill's or the row's own, as on the desktop. */
  color: string;
  /** The wrapper's testID; inside it the logo is `-mark` and the plain link icon `-link`. */
  testID?: string;
}

/**
 * The tool a link lives in, drawn as its own logo (task #184, decision A1): the
 * desktop's `ArtifactPlatformLogo` (`VendorMark.tsx`). The plain link icon for a
 * site Kangentic does not recognise, and for a platform with no mark, as on the
 * desktop: a mark is the vendor's own or it is not drawn.
 *
 * Static by design, no animated hooks: it sits on cards in the Agents feed and
 * the Board. The testIDs ride Views, because lucide forwards `testID` as the
 * web-only `data-testid`, which neither RNTL nor Maestro can select.
 */
export function ArtifactPlatformLogo({ platformId, size, color, testID }: ArtifactPlatformLogoProps): React.JSX.Element {
  // An own key only, as a second layer: an issue's platform id comes from the
  // desktop's tracker name, which `taskIssues`' closed set already narrows, but
  // this draws whatever id it is handed, and `constructor` would otherwise read
  // an inherited function as a mark.
  const mark =
    platformId !== null && Object.prototype.hasOwnProperty.call(ARTIFACT_PLATFORM_MARKS, platformId) ? ARTIFACT_PLATFORM_MARKS[platformId] : undefined;
  if (mark === undefined) {
    return (
      <View testID={testID === undefined ? undefined : `${testID}-link`}>
        <LinkHorizontal size={size} color={color} />
      </View>
    );
  }
  return (
    <View testID={testID === undefined ? undefined : `${testID}-mark`}>
      <Svg width={size} height={size} viewBox={mark.viewBox} fill={color} fillRule={mark.fillRule}>
        {mark.paths.map((path, index) => (
          <Path key={index} d={path.d} fill={color} fillRule={path.fillRule ?? mark.fillRule} clipRule={path.clipRule} />
        ))}
      </Svg>
    </View>
  );
}
