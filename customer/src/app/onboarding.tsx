import React, { useState } from 'react';
import { Image, Text, View, type ImageSourcePropType } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '../components/kit';
import { KeyGoLogo } from '../components/ui/KeyGoLogo';
import { VideoBackground } from '../components/ui/VideoBackground';
import { ClockBackground } from '../components/ui/ClockBackground';
import { SigningBackground } from '../components/ui/SigningBackground';
import { completeOnboarding } from '../services/auth';
import { useContact } from '../hooks/useContact';
import { useThemeColors } from '../theme';

/** Each slide has its own illustrated background (assets/images/onboarding-1..3.jpg). */
const SLIDES: { title: string; body: string; image: ImageSourcePropType }[] = [
  {
    title: 'Find the right car',
    body: 'Search the KeyGo fleet by category, fuel and transmission, and see what is free for your dates.',
    image: require('../../assets/images/onboarding-1.jpg'),
  },
  {
    title: 'Book in minutes',
    body: 'Choose daily, weekly or monthly pricing and see the full price breakdown before you confirm.',
    image: require('../../assets/images/onboarding-2.jpg'),
  },
  {
    title: 'Sign and drive',
    body: 'Upload your documents once, sign your agreement on your phone and follow your rental from pickup to return.',
    image: require('../../assets/images/onboarding-3.jpg'),
  },
];

export default function OnboardingScreen() {
  const colors = useThemeColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [index, setIndex] = useState(0);
  const { contact } = useContact();
  const base = SLIDES[index];
  // "Pay online" only when KeyGo has switched online payment on
  const slide = index === 1 && contact?.onlinePayments ? { ...base, body: 'Choose daily, weekly or monthly pricing, see the full price breakdown and pay online.' } : base;
  const last = index === SLIDES.length - 1;

  const finish = (href: string) => {
    completeOnboarding();
    router.replace(href as any);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.nav }}>
      {/* The picture covers the whole screen, edge to edge; the padding is only on the content on top of it */}
      {index === 0 ? (
        // First slide: the car picture with a gentle driving animation
        <VideoBackground video={require('../../assets/videos/slide1-car.mp4')} still={slide.image} />
      ) : index === 1 ? (
        // Second slide: the calendar picture with a working clock
        <ClockBackground source={slide.image} />
      ) : index === 2 ? (
        // Third slide: a golden pen signs the agreement
        <SigningBackground source={slide.image} />
      ) : (
        <Image source={slide.image} resizeMode="cover" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, width: '100%', height: '100%' }} />
      )}
      <View style={{ flex: 1, paddingTop: insets.top + 16, paddingBottom: insets.bottom + 24, paddingHorizontal: 24 }}>
        <KeyGoLogo size={34} showText />
        {/* The picture fills the top; the words sit lower, on the calm dark part above the buttons */}
        <View style={{ flex: 1, justifyContent: 'flex-end', alignItems: 'center', paddingBottom: 28 }}>
          <Text style={{ color: colors.onNav, fontSize: 26, fontWeight: '800', letterSpacing: -0.6, textAlign: 'center' }}>{slide.title}</Text>
          <Text style={{ color: colors.navInactive, fontSize: 15, lineHeight: 22, textAlign: 'center', marginTop: 10, maxWidth: 340 }}>{slide.body}</Text>
          <View style={{ flexDirection: 'row', gap: 6, marginTop: 24 }}>
            {SLIDES.map((s, i) => (
              <View
                key={s.title}
                style={{ width: i === index ? 20 : 8, height: 8, borderRadius: 4, backgroundColor: i === index ? colors.navActive : colors.navLine }}
              />
            ))}
          </View>
        </View>
        {last ? (
          <View style={{ gap: 10 }}>
            <Button label="Create account" variant="highlight" size="lg" fullWidth onPress={() => finish('/register')} />
            <Button label="I already have an account" variant="outline" size="lg" fullWidth onPress={() => finish('/login')} />
          </View>
        ) : (
          <View style={{ gap: 10 }}>
            <Button label="Next" variant="highlight" size="lg" fullWidth onPress={() => setIndex(index + 1)} />
            <Button label="Skip" variant="outline" size="lg" fullWidth onPress={() => finish('/login')} />
          </View>
        )}
      </View>
    </View>
  );
}
