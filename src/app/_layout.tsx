import { FamiljenGrotesk_400Regular } from '@expo-google-fonts/familjen-grotesk/400Regular';
import { FamiljenGrotesk_400Regular_Italic } from '@expo-google-fonts/familjen-grotesk/400Regular_Italic';
import { FamiljenGrotesk_600SemiBold } from '@expo-google-fonts/familjen-grotesk/600SemiBold';
import { FamiljenGrotesk_600SemiBold_Italic } from '@expo-google-fonts/familjen-grotesk/600SemiBold_Italic';
import { FamiljenGrotesk_700Bold } from '@expo-google-fonts/familjen-grotesk/700Bold';
import { useFonts } from '@expo-google-fonts/familjen-grotesk/useFonts';
import { Truculenta_800ExtraBold } from '@expo-google-fonts/truculenta/800ExtraBold';
import { reloadAppAsync } from 'expo';
import { useLocales } from 'expo-localization';
import { type ErrorBoundaryProps, router, Stack } from 'expo-router';
import { HeaderBackButton } from 'expo-router/react-navigation';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { maybeCompleteAuthSession } from 'expo-web-browser';
import { useEffect, useState } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { signedInAs } from '../api/session';
import { NewerData } from '../db/db';
import { openAppDb } from '../db/open';
import { createStore, type Store } from '../db/store';
import { start } from '../platform/start';
import { sendUnderWay } from '../sync/sync';
import { pick, text, textLanguage } from '../text';
import { AppProvider } from '../ui/app-state';
import { Failed, ScreenFailed } from '../ui/Failed';
import { ArrowLeft, X } from '../ui/icons';
import { IconButton } from '../ui/primitives';
import { font, TOUCH, useTheme } from '../ui/theme';

maybeCompleteAuthSession();
start();
void SplashScreen.preventAutoHideAsync();

/** Opening any address directly still gives a way back to Home. */
export const unstable_settings = { initialRouteName: 'index', screenErrorBoundary: ScreenFailed };

/** The phone's own code can fail to answer, and then nothing else would ever replace the opening screen. */
const START_MS = 20_000;
let waitingFor = 'the database';

let opening: Promise<Store> | undefined;
/** Once per run. Android can rebuild the screens at any time, and a send under way must not be recovered then. */
const openStore = () => (opening ??= (async () => {
  const store = createStore(await openAppDb());
  waitingFor = 'unfinished sends';
  // A name caught mid-send by a crash belongs to the person again until the next send.
  // With no space to save that, the app still opens. Sending recovers it too.
  await store.recover().catch(() => {});
  return store;
})());

type Boot = { store: Store; login: string | null } | { error: Error } | null;

/** An iPhone draws no back button on a sheet, and swiping it down is not open to everyone. */
const sheet = (title: string) => ({
  title,
  presentation: 'modal' as const,
  ...(Platform.OS === 'ios' && {
    headerLeft: () => <IconButton icon={X} label={text.close} testID="close" onPress={() => router.back()} />,
  }),
});

/** Stands in for the whole app, when what surrounds the screens threw. */
export function ErrorBoundary({ error }: ErrorBoundaryProps) {
  return (
    <Failed title={text.start.stopped} error={error} retry={() => void reloadAppAsync()}>
      {text.start.nothingDeleted}
    </Failed>
  );
}

export default function Layout() {
  const theme = useTheme();
  const [boot, setBoot] = useState<Boot>(null);
  const [late, setLate] = useState<Error | null>(null);
  const [fontsLoaded, fontError] = useFonts({
    FamiljenGrotesk_400Regular, FamiljenGrotesk_400Regular_Italic, FamiljenGrotesk_600SemiBold,
    FamiljenGrotesk_600SemiBold_Italic, FamiljenGrotesk_700Bold, Truculenta_800ExtraBold,
  });

  useEffect(() => {
    (async () => {
      const store = await openStore();
      waitingFor = 'the sign-in';
      setBoot({ store, login: await signedInAs() });
      waitingFor = 'the fonts';
    })().catch((e: unknown) => setBoot({ error: e instanceof Error ? e : new Error(String(e)) }));
  }, []);

  // iOS ends the app when its language changes, Android only tells it. It also tells of every turn of the phone.
  const moved = pick(useLocales().map((l) => l.languageTag)) !== textLanguage;
  useEffect(() => {
    if (!moved) return;
    // On Android a request outlives the restart, and a name could then be sent twice.
    const again = () => void reloadAppAsync();
    void Promise.resolve(sendUnderWay()).then(again, again);
  }, [moved]);

  const ready = boot !== null && (fontsLoaded || fontError !== null || late !== null);
  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => {
      const error = new Error(`The start is still waiting for ${waitingFor}`);
      console.error(error.message);
      setLate(error);
    }, START_MS);
    return () => clearTimeout(timer);
  }, [ready]);
  useEffect(() => {
    if (ready || late) void SplashScreen.hideAsync();
  }, [ready, late]);
  if (!ready)
    return late && (
      <Failed title={text.start.slow} error={late} retry={() => void reloadAppAsync()}>
        {text.start.slowText}
      </Failed>
    );

  if ('error' in boot)
    return (
      <Failed title={text.start.dataNotOpened} error={boot.error} retry={() => void reloadAppAsync()}>
        {boot.error instanceof NewerData ? text.start.newerData : boot.error.message}
      </Failed>
    );

  return (
    <GestureHandlerRootView style={styles.fill}>
      <AppProvider store={boot.store} initialLogin={boot.login}>
        <StatusBar style="auto" />
        <Stack
          screenOptions={{
            headerStyle: { backgroundColor: theme.page },
            headerTintColor: theme.ink,
            headerTitleStyle: { fontFamily: font.display, fontSize: 24 },
            headerShadowVisible: false,
            statusBarStyle: theme.dark ? 'light' : 'dark',
            contentStyle: { backgroundColor: theme.page },
            // Safari keeps the browser version's own arrow in its first colour when the page changes.
            ...(Platform.OS === 'web' && {
              headerLeft: ({ canGoBack, ...button }) => (
                <HeaderBackButton {...button} accessibilityLabel={text.back(button.label)} style={styles.back} onPress={canGoBack ? router.back : () => router.replace('/')} backImage={({ tintColor }) => <ArrowLeft color={tintColor} size={24} />} />
              ),
            }),
          }}
        >
          <Stack.Screen name="index" options={{ title: 'Namely Wild', headerShown: false }} />
          <Stack.Screen name="round" options={{ title: text.titles.round, headerShown: false }} />
          <Stack.Screen name="new" options={{ title: '' }} />
          <Stack.Screen name="pack/[id]" options={{ title: '' }} />
          <Stack.Screen name="name/[uuid]" options={sheet(text.titles.name)} />
          <Stack.Screen name="photos/[uuid]" options={sheet(text.titles.photos)} />
          <Stack.Screen name="compare/[uuid]" options={sheet(text.titles.compare)} />
          <Stack.Screen name="report/[uuid]" options={sheet(text.titles.report)} />
          <Stack.Screen name="review/[uuid]" options={{ title: text.yourName }} />
          <Stack.Screen name="outbox" options={{ title: text.yourNames }} />
          <Stack.Screen name="settings" options={{ title: text.settings }} />
        </Stack>
      </AppProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  back: { width: TOUCH, height: TOUCH, marginVertical: 0, marginHorizontal: 2, alignItems: 'center', justifyContent: 'center' },
});
