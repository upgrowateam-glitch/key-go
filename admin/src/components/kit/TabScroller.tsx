import React, { useEffect, useRef, useState } from 'react';
import { ScrollView, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type StyleProp, type ViewStyle } from 'react-native';

/**
 * A sideways-scrolling row of tabs that keeps the chosen tab in view (also when a page opens on a later tab) and
 * fades the edge where more tabs are hidden, so phone users can see the row slides.
 */
export function TabScroller({
  activeIndex,
  fadeColor,
  contentContainerStyle,
  children,
}: {
  activeIndex: number;
  /** The colour behind the row, for the edge fades. */
  fadeColor: string;
  contentContainerStyle?: StyleProp<ViewStyle>;
  children: React.ReactNode[];
}) {
  const ref = useRef<ScrollView>(null);
  const spots = useRef<Record<number, { x: number; width: number }>>({});
  const [box, setBox] = useState(0);
  const [content, setContent] = useState(0);
  const [x, setX] = useState(0);

  const reveal = (i: number, animated: boolean) => {
    const s = spots.current[i];
    if (!s || !box) return;
    // only scroll when the tab is (partly) hidden: bring it in with a little of its neighbour showing
    if (s.x < x + 8) ref.current?.scrollTo({ x: Math.max(0, s.x - 24), animated });
    else if (s.x + s.width > x + box - 8) ref.current?.scrollTo({ x: Math.min(content - box, s.x + s.width - box + 24), animated });
  };

  useEffect(() => {
    reveal(activeIndex, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run when the chosen tab or the sizes change
  }, [activeIndex, box, content]);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => setX(e.nativeEvent.contentOffset.x);
  const more = content - box > 2;
  const fade = (side: 'left' | 'right'): ViewStyle =>
    ({
      position: 'absolute',
      top: 0,
      bottom: 0,
      [side]: 0,
      width: 28,
      pointerEvents: 'none',
      backgroundImage: `linear-gradient(to ${side}, transparent, ${fadeColor})`,
    }) as unknown as ViewStyle;

  return (
    <View onLayout={(e: LayoutChangeEvent) => setBox(e.nativeEvent.layout.width)}>
      <ScrollView
        ref={ref}
        horizontal
        showsHorizontalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={32}
        onContentSizeChange={(w) => setContent(w)}
        contentContainerStyle={contentContainerStyle}>
        {children.map((child, i) => (
          <View key={i} onLayout={(e: LayoutChangeEvent) => (spots.current[i] = { x: e.nativeEvent.layout.x, width: e.nativeEvent.layout.width })}>
            {child}
          </View>
        ))}
      </ScrollView>
      {more && x > 2 ? <View style={fade('left')} /> : null}
      {more && x < content - box - 2 ? <View style={fade('right')} /> : null}
    </View>
  );
}
