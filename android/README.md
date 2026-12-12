# Aplikacja Android

Projekt Gradle pakuje główny `index.html` i `data/ztm-vehicle-database.json` jako aplikację WebView. Lokalna baza ZTM jest dołączona do APK i działa bez sieci; mapa oraz bieżące dane pojazdów wymagają połączenia internetowego.

Wymagane są JDK 17, Android SDK Platform 35 i Build-Tools 35.0.0. Minimalna wersja Androida to 6.0 (API 23). Identyfikator aplikacji to `com.oskarflis.gdansktransit`; wersja release jest ustawiona w `app/build.gradle`.

Z katalogu `android` uruchom:

```powershell
.\gradlew.bat :app:assembleDebug
.\gradlew.bat :app:assembleRelease
```

Wariant release jest podpisywany kluczem skonfigurowanym w lokalnym `signing.properties`, utworzonym na podstawie `signing.properties.example`. Plik konfiguracji i klucz są ignorowane przez Git — nigdy ich nie commituj. Zachowaj kopię klucza i haseł, ponieważ aktualizacje aplikacji muszą być podpisane tym samym kluczem.

Wyniki znajdziesz w `app\build\outputs\apk\debug\` oraz `app\build\outputs\apk\release\`. APK jest uniwersalny; projekt nie tworzy osobnych wariantów ABI.
