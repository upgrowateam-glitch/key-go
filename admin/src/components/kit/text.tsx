import React from 'react';
import { Text, type TextProps } from 'react-native';
import { useThemeColors } from '../../theme';

/**
 * Text in the theme's body colour. A plain react-native `Text` with no colour is drawn black,
 * which disappears in dark mode; use this where a screen writes text without its own style colour.
 * A colour in `style` still wins.
 */
export function ThemedText({ style, ...rest }: TextProps) {
  const colors = useThemeColors();
  return <Text {...rest} style={[{ color: colors.txt }, style]} />;
}
