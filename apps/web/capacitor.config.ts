/**
 * capacitor.config.ts — Native iOS & Android wrapper configuration for Contra.
 * Run `npm run build && npx cap sync` inside `apps/web` to prepare native projects.
 */
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.contra.wealth',
  appName: 'Contra',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  ios: {
    contentInset: 'automatic',
  },
  android: {
    allowMixedContent: false,
  },
};

export default config;
