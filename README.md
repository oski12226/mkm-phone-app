# Gdańsk Transit

Gdańsk Transit to aplikacja do śledzenia komunikacji miejskiej w Gdańsku. Pokazuje pojazdy na żywo na mapie, pomaga wyszukiwać pojazdy i przystanki oraz udostępnia szczegóły pojazdów na podstawie danych ZTM.

## Funkcje

- Mapa pojazdów komunikacji miejskiej z odświeżaniem danych na żywo.
- Filtrowanie pojazdów oraz wyszukiwanie po numerze, linii i innych dostępnych danych.
- Grupowanie gęsto położonych przystanków na mapie (clustering), aby ograniczyć liczbę elementów i zachować płynność mapy.
- Szczegóły pojazdu z danymi operatora, marki, modelu i rocznika.
- Lokalna baza ZTM obejmująca 503 rekordy; aplikacja może korzystać z niej bez połączenia z siecią, a brakujące informacje uzupełnia danymi bieżącymi.

## Informacje w aplikacji

W sekcji „Informacje” aplikacja wyświetla:

- Autor: oski12226
- Stworzone przy pomocy GitHub Copilot

Bieżąca wersja Android to 1.3.1.

## Uruchomienie w przeglądarce

Wymagany jest dostęp do sieci dla map Leaflet i bieżących danych pojazdów. Z katalogu głównego projektu uruchom prosty serwer HTTP:

```powershell
python -m http.server 8000
```

Otwórz `http://localhost:8000` w przeglądarce. Nie otwieraj pliku `index.html` bezpośrednio przez `file://`, ponieważ przeglądarka może zablokować dostęp do lokalnej bazy JSON.

## Struktura projektu

| Ścieżka | Zawartość |
| --- | --- |
| `index.html` | Interfejs aplikacji, mapa, filtrowanie i logika danych |
| `data/ztm-vehicle-database.json` | Lokalny, znormalizowany zbiór pojazdów ZTM |
| `android/` | Projekt Android/Gradle i natywna aktywność WebView |
| `tests/` | Testy regresji bazy, danych pojazdów i wydajności mapy |
| `tools/generate-ztm-vehicle-database.js` | Generator lokalnej bazy z oficjalnego pliku ZTM |

## Dane ZTM

Lokalny plik `data/ztm-vehicle-database.json` zawiera 503 rekordy. Metadane pliku określają wersję schematu, datę źródła i datę wygenerowania. Źródłem jest oficjalny plik ZTM: [baza pojazdów](https://files.cloudgdansk.pl/d/otwarte-dane/ztm/baza-pojazdow.json?v=2). Aplikacja ładuje lokalną kopię, a aktualizację sieciową traktuje jako uzupełnienie; awaria sieci nie blokuje dostępu do zapisanych danych.

Aby wygenerować bazę ponownie, pobierz aktualny plik ZTM i uruchom z katalogu głównego:

```powershell
node tools\generate-ztm-vehicle-database.js ścieżka\do\baza-pojazdow.json data\ztm-vehicle-database.json RRRR-MM-DD
```

## Wymagania Android

- Android 6.0 (API 23) lub nowszy.
- JDK 17.
- Android SDK Platform 35 oraz Android SDK Build-Tools 35.0.0.
- Połączenie z internetem dla mapy i bieżących danych pojazdów.

Projekt zawiera Gradle Wrapper, więc osobna instalacja Gradle nie jest wymagana. `applicationId` to `com.oskarflis.gdansktransit`; wersja aplikacji i jej kod znajdują się w `android/app/build.gradle`.

## Budowa APK

W PowerShell przejdź do katalogu `android` i zbuduj wariant debug lub release:

```powershell
cd android
.\gradlew.bat :app:assembleDebug
.\gradlew.bat :app:assembleRelease
```

APK są tworzone odpowiednio w `android\app\build\outputs\apk\debug\` i `android\app\build\outputs\apk\release\`. Wariant release wymaga prywatnego klucza podpisującego. Podpis APK można sprawdzić narzędziem `apksigner` z Android SDK Build-Tools:

```powershell
& "$env:LOCALAPPDATA\Android\Sdk\build-tools\35.0.0\apksigner.bat" verify --verbose --print-certs app\build\outputs\apk\release\app-release.apk
```

## Konfiguracja podpisu release

Wygeneruj klucz poza repozytorium i przechowuj jego kopię zapasową w bezpiecznym miejscu. Nie udostępniaj pliku klucza ani haseł:

```powershell
keytool -genkeypair -v -keystore "$env:USERPROFILE\.android\gdansk-transit-release.jks" -alias gdansk-transit-release -keyalg RSA -keysize 2048 -validity 10000
Copy-Item android\signing.properties.example android\signing.properties
```

Uzupełnij lokalny `android\signing.properties` ścieżką do klucza (`storeFile`) oraz jego hasłami (`storePassword`, `keyAlias`, `keyPassword`). `android\signing.properties`, `android\local.properties`, pliki kluczy i katalogi build są ignorowane przez Git. Nie dodawaj ich do repozytorium ani do artefaktów release poza podpisanym APK.

## Testy regresji

Testy wymagają Node.js. Z katalogu głównego można uruchomić:

```powershell
node tests\local-ztm-database-regression.js
node tests\vehicle-data-regression.js
node tests\map-performance-regression.js
```
