# Orpheus Android wrapper

This folder adds an Android APK shell around the existing production web app. It does not alter the TypeScript application, API functions, styles, or data model.

- Web app: https://orpheus-live.pages.dev/
- Android package: com.placeholder2312.orpheus
- Minimum Android version: Android 7.0 (API 24)
- Audio input: asks for microphone access only when the site requests it.
- File input: allows the site to select audio files through Android's document picker.
- External websites open outside the app.
- The first launch needs an internet connection. Orpheus's existing PWA service worker can cache the app shell for later offline use.

The GitHub Actions workflow builds a signed-by-debug-key APK for testing and uploads it as the `orpheus-android-debug-apk` workflow artifact. It is not a Play Store release build. The APK can be installed directly after downloading it; Android may ask you to allow installation from the browser or file manager you use.
